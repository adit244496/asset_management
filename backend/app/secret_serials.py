"""Secret keys are shown masked: XXXX -- a software's Serial Number (its
licence key), an asset's Windows Activation Key, and an asset's price. The
price is seen only by the user accounts a superadmin gives access to (and
superadmins) -- the eye button and their Report download; the keys by the
profiles allowed.

The real value never leaves the server in a list, a record, Verification,
search results, History, the Activity Log, the History export, emails, QR
labels or the assistant. A profile allowed under Admin controls reveals one
key at a time with the eye button (POST /api/<softwares|assets>/<id>/serial),
and every reveal is written to the Activity Log. A superadmin always may.

Kept real on purpose: the stored value and its change history (so the
audit trail is intact), the superadmin data export -- it is the backup
of the register, and a masked backup could not restore the keys -- and the
Report download by a superadmin (POST /api/<softwares|assets>/serials, in
the Activity Log); every other profile downloads XXXX.

Everything else stays visible -- the serial numbers of assets and
peripherals included.
"""
from typing import Any, Iterable, Optional

from sqlalchemy.orm import Session

from app import roles
from app.models import AccessSettings, Asset, Software

MASK = "XXXX"
SOFTWARE_KEY = "software"
ASSET_KEY = "asset"
SERIAL_FIELD = "srl"
WINDOWS_KEY_FIELD = "windowsKey"
PRICE_FIELD = "price"
# The secret fields of each register (key -> attribute). An asset's price is
# seen by the user accounts given access (asset_price_user_ids) -- not by
# profile like the keys.
SECRETS = {
    SOFTWARE_KEY: {SERIAL_FIELD: "srl"},
    ASSET_KEY: {WINDOWS_KEY_FIELD: "windows_key", PRICE_FIELD: "price"},
}
SECRET_LABELS = {SERIAL_FIELD: "serial number", WINDOWS_KEY_FIELD: "Windows activation key",
                 PRICE_FIELD: "price"}
_MODEL_KEYS = {Software: SOFTWARE_KEY, Asset: ASSET_KEY}


def secret_fields(register_key: Optional[str]) -> dict[str, str]:
    return SECRETS.get(register_key or "", {})

# Profiles a superadmin can allow (assignees cannot sign in).
CHOICES = (roles.SUPERADMIN, roles.ADMIN, roles.VERIFIER, roles.VIEWER)
DEFAULT_ROLES = (roles.SUPERADMIN,)


def is_mask(value: Any) -> bool:
    return str(value or "").strip().upper() == MASK


def shown(item, reveal: bool = False, field: str = SERIAL_FIELD) -> Optional[str]:
    """A field (the serial number by default) as it may be shown: masked when
    it is a secret of this record's register."""
    attr = {"srl": "srl", "windowsKey": "windows_key", "price": "price"}.get(field, field)
    value = getattr(item, attr, None)
    secret = field in secret_fields(_MODEL_KEYS.get(type(item)))
    if value and secret and not reveal:
        return MASK
    return value


def shown_dict_value(register_key: Optional[str], value: Any) -> Any:
    """A serial number in a dict that only knows its register key ('software', ...)."""
    return MASK if value and SERIAL_FIELD in secret_fields(register_key) else value


def shown_event_value(register_key: Optional[str], field: Optional[str], value: Any) -> Any:
    """A history value: masked when it is one of that register's secret fields."""
    if value and field in secret_fields(register_key):
        return MASK
    return value


def drop_mask(data: dict, register_key: str = SOFTWARE_KEY) -> list[str]:
    """A masked XXXX sent back from a form or a re-uploaded export means "no
    change" -- never store it. Returns the secret fields dropped (empty: none)."""
    dropped = []
    if isinstance(data, dict):
        for key in secret_fields(register_key):
            if is_mask(data.get(key)):
                data.pop(key, None)
                dropped.append(key)
    return dropped


def _row(db: Session) -> AccessSettings:
    row = db.get(AccessSettings, 1)
    if row is None:
        row = AccessSettings(id=1, software_serial_roles=",".join(DEFAULT_ROLES))
        db.add(row)
        db.commit()
    return row


def reveal_roles(db: Session) -> list[str]:
    saved = {r.strip() for r in (_row(db).software_serial_roles or "").split(",") if r.strip()}
    saved.add(roles.SUPERADMIN)
    return [r for r in CHOICES if r in saved]


def can_reveal(db: Session, role: str) -> bool:
    return role == roles.SUPERADMIN or role in reveal_roles(db)


def set_reveal_roles(db: Session, wanted: Iterable[str], username: str) -> tuple[list[str], Optional[str]]:
    wanted = [str(r).strip().lower() for r in (wanted or [])]
    unknown = [r for r in wanted if r not in CHOICES]
    if unknown:
        return [], f"Unknown profile: {', '.join(unknown)}. Choose from {', '.join(CHOICES)}."
    keep = [r for r in CHOICES if r in set(wanted) | {roles.SUPERADMIN}]
    row = _row(db)
    row.software_serial_roles = ",".join(keep)
    row.updated_by = username
    db.commit()
    return keep, None


def price_user_ids(db: Session) -> list[str]:
    return [i for i in (_row(db).asset_price_user_ids or "").split(",") if i.strip()]


def can_see_price(db: Session, user) -> bool:
    """May this user see asset prices (the eye button, their Report download)?"""
    if user is None:
        return False
    return getattr(user, "role", None) == roles.SUPERADMIN or str(getattr(user, "id", "")) in price_user_ids(db)


def drop_unseen_price(db: Session, user, rows: Iterable[Any]) -> int:
    """Editing: an asset's price sent by someone not given access to prices is
    not taken -- they do not see a saved price, so they cannot change or
    remove it. (A new asset's price may be entered by anyone who enters
    assets.) Returns how many prices were dropped."""
    if can_see_price(db, user):
        return 0
    dropped = 0
    for row in rows or []:
        if isinstance(row, dict) and PRICE_FIELD in row:
            if str(row.pop(PRICE_FIELD) or "").strip():
                dropped += 1
    return dropped


def can_reveal_field(db: Session, user, register_key: str, field: str) -> bool:
    """The eye button on this hidden field: an asset's price by the user list,
    the keys by profile."""
    if register_key == ASSET_KEY and field == PRICE_FIELD:
        return can_see_price(db, user)
    return can_reveal(db, getattr(user, "role", ""))


def _price_choices(db: Session) -> list:
    """Accounts that can sign in -- the ones that may be given access."""
    from app.models import User
    from sqlalchemy import select
    return [u for u in db.execute(select(User).order_by(User.username)).scalars()
            if u.role in CHOICES]


def set_price_users(db: Session, wanted: Iterable[str], username: str) -> tuple[list[str], Optional[str]]:
    allowed = {u.id: u for u in _price_choices(db)}
    wanted = [str(i).strip() for i in (wanted or []) if str(i).strip()]
    unknown = [i for i in wanted if i not in allowed]
    if unknown:
        return [], "Some of the chosen accounts do not exist or cannot sign in."
    keep = [i for i in dict.fromkeys(wanted) if allowed[i].role != roles.SUPERADMIN]
    row = _row(db)
    row.asset_price_user_ids = ",".join(keep) or None
    row.updated_by = username
    db.commit()
    return [allowed[i].username for i in keep], None


def settings_dict(db: Session) -> dict:
    row = _row(db)
    chosen = set(price_user_ids(db))
    people = _price_choices(db)
    person = lambda u: {"id": u.id, "username": u.username, "fullName": u.full_name or "",  # noqa: E731
                        "role": u.role, "isActive": bool(u.is_active)}
    return {
        "softwareSerialRoles": reveal_roles(db),
        "choices": list(CHOICES),
        "alwaysAllowed": [roles.SUPERADMIN],
        # Asset prices: the accounts given access (a superadmin always has it).
        "assetPriceUsers": [person(u) for u in people if u.id in chosen and u.role != roles.SUPERADMIN],
        "assetPriceChoices": [person(u) for u in people if u.role != roles.SUPERADMIN],
        "updatedBy": row.updated_by,
        "updatedAt": row.updated_at.isoformat() if row.updated_at else None,
    }
