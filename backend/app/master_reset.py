"""Delete all master data, and bring it back from the backup workbook.

* Before anything is deleted, a superadmin is given the backup: the Master
  Data workbook plus an "Accounts" sheet holding every user exactly as stored
  (profile, active, password hash ...). Each account is one "sealed record"
  (base64 JSON) and the sheet ends with a seal: an HMAC of all of them made
  with the server's SECRET_KEY. An edited account (a new superadmin, another
  hash) breaks the seal, and the upload refuses the accounts.
* Deleting needs that backup to have been made moments before (a signed,
  short-lived token) and the superadmin's password. Every list value goes,
  and every user but the superadmin doing it.
* Upload workbook puts the lists back (crud.import_masters) and -- from a
  superadmin, with the seal intact -- every account as it was.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import crud, roles
from app.core.config import settings
from app.masters import MASTER_SPECS
from app.models import User

ACCOUNTS_SHEET = "Accounts"
SEAL_LABEL = "Seal"
ACCOUNT_HEADERS = ["Username", "Full Name", "Email ID", "Location", "Date of Joining", "Profile",
                   "Active", "Sealed record"]
BACKUP_TOKEN_SECONDS = 15 * 60

_FIELDS = ("id", "username", "full_name", "email", "location", "date_of_joining", "role",
           "is_active", "must_change_password", "password_hash", "created_at")


def _key(purpose: str) -> bytes:
    return hmac.new(settings.SECRET_KEY.encode(), purpose.encode(), hashlib.sha256).digest()


def seal_of(records: list[str]) -> str:
    return hmac.new(_key("master-accounts-v1"), "\n".join(records).encode(), hashlib.sha256).hexdigest()


def _record(user: User) -> str:
    data = {f: getattr(user, f) for f in _FIELDS}
    data["created_at"] = user.created_at.isoformat() if user.created_at else None
    raw = json.dumps(data, sort_keys=True, separators=(",", ":"), default=str)
    return base64.b64encode(raw.encode()).decode()


def accounts_sheet(db: Session) -> list[list[Any]]:
    users = crud.list_users(db)
    records = [_record(u) for u in users]
    rows = [ACCOUNT_HEADERS]
    for u, rec in zip(users, records):
        rows.append([u.username, u.full_name or "", u.email or "", u.location or "",
                     u.date_of_joining or "", u.role, "Yes" if u.is_active else "No", rec])
    rows += [[], [SEAL_LABEL, seal_of(records)],
             ["Every account exactly as stored, profile and password included, for Upload "
              "workbook to restore (superadmin only). Changing any of it breaks the seal and the "
              "accounts are not restored -- keep this file private."]]
    return rows


def backup_workbook(db: Session) -> bytes:
    from app import data_export
    blob, _ = data_export.master_workbook(db, accounts=accounts_sheet(db))
    return blob


# --- the backup token: proof the backup was made just before deleting -----

def backup_token(user_id: str, now: Optional[float] = None) -> str:
    ts = str(int(now if now is not None else time.time()))
    mac = hmac.new(_key("master-backup-token-v1"), f"{user_id}:{ts}".encode(), hashlib.sha256).hexdigest()
    return f"{ts}.{mac}"


def backup_token_ok(token: Any, user_id: str, now: Optional[float] = None) -> bool:
    try:
        ts, mac = str(token or "").split(".", 1)
        age = (now if now is not None else time.time()) - int(ts)
    except ValueError:
        return False
    if age < 0 or age > BACKUP_TOKEN_SECONDS:
        return False
    good = hmac.new(_key("master-backup-token-v1"), f"{user_id}:{ts}".encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(good, mac)


# --- delete everything ------------------------------------------------------

def delete_all(db: Session, keep_user_id: str) -> dict[str, int]:
    """Every master list value, and every user except `keep_user_id`. The
    reserved SCRAP status is put back (records need it)."""
    from app.models import AssistantConversation, AssistantProposal
    counts: dict[str, int] = {spec.key: db.query(spec.model).filter(*spec.scope()).count()
                              for spec in MASTER_SPECS}
    for model in {spec.model for spec in MASTER_SPECS}:  # makes share one table: all of it
        db.query(model).delete(synchronize_session=False)
    others = [u.id for u in db.execute(select(User).where(User.id != keep_user_id)).scalars()]
    if others:
        db.query(AssistantProposal).filter(AssistantProposal.user_id.in_(others)).delete(synchronize_session=False)
        db.query(AssistantConversation).filter(AssistantConversation.user_id.in_(others)).delete(
            synchronize_session=False)
        db.query(User).filter(User.id.in_(others)).delete(synchronize_session=False)
    counts["users"] = len(others)
    db.commit()
    crud.ensure_reserved_statuses(db)
    db.commit()
    return counts


# --- restore the accounts -----------------------------------------------------

def restore_accounts(db: Session, records: Any, seal: Any, current_user) -> dict[str, Any]:
    """The Accounts sheet of a backup: every account put back as it was (same
    id where free, profile, active, password). Refused if the seal does not
    match. The account doing it is never changed."""
    if not isinstance(records, list) or not all(isinstance(r, str) for r in records) or not records:
        raise ValueError("The Accounts sheet has no sealed records.")
    if not hmac.compare_digest(seal_of(records), str(seal or "")):
        raise PermissionError("The Accounts sheet's seal does not match: the accounts were changed after "
                              "the backup was made, or it was made on a server with another secret key. "
                              "No account was restored.")
    out = {"created": [], "updated": [], "unchanged": 0, "skipped": []}
    for rec in records:
        try:
            data = json.loads(base64.b64decode(rec.encode()).decode())
        except (ValueError, UnicodeDecodeError):
            out["skipped"].append({"name": "", "reason": "unreadable record"})
            continue
        username = str(data.get("username") or "").strip()
        if not username or not data.get("password_hash") or not roles.is_valid(str(data.get("role") or "")):
            out["skipped"].append({"name": username, "reason": "incomplete record"})
            continue
        if username.lower() == (current_user.username or "").lower():
            out["unchanged"] += 1  # never overwrite the account doing the restore
            continue
        values = {
            "full_name": data.get("full_name") or "",
            "email": data.get("email") or None,
            "location": data.get("location") or None,
            "date_of_joining": data.get("date_of_joining") or None,
            "role": data["role"],
            "is_active": bool(data.get("is_active")),
            "must_change_password": bool(data.get("must_change_password")),
            "password_hash": data["password_hash"],
        }
        user = crud.find_user_by_username(db, username)
        if user is None:
            user = User(username=username, **values)
            if data.get("id") and db.get(User, data["id"]) is None:
                user.id = data["id"]
            if data.get("created_at"):
                from datetime import datetime
                try:
                    user.created_at = datetime.fromisoformat(data["created_at"])
                except ValueError:
                    pass
            db.add(user)
            out["created"].append(username)
            continue
        changed = False
        for attr, value in values.items():
            if getattr(user, attr) != value:
                setattr(user, attr, value)
                changed = True
        if changed:
            out["updated"].append(username)
        else:
            out["unchanged"] += 1
    db.commit()
    return out
