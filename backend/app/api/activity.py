from flask import Blueprint, jsonify, request

from app import activity, crud
from app.api.auth import require_superadmin, token_required
from app.database import get_db

bp = Blueprint("activity", __name__, url_prefix="/api/activity")

MAX_LIMIT = 20000
DEFAULT_LIMIT = 50
MAX_UPLOAD_BYTES = 60 * 1024 * 1024


@bp.route("/import", methods=["POST"])
@token_required
@require_superadmin
def import_activity(current_user):
    """Upload the activity-log CSV (or the whole .zip) from the data-export
    email to bring a cleared Activity Log back (app/activity_import.py)."""
    from app import activity_import, live
    upload = request.files.get("file")
    activity.note(target="Activity Log", summary="Uploaded a cleared Activity Log")
    if upload is None or not upload.filename:
        return jsonify({"detail": "Choose the activity-log file from the data-export email."}), 422
    blob = upload.read(MAX_UPLOAD_BYTES + 1)
    if len(blob) > MAX_UPLOAD_BYTES:
        return jsonify({"detail": "That file is too large (at most 60 MB)."}), 422
    with get_db() as db:
        try:
            text = activity_import.read_file(upload.filename, blob)
            out = activity_import.import_csv(db, text)
        except activity_import.ImportProblem as exc:
            return jsonify({"detail": str(exc)}), 422
    activity.note(target="Activity Log",
                  summary=f"Uploaded a cleared Activity Log ({upload.filename[:80]}): {out['added']} action(s) "
                          f"added back, {out['shownAgain']} record change(s) shown again, "
                          f"{out['addedAsText']} added as text, {out['alreadyThere']} already there")
    live.bump(live.ACTIVITY)
    return jsonify(out)


@bp.route("", methods=["GET"])
@token_required
@require_superadmin
def list_activity(current_user):
    args = request.args
    try:
        limit = int(args.get("limit", DEFAULT_LIMIT))
        offset = int(args.get("offset", 0))
    except ValueError:
        return jsonify({"detail": ["limit and offset must be whole numbers"]}), 422
    if limit < 1 or offset < 0:
        return jsonify({"detail": ["limit must be 1 or more and offset 0 or more"]}), 422
    limit = min(limit, MAX_LIMIT)

    outcome = (args.get("outcome") or "").strip()
    if outcome and outcome not in crud.ACTIVITY_OUTCOMES:
        return jsonify({
            "detail": [f"outcome must be one of {', '.join(crud.ACTIVITY_OUTCOMES)}"],
        }), 422

    with get_db() as db:
        items, total = crud.list_activity(
            db,
            query=args.get("q") or "",
            actor=args.get("actor") or "",
            category=args.get("category") or "",
            action=args.get("action") or "",
            outcome=outcome,
            date_from=args.get("from") or "",
            date_to=args.get("to") or "",
            limit=limit,
            offset=offset,
        )
        return jsonify({
            "items": items,
            "total": total,
            "limit": limit,
            "offset": offset,
            "actors": crud.list_activity_actors(db),
            "actions": crud.list_activity_actions(db),
            "categories": crud.ACTIVITY_CATEGORIES,
            "outcomes": crud.ACTIVITY_OUTCOMES,
            "clearedAt": (lambda c: c.isoformat() if c else None)(crud.activity_cleared_at(db)),
        })

