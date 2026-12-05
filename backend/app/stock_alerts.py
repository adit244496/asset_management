"""Peripheral restock alerts.

Each peripheral type may have a restock threshold (Master Data > Type >
Peripherals, asset_types.restock_threshold). A type is LOW when the number of
its peripherals In Stock -- in the register (verified), not deleted, every
location together -- is at or below that threshold.

With the alert switched on (Master Data > Notifications), its own recipients
(notification_settings.stock_recipients) are emailed:

* at once -- within a minute, from the scheduler -- when a type becomes low,
  whatever made it so (assigned, scrapped, edited, deleted, a lower stock
  after an import, the threshold raised). Once per drop: asset_types.
  stock_low_since marks it sent, and is cleared when the stock is back above
  the threshold, so the next drop alerts again;
* every day at stock_time, one report listing every type that is low, for
  as long as any is.

Retired types and types with no threshold are never alerted on.
"""
from __future__ import annotations

import html
import logging
import time
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy import func, select
from sqlalchemy import text as sql_text
from sqlalchemy.orm import Session

from app import crud, mailer, type_codes
from app.datefmt import to_ist, today_ist
from app.models import AssetType, NotificationSettings, Peripheral

logger = logging.getLogger(__name__)

THRESHOLD_MAX = 100000
RETRY_AFTER_SECONDS = 30 * 60   # a failed "stock is low" email is tried again after this
_failed_at: dict[str, float] = {}


def watched_types(db: Session) -> list[AssetType]:
    """Peripheral types with a threshold set (and not retired)."""
    rows = db.execute(select(AssetType).where(
        AssetType.restock_threshold.is_not(None), AssetType.is_active.is_(True),
    )).scalars().all()
    return [r for r in rows if type_codes.fits(r.used_for, type_codes.USE_PERIPHERAL)]


def in_stock_counts(db: Session) -> dict[str, dict[str, int]]:
    """{type (lower case): {location: count}} of peripherals In Stock."""
    out: dict[str, dict[str, int]] = {}
    rows = db.execute(
        select(Peripheral.type, Peripheral.status, Peripheral.location, func.count())
        .where(Peripheral.is_deleted.is_(False), Peripheral.verification == crud.VERIFIED)
        .group_by(Peripheral.type, Peripheral.status, Peripheral.location)
    ).all()
    for type_name, status, location, n in rows:
        if not crud.is_in_stock(status):
            continue
        key = str(type_name or "").strip().lower()
        if not key:
            continue
        where = str(location or "").strip() or "No location"
        out.setdefault(key, {})
        out[key][where] = out[key].get(where, 0) + int(n)
    return out


def levels(db: Session) -> list[dict[str, Any]]:
    """Every watched type with its stock: [{row, name, inStock, threshold, low, byLocation}],
    the low ones first."""
    counts = in_stock_counts(db)
    out = []
    for row in watched_types(db):
        places = counts.get(row.name.strip().lower(), {})
        n = sum(places.values())
        out.append({
            "row": row, "name": row.name, "inStock": n, "threshold": int(row.restock_threshold),
            "low": n <= int(row.restock_threshold), "byLocation": dict(sorted(places.items())),
        })
    out.sort(key=lambda e: (not e["low"], e["inStock"] - e["threshold"], e["name"].lower()))
    return out


def recipients_of(cfg: Optional[NotificationSettings]) -> list[str]:
    return mailer.split_addresses(getattr(cfg, "stock_recipients", None) if cfg else None)


def can_send(cfg: Optional[NotificationSettings]) -> bool:
    return bool(cfg and cfg.stock_enabled and mailer.configured(cfg) and recipients_of(cfg))


# ---------------------------------------------------------------------------
# The link in the email
# ---------------------------------------------------------------------------
INVENTORY_PATH = "/inventory?register=peripheral"


def link_of(cfg: Optional[NotificationSettings]) -> str:
    """Where "Open in IT Asset Engine" goes: the link set for the stock mail,
    else the app's address + Inventory (Peripherals); "" if neither is set."""
    own = str(getattr(cfg, "stock_link", None) or "").strip() if cfg else ""
    if own:
        return own
    base = str(getattr(cfg, "app_base_url", None) or "").strip().rstrip("/") if cfg else ""
    return f"{base}{INVENTORY_PATH}" if base else ""


def type_link(link: str, type_name: str) -> str:
    """The same page filtered to one type -- only for a link to this app's
    Inventory page (any other page is linked as it is)."""
    if not link:
        return ""
    parts = urlsplit(link)
    if not parts.path.rstrip("/").endswith("/inventory"):
        return ""
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k != "type"]
    if not any(k == "register" for k, _ in query):
        query.append(("register", "peripheral"))
    query.append(("type", type_name))
    return urlunsplit(parts._replace(query=urlencode(query)))


# ---------------------------------------------------------------------------
# The email
# ---------------------------------------------------------------------------
def _where(places: dict[str, int]) -> str:
    return ", ".join(f"{p} {n}" for p, n in places.items()) or "none anywhere"


def _table(entries: list[dict], link: str = "") -> tuple[str, str]:
    lines, rows = [], []
    for e in entries:
        own = type_link(link, e["name"])
        lines.append(f"  - {e['name']}: {e['inStock']} in stock (threshold {e['threshold']}) "
                     f"-- {_where(e['byLocation'])}" + (f"\n    {own}" if own else ""))
        name = (f"<a href='{html.escape(own, quote=True)}' style='color:#0f766e'>{html.escape(e['name'])}</a>"
                if own else html.escape(e["name"]))
        cells = [name] + [html.escape(str(v)) for v in (e["inStock"], e["threshold"], _where(e["byLocation"]))]
        rows.append("<tr>" + "".join(
            f"<td style='padding:4px 8px;border-bottom:1px solid #ddd;"
            f"{'color:#b91c1c;font-weight:600' if i == 1 else ''}'>{v}</td>"
            for i, v in enumerate(cells)) + "</tr>")
    head = "".join(f"<th style='padding:4px 8px;text-align:left;border-bottom:2px solid #333'>{h}</th>"
                   for h in ("Peripheral type", "In stock", "Restock threshold", "In stock by location"))
    return "\n".join(lines), (f"<table style='border-collapse:collapse;font-size:13px'>"
                              f"<thead><tr>{head}</tr></thead><tbody>{''.join(rows)}</tbody></table>")


def _wrap(body: str) -> str:
    return (f"<div style='font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#111'>{body}"
            "<p style='color:#777;font-size:12px;margin-top:24px'>Sent by IT Asset Engine. "
            "Thresholds are set in Master Data &gt; Type &gt; Peripherals; the recipients in "
            "Master Data &gt; Notifications.</p></div>")


BUTTON_LABEL = "Open in IT Asset Engine"


def _button(link: str) -> str:
    """A button that looks like one in every mail program, Outlook included:
    the colour sits on a table cell (Outlook ignores it on a link)."""
    if not link:
        return ""
    href = html.escape(link, quote=True)
    return (
        "<table role='presentation' cellspacing='0' cellpadding='0' border='0' style='margin:16px 0'>"
        "<tr><td align='center' bgcolor='#0f766e' "
        "style='background:#0f766e;border-radius:6px;padding:10px 20px'>"
        f"<a href='{href}' target='_blank' "
        "style='color:#ffffff;text-decoration:none;font-family:Segoe UI,Arial,sans-serif;"
        f"font-size:14px;font-weight:600;display:inline-block'>{BUTTON_LABEL}</a>"
        "</td></tr></table>")


def _send(cfg: NotificationSettings, entries: list[dict], daily: bool) -> None:
    n = len(entries)
    link = link_of(cfg)
    text, table = _table(entries, link)
    if link:
        text = f"{BUTTON_LABEL}: {link}\n\n{text}"
    if daily:
        subject = f"Daily peripheral stock report: {n} type{'s' if n != 1 else ''} at or below the restock threshold"
        intro = (f"{n} peripheral type{'s are' if n != 1 else ' is'} at or below the restock threshold. ")
    elif n == 1:
        e = entries[0]
        subject = f"Peripheral stock low: {e['name']} ({e['inStock']} in stock, threshold {e['threshold']})"
        intro = (f"{e['name']} has fallen to {e['inStock']} in stock, at or below its restock "
                 f"threshold of {e['threshold']}.")
    else:
        subject = f"Peripheral stock low: {n} types at or below the restock threshold"
        intro = f"{n} peripheral types have fallen to or below their restock threshold."
    mailer.send(cfg, recipients_of(cfg), subject, f"{intro}\n\n{text}",
                _wrap(f"<p>{html.escape(intro)}</p>{_button(link)}{table}"))


def _log(db: Session, summary: str, ok: bool = True) -> None:
    from app.approvals import _log as log
    log(db, summary, ok=ok)


# ---------------------------------------------------------------------------
# At once, when a type becomes low
# ---------------------------------------------------------------------------
def _claim(db: Session, row: AssetType, now: str) -> bool:
    """Mark this drop as alerted; False if another worker already did."""
    result = db.execute(sql_text(
        "UPDATE asset_types SET stock_low_since = :now WHERE id = :id AND stock_low_since IS NULL"),
        {"now": now, "id": row.id})
    db.commit()
    return result.rowcount == 1


def check_now(db: Session, cfg: Optional[NotificationSettings], now: Optional[datetime] = None) -> list[str]:
    """Clear the mark on types back above the threshold, and email the ones
    that have just become low. Returns the names alerted on."""
    now = now or datetime.now(timezone.utc)
    entries = levels(db)
    # Back above the threshold (or no longer watched): the next drop alerts again.
    watched_low = {e["row"].id for e in entries if e["low"]}
    marked = db.execute(select(AssetType).where(AssetType.stock_low_since.is_not(None))).scalars().all()
    cleared = [r for r in marked if r.id not in watched_low]
    for r in cleared:
        r.stock_low_since = None
        _failed_at.pop(r.id, None)
    if cleared:
        db.commit()

    if not can_send(cfg):
        return []
    fresh = [e for e in entries if e["low"] and e["row"].stock_low_since is None
             and time.monotonic() - _failed_at.get(e["row"].id, -RETRY_AFTER_SECONDS) >= RETRY_AFTER_SECONDS]
    stamp = now.isoformat()
    claimed = [e for e in fresh if _claim(db, e["row"], stamp)]
    if not claimed:
        return []
    names = ", ".join(e["name"] for e in claimed)
    try:
        _send(cfg, claimed, daily=False)
    except mailer.MailError as exc:
        for e in claimed:  # not sent: try again later
            db.execute(sql_text("UPDATE asset_types SET stock_low_since = NULL WHERE id = :id"),
                       {"id": e["row"].id})
            _failed_at[e["row"].id] = time.monotonic()
        db.commit()
        _log(db, f"Could not email the peripheral stock alert ({names}): {exc}", ok=False)
        return []
    _log(db, f"Emailed the peripheral stock alert to {', '.join(recipients_of(cfg))}: "
             + "; ".join(f"{e['name']} {e['inStock']} in stock (threshold {e['threshold']})" for e in claimed))
    return [e["name"] for e in claimed]


# ---------------------------------------------------------------------------
# The daily report
# ---------------------------------------------------------------------------
def claim_day(db: Session, today: str) -> bool:
    result = db.execute(sql_text(
        "UPDATE notification_settings SET last_stock_on = :d "
        "WHERE id = 1 AND (last_stock_on IS NULL OR last_stock_on <> :d)"), {"d": today})
    db.commit()
    return result.rowcount == 1


def daily_due(cfg: Optional[NotificationSettings], now_local: datetime) -> bool:
    if not can_send(cfg):
        return False
    if cfg.last_stock_on == now_local.date().isoformat():
        return False
    return now_local.strftime("%H:%M") >= (cfg.stock_time or "09:00")


def send_report(db: Session, cfg: NotificationSettings, who: str = "") -> dict[str, Any]:
    """Email the report of every low type now. Raises mailer.MailError."""
    low = [e for e in levels(db) if e["low"]]
    if not low:
        return {"sent": False, "low": 0, "to": recipients_of(cfg)}
    _send(cfg, low, daily=True)
    _log(db, f"Emailed the peripheral stock report ({len(low)} low type"
             f"{'s' if len(low) != 1 else ''}) to {', '.join(recipients_of(cfg))}"
             + (f" -- {who}" if who else ""))
    return {"sent": True, "low": len(low), "to": recipients_of(cfg)}


def run_if_due(now: Optional[datetime] = None) -> None:
    """Every minute, from the scheduler: the alert for types just gone low,
    and the daily report once its time has come."""
    from app.approvals import _session
    now = now or datetime.now(timezone.utc)
    now_local = to_ist(now)
    with _session() as db:
        cfg = db.get(NotificationSettings, 1)
        check_now(db, cfg, now)
        if not daily_due(cfg, now_local) or not claim_day(db, now_local.date().isoformat()):
            return
        try:
            send_report(db, cfg)
        except mailer.MailError as exc:
            _log(db, f"Could not email the daily peripheral stock report: {exc}", ok=False)


def preview(db: Session) -> dict[str, Any]:
    """For Master Data > Notifications: every watched type and its stock."""
    return {
        "today": today_ist().isoformat(),
        "link": link_of(db.get(NotificationSettings, 1)),
        "items": [{
            "id": e["row"].id, "name": e["name"], "inStock": e["inStock"], "threshold": e["threshold"],
            "low": e["low"], "byLocation": e["byLocation"], "alertedAt": e["row"].stock_low_since,
        } for e in levels(db)],
    }


def check_threshold(value) -> tuple[Optional[int], Optional[str]]:
    """A threshold sent from the screen: (number or None for "not watched", error)."""
    if value is None or str(value).strip() == "":
        return None, None
    text = str(value).strip()
    if not text.isdigit():
        return None, "The restock threshold must be a whole number (0 or more), or blank for none."
    n = int(text)
    if n > THRESHOLD_MAX:
        return None, f"The restock threshold can be at most {THRESHOLD_MAX:,}."
    return n, None
