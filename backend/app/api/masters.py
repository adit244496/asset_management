from flask import Blueprint, jsonify, request

from app import activity, crud, roles, type_codes
from app.api.auth import require_admin, require_superadmin, token_required
from app.database import get_db
from app.masters import MASTER_SPECS, MASTERS, get_spec

bp = Blueprint("masters", __name__, url_prefix="/api/masters")

MAX_BULK_ITEMS = 1000

# What makes a Type: fixed once it is added (delete it and add it again).
# Its abbreviation is the exception: a superadmin may change it (new IDs use
# the new one; IDs already given keep theirs).
TYPE_FIXED_FIELDS = ("name", "usedFor", "description", "sortOrder")

CODE_SUPERADMIN_ONLY = ("Only a superadmin can choose or change a type's abbreviation. Leave it "
                        "blank and one is made up from the name (DES, then DE1 ...).")


def _code_refused(current_user, data):
    """A non-superadmin sending an abbreviation of their own: the refusal."""
    if str(data.get("code") or "").strip() and current_user.role != roles.SUPERADMIN:
        activity.note(summary="Refused: choose or change a type's abbreviation (superadmin only)")
        return jsonify({"detail": CODE_SUPERADMIN_ONLY, "code": "code_superadmin_only"}), 403
    return None


def _truthy(value: str | None) -> bool:
    return str(value or "").strip().lower() in ("1", "true", "yes")


def _category_404(category: str):
    known = ", ".join(spec.key for spec in MASTER_SPECS)
    return jsonify({"detail": f"Unknown master category '{category}'. Expected one of: {known}"}), 404


@bp.route("", methods=["GET"])
@token_required
def list_all_masters(current_user):
    include_inactive = _truthy(request.args.get("includeInactive"))
    with get_db() as db:
        items = {}
        for spec in MASTER_SPECS:
            rows = crud.list_master(db, spec, include_inactive=include_inactive)
            items[spec.key] = [crud.master_to_dict(r, spec.key) for r in rows]
        return jsonify({"categories": _categories(), "items": items})


def _categories():
    return [
        {"key": spec.key, "label": spec.label, "plural": spec.plural, "field": spec.row_key,
         # The one register the list is for (Makes of assets / peripherals, Vendors).
         **({"classification": spec.register_key} if spec.register_key else {})}
        for spec in MASTER_SPECS
    ]


def _checked_code(db, spec, data, row=None):
    """The abbreviation sent for an Asset Type, cleaned and checked to be
    valid and unused: (code or None, error response or None). Blank on a new
    type means "make one up" (DES, DE1 ...)."""
    if "code" not in data:
        return None, None
    if spec.key != "type":
        return None, (jsonify({"detail": "Only Types have an abbreviation."}), 422)
    code = type_codes.clean_code(data.get("code"))
    if not code:
        if row is not None and row.code:
            return None, (jsonify({"detail": "The abbreviation cannot be blank -- new IDs of "
                                             "this type are built from it."}), 422)
        return None, None
    problem = type_codes.code_problem(code)
    if problem:
        return None, (jsonify({"detail": problem}), 422)
    owner = type_codes.find_code_owner(db, code, exclude_id=row.id if row is not None else None)
    if owner is not None:
        return None, (jsonify({"detail": f"The abbreviation {code} is already used by "
                                         f"'{owner.name}'. Each type needs its own -- try "
                                         f"{type_codes.suggest_code(code, type_codes.taken_codes(db))}."}), 409)
    return code, None


def _checked_use(spec, data):
    """'Used for' sent for an Asset Type -- which Data Entry offers it:
    (asset / peripheral / both or None, error response or None)."""
    if "usedFor" not in data:
        return None, None
    if spec.key != "type":
        return None, (jsonify({"detail": "Only Types have a 'Used for'."}), 422)
    if not str(data.get("usedFor") or "").strip():
        return None, None
    use = type_codes.clean_use(data.get("usedFor"))
    if use is None:
        return None, (jsonify({"detail": "Used for must be Assets, Peripherals or Both."}), 422)
    return use, None


def _users(db):
    return [crud.user_out_dict(u) for u in crud.list_users(db)]


MAX_IMPORT_ROWS = 10000


@bp.route("/export", methods=["GET"])
@token_required
@require_admin
def export_masters(current_user):
    with get_db() as db:
        return jsonify({"categories": _categories(), "items": crud.all_masters_snapshot(db),
                        "users": _users(db)})


def _password_ok(db, current_user, password) -> bool:
    from app.core.security import verify_password
    me = crud.get_user(db, current_user.id)
    return bool(password) and me is not None and verify_password(password, me.password_hash)


@bp.route("/backup", methods=["POST"])
@token_required
@require_superadmin
def backup_masters(current_user):
    """Step 1 of Delete master data: the backup workbook (lists, users and the
    sealed Accounts sheet) as base64, and a token that lets step 2 run within
    15 minutes. Needs the superadmin's password."""
    import base64
    from app import master_reset
    from app.datefmt import today_ist
    data = request.get_json(silent=True) or {}
    with get_db() as db:
        if not _password_ok(db, current_user, data.get("password") or ""):
            return jsonify({"detail": "Incorrect password. Nothing was downloaded or deleted."}), 401
        blob = master_reset.backup_workbook(db)
    activity.note(target="Master Data",
                  summary="Downloaded the Master Data backup (lists, users and sealed accounts)")
    return jsonify({
        "file": base64.b64encode(blob).decode(),
        "filename": f"master-data-backup-{today_ist().isoformat()}.xlsx",
        "token": master_reset.backup_token(current_user.id),
    })


@bp.route("/delete-all", methods=["POST"])
@token_required
@require_superadmin
def delete_all_masters(current_user):
    """Step 2: delete every master list value and every user but the
    superadmin doing it. Needs their password and the token from /backup
    (made within the last 15 minutes)."""
    from app import live, master_reset
    data = request.get_json(silent=True) or {}
    activity.note(target="Master Data", summary="Deleted all master data and users")
    with get_db() as db:
        if not _password_ok(db, current_user, data.get("password") or ""):
            return jsonify({"detail": "Incorrect password. Nothing was deleted."}), 401
        if not master_reset.backup_token_ok(data.get("backupToken"), current_user.id):
            return jsonify({"detail": "Download the backup first (it is made as step one, and is good "
                                      "for 15 minutes). Nothing was deleted.", "code": "backup_first"}), 409
        counts = master_reset.delete_all(db, current_user.id)
    values = sum(v for k, v in counts.items() if k != "users")
    activity.note(target="Master Data",
                  summary=f"Deleted all master data: {values} list value(s) and {counts['users']} user(s) "
                          "(backup downloaded first)")
    live.bump(live.USERS)  # (Master Data and the registers are bumped for this blueprint already)
    return jsonify({"deleted": counts, "values": values, "users": counts["users"]})


@bp.route("/import", methods=["POST"])
@token_required
@require_admin
def import_masters(current_user):
    data = request.get_json(silent=True) or {}
    lists = data.get("lists")
    if not isinstance(lists, dict) or not any(isinstance(lists.get(k), list) for k in MASTERS):
        return jsonify({"detail": "The file has no Master Data sheets to upload."}), 422
    total = sum(len(v) for k, v in lists.items() if k in MASTERS and isinstance(v, list))
    if total > MAX_IMPORT_ROWS:
        return jsonify({"detail": f"Too many rows at once ({total}). At most {MAX_IMPORT_ROWS}."}), 422

    with get_db() as db:
        # The Types sheet's Abbreviation column is taken from a superadmin only.
        report = crud.import_masters(db, lists, can_recode=current_user.role == roles.SUPERADMIN)
    added = sum(c["added"] for c in report["lists"].values())
    updated = sum(c["updated"] for c in report["lists"].values())
    activity.note(
        target="Master Data",
        summary=f"Uploaded the Master Data workbook: {added} added, {updated} updated, "
                f"{len(report['errors'])} skipped",
    )
    report["categories"] = _categories()
    return jsonify(report)


@bp.route("/<category>", methods=["GET"])
@token_required
def list_master(current_user, category):
    spec = get_spec(category)
    if spec is None:
        return _category_404(category)

    include_inactive = _truthy(request.args.get("includeInactive"))
    with get_db() as db:
        rows = crud.list_master(db, spec, include_inactive=include_inactive)
        usage = crud.master_usage_counts(db, spec)
        stock = None
        if spec.key == "type":
            from app import stock_alerts
            stock = stock_alerts.in_stock_counts(db)
        items = []
        for row in rows:
            payload = crud.master_to_dict(row, spec.key)
            payload["inUse"] = usage.get(row.name.lower(), 0)
            if stock is not None:  # peripherals of this type In Stock, next to the threshold
                payload["inStock"] = sum(stock.get(row.name.strip().lower(), {}).values())
            items.append(payload)
        return jsonify({"items": items, "total": len(items)})


@bp.route("/<category>", methods=["POST"])
@token_required
@require_admin
def create_master(current_user, category):
    spec = get_spec(category)
    if spec is None:
        return _category_404(category)

    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    activity.note(target=f"{spec.label}: {name}",
                  summary=f"Added {spec.label} {name!r}")
    if not name:
        return jsonify({"detail": "name is required"}), 400

    with get_db() as db:
        existing = crud.find_master_by_name(db, spec, name)
        if existing is not None:
            return jsonify({"detail": f"{spec.label} '{existing.name}' already exists."}), 409
        refused = _code_refused(current_user, data)
        if refused:
            return refused
        code, problem = _checked_code(db, spec, data)
        if problem:
            return problem
        use, problem = _checked_use(spec, data)
        if problem:
            return problem
        row = crud.create_master(
            db,
            spec,
            name=name,
            description=data.get("description"),
            sort_order=data.get("sortOrder"),
            is_active=data.get("isActive", True),
            code=code,
            used_for=use,
        )
        return jsonify(crud.master_to_dict(row, spec.key)), 201


@bp.route("/type/new-codes", methods=["POST"])
@token_required
@require_admin
def plan_type_codes(current_user):
    """Before a bulk import: the abbreviation each type it would add to
    Master Data would get, so they can be seen and changed first. Also the
    abbreviations already taken (a changed one must not be one of them)."""
    data = request.get_json(silent=True) or {}
    names = data.get("names")
    if not isinstance(names, list):
        return jsonify({"detail": "names must be a list of type names"}), 422
    if len(names) > MAX_BULK_ITEMS:
        return jsonify({"detail": f"Too many types at once ({len(names)}). At most {MAX_BULK_ITEMS}."}), 422
    with get_db() as db:
        return jsonify({
            "items": type_codes.plan_new_codes(db, names),
            "taken": sorted(type_codes.taken_codes(db)),
            "length": type_codes.CODE_LEN,
        })


@bp.route("/<category>/bulk", methods=["POST"])
@token_required
@require_admin
def bulk_create_master(current_user, category):
    spec = get_spec(category)
    if spec is None:
        return _category_404(category)

    data = request.get_json(silent=True) or {}
    items = data.get("items")
    if not isinstance(items, list):
        return jsonify({"detail": "items must be a list of { name, description } objects"}), 422
    if len(items) > MAX_BULK_ITEMS:
        return jsonify({
            "detail": f"Too many values at once ({len(items)}). Please paste at most {MAX_BULK_ITEMS}.",
        }), 422

    use, problem = _checked_use(spec, data)  # Types: the sub-list (Assets / Peripherals) they go to
    if problem:
        return problem
    with get_db() as db:
        added, skipped, errors, created = crud.bulk_create_masters(db, spec, items, used_for=use)
        return jsonify({
            "added": added,
            "skipped": skipped,
            "errors": errors,
            "items": [crud.master_to_dict(r, spec.key) for r in created],
        })


@bp.route("/<category>/<row_id>", methods=["PATCH"])
@token_required
@require_admin
def update_master(current_user, category, row_id):
    spec = get_spec(category)
    if spec is None:
        return _category_404(category)

    data = request.get_json(silent=True) or {}
    with get_db() as db:
        row = crud.get_master(db, spec, row_id)
        if row is None:
            return jsonify({"detail": f"{spec.label} not found"}), 404

        # A Type is fixed once added: its name, sub-list (Assets / Peripherals),
        # description and order cannot be changed here. Retiring / reactivating
        # it, the peripheral "shared" setting and the restock threshold can --
        # and its abbreviation, by a superadmin only.
        if spec.key == "type" and "code" in data and current_user.role != roles.SUPERADMIN:
            activity.note(target=f"{spec.label}: {row.name}",
                          summary=f"Refused: change the abbreviation of {row.name!r} (superadmin only)")
            return jsonify({"detail": CODE_SUPERADMIN_ONLY, "code": "code_superadmin_only"}), 403
        if spec.key == "type":
            fixed = [k for k in TYPE_FIXED_FIELDS if k in data]
            if fixed:
                activity.note(target=f"{spec.label}: {row.name}",
                              summary=f"Refused: edit {spec.label} {row.name!r} ({', '.join(fixed)})")
                return jsonify({
                    "detail": (f"A type cannot be edited. To change '{row.name}', delete it and add it "
                               "again -- a type still used by records cannot be deleted; retire it "
                               "instead and add the new one."),
                    "code": "type_fixed",
                }), 422

        name = data.get("name")
        if name is not None:
            name = str(name).strip()
            if not name:
                return jsonify({"detail": "name cannot be blank"}), 400
            clash = crud.find_master_by_name(db, spec, name)
            if clash is not None and clash.id != row.id:
                return jsonify({"detail": f"{spec.label} '{clash.name}' already exists."}), 409

        if "isShared" in data and spec.key != "type":
            return jsonify({
                "detail": "isShared applies to Types only -- it says whether a "
                          "peripheral of that type can be linked to several assets at once.",
            }), 422

        # The restock threshold of a peripheral type -- the one thing about a
        # type, with Shared and Retire, that can be changed after it is added.
        threshold, set_threshold = None, "restockThreshold" in data
        if set_threshold:
            from app import stock_alerts
            if spec.key != "type" or not type_codes.fits(row.used_for, type_codes.USE_PERIPHERAL):
                return jsonify({"detail": "A restock threshold applies to peripheral types only."}), 422
            threshold, problem = stock_alerts.check_threshold(data.get("restockThreshold"))
            if problem:
                return jsonify({"detail": problem}), 422
            was = row.restock_threshold
            activity.note(
                target=f"{spec.label}: {row.name}",
                summary=(f"Set the restock threshold of {row.name!r}: "
                         f"{'none' if was is None else was} → {'none' if threshold is None else threshold}"),
            )
            if not any(k in data for k in ("name", "description", "sortOrder", "isActive", "isShared",
                                           "code", "usedFor")):
                row = crud.set_restock_threshold(db, row, threshold)
                payload = crud.master_to_dict(row, spec.key)
                payload["assetsUpdated"] = 0
                return jsonify(payload)

        code, problem = _checked_code(db, spec, data, row)
        if problem:
            return problem
        recoded = code and code != (row.code or "")
        use, problem = _checked_use(spec, data)
        if problem:
            return problem
        reused = use and use != type_codes.use_of(row)

        renamed = name and name != row.name
        activity.note(
            target=f"{spec.label}: {row.name}",
            summary=(f"Renamed {spec.label} {row.name!r} → {name!r}" if renamed
                     else f"Edited {spec.label} {row.name!r}")
                    + (f"; abbreviation {row.code or '(none)'} → {code}" if recoded else "")
                    + (f"; used for {type_codes.USE_LABELS[type_codes.use_of(row)]} → "
                       f"{type_codes.USE_LABELS[use]}" if reused else ""),
        )

        row, assets_updated = crud.update_master(
            db,
            spec,
            row,
            name=name,
            description=data.get("description"),
            sort_order=data.get("sortOrder"),
            is_active=data.get("isActive"),
            is_shared=data.get("isShared"),
            code=code,
            used_for=use,
        )
        if set_threshold:
            row = crud.set_restock_threshold(db, row, threshold)
        payload = crud.master_to_dict(row, spec.key)
        payload["assetsUpdated"] = assets_updated
        return jsonify(payload)


@bp.route("/<category>/<row_id>", methods=["DELETE"])
@token_required
@require_superadmin
def delete_master(current_user, category, row_id):
    spec = get_spec(category)
    if spec is None:
        return _category_404(category)

    with get_db() as db:
        row = crud.get_master(db, spec, row_id)
        if row is None:
            return jsonify({"detail": f"{spec.label} not found"}), 404

        activity.note(target=f"{spec.label}: {row.name}",
                      summary=f"Removed {spec.label} {row.name!r}")

        in_use = crud.count_assets_using(db, spec, row.name)
        if in_use:
            return jsonify({
                "detail": (
                    f"'{row.name}' is used by {in_use} asset(s) and can't be deleted. "
                    "Deactivate it instead to remove it from the dropdowns while "
                    "leaving those assets unchanged."
                ),
                "inUse": in_use,
            }), 409

        crud.delete_master(db, row)
        return "", 204

