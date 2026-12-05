"""Bring back a cleared Activity Log from the data-export email.

The export (data_export.activity_csv) is emailed and then, if set to, the log
is cleared: the actions (activity_log rows) are deleted, and the record
changes -- which live on in each record's history (asset_events) -- are only
hidden, by moving notification_settings.activity_cleared_at forward.

Uploading that CSV (or the whole export .zip) puts it back:
* Actions are added again (an entry already in the log -- same second, same
  person, same text -- is not added twice).
* Record changes are shown again by moving activity_cleared_at back to just
  before the file's first entry. A change whose record has since gone (its
  history deleted with it) is added as a plain entry with its text.
"""
from __future__ import annotations

import csv
import io
import zipfile
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from app import crud
from app.datefmt import DAY_TIME_SECONDS, IST
from app.models import ActivityLog, AssetEvent, NotificationSettings

MAX_ROWS = 500_000
REQUIRED = ("When", "Who", "What happened", "Kind")


class ImportProblem(ValueError):
    pass


def _labels_back(mapping: dict[str, str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for key, label in mapping.items():
        out.setdefault(label.lower(), key)  # "Assets" -> "asset" (the first key wins)
    return out


def _clean(value: Any) -> Optional[str]:
    text = str(value if value is not None else "").strip()
    return None if text in ("", "—", "-") else text


def read_file(filename: str, blob: bytes) -> str:
    """The activity CSV's text, from the CSV itself or the export .zip."""
    name = (filename or "").lower()
    if name.endswith(".zip") or blob[:2] == b"PK":
        try:
            zf = zipfile.ZipFile(io.BytesIO(blob))
        except zipfile.BadZipFile as exc:
            raise ImportProblem("That file is not a readable .zip.") from exc
        members = [n for n in zf.namelist() if n.lower().split("/")[-1].startswith("activity")
                   and n.lower().endswith(".csv")]
        if not members:
            raise ImportProblem("The .zip has no activity-log CSV in it.")
        blob = zf.read(members[0])
    elif not name.endswith(".csv"):
        raise ImportProblem("Choose the activity-log .csv from the data-export email, or the whole .zip.")
    try:
        return blob.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ImportProblem("The file is not a UTF-8 CSV.") from exc


def _parse_when(text: str) -> Optional[datetime]:
    for fmt in (DAY_TIME_SECONDS, "%d-%m-%Y, %H:%M:%S", "%d-%m-%Y %H:%M", "%d-%m-%Y, %H:%M"):
        try:
            return datetime.strptime(text.strip(), fmt).replace(tzinfo=IST).astimezone(timezone.utc)
        except ValueError:
            continue
    return None


def import_csv(db: Session, text: str) -> dict[str, Any]:
    from app.data_export import CATEGORY_LABELS, OUTCOME_LABELS, SOURCE_LABELS
    reader = csv.DictReader(io.StringIO(text))
    headers = [h.strip() for h in (reader.fieldnames or [])]
    missing = [h for h in REQUIRED if h not in headers]
    if missing:
        raise ImportProblem(f"This is not an Activity Log export -- it has no {', '.join(missing)} column.")
    categories = _labels_back(CATEGORY_LABELS)
    outcomes = _labels_back(OUTCOME_LABELS)
    sources = _labels_back(SOURCE_LABELS)

    out = {"added": 0, "alreadyThere": 0, "shownAgain": 0, "addedAsText": 0, "unreadable": 0,
           "earliest": None, "latest": None}
    earliest: Optional[datetime] = None
    latest: Optional[datetime] = None
    for i, raw in enumerate(reader):
        if i >= MAX_ROWS:
            break
        row = {(k or "").strip(): v for k, v in raw.items()}
        at = _parse_when(row.get("When") or "")
        summary = _clean(row.get("What happened")) or ""
        if at is None or not summary:
            out["unreadable"] += 1
            continue
        earliest = at if earliest is None or at < earliest else earliest
        latest = at if latest is None or at > latest else latest
        actor = _clean(row.get("Who"))
        source = sources.get((row.get("Kind") or "").strip().lower(), "activity")
        second = (at.replace(microsecond=0), at.replace(microsecond=0) + timedelta(seconds=1))

        if source == "register":
            # Still in the record's history? Then it shows again on its own.
            field = _clean(row.get("Field"))
            hit = db.execute(select(AssetEvent.id).where(and_(
                AssetEvent.at >= second[0], AssetEvent.at < second[1],
                AssetEvent.actor == actor if actor else AssetEvent.actor.is_(None),
                AssetEvent.field == field if field else AssetEvent.field.is_(None),
            )).limit(1)).first()
            if hit is not None:
                out["shownAgain"] += 1
                continue
        exists = db.execute(select(ActivityLog.id).where(and_(
            ActivityLog.at >= second[0], ActivityLog.at < second[1],
            ActivityLog.actor == actor if actor else ActivityLog.actor.is_(None),
            ActivityLog.summary == summary[:400],
        )).limit(1)).first()
        if exists is not None:
            out["alreadyThere"] += 1
            continue
        area = (row.get("Area") or "").strip().lower()
        db.add(ActivityLog(
            at=at, actor=(actor or "")[:150] or None,
            action=(_clean(row.get("Action")) or "imported")[:80],
            category=(categories.get(area) or area or "data")[:20],
            summary=summary[:400],
            target=(_clean(row.get("Subject")) or "")[:200] or None,
            outcome=outcomes.get((row.get("Outcome") or "").strip().lower(), "ok"),
            ip=(_clean(row.get("IP address")) or "")[:45] or None,
            method="", path="", status_code=200,
        ))
        out["added" if source != "register" else "addedAsText"] += 1

    # Show the file's span again: the cut-off moves back to just before it.
    cfg = db.get(NotificationSettings, 1)
    cleared = crud.activity_cleared_at(db)
    if cfg is not None and cleared is not None and earliest is not None and earliest <= cleared:
        cfg.activity_cleared_at = (earliest - timedelta(microseconds=1)).isoformat()
        out["clearedAtMovedTo"] = cfg.activity_cleared_at
    db.commit()
    out["earliest"] = earliest.isoformat() if earliest else None
    out["latest"] = latest.isoformat() if latest else None
    return out
