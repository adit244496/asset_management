"""Secret keys are shown masked: XXXX -- a software's Serial Number (its
licence key) and an asset's Windows Activation Key.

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
# The secret fields of each register (key -> attribute).
SECRETS = {
    SOFTWARE_KEY: {SERIAL_FIELD: "srl"},
    ASSET_KEY: {WINDOWS_KEY_FIELD: "windows_key"},
}
SECRET_LABELS = {SERIAL_FIELD: "serial number", WINDOWS_KEY_FIELD: "Windows activation key"}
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
    attr = {"srl": "srl", "windowsKey": "windows_key"}.get(field, field)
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


def settings_dict(db: Session) -> dict:
    row = _row(db)
    return {
        "softwareSerialRoles": reveal_roles(db),
        "choices": list(CHOICES),
        "alwaysAllowed": [roles.SUPERADMIN],
        "updatedBy": row.updated_by,
        "updatedAt": row.updated_at.isoformat() if row.updated_at else None,
    }
