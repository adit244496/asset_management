from flask import Blueprint, jsonify, request

from app import activity, crud, roles
from app.api.auth import require_admin, require_superadmin, token_required
from app.core.config import settings
from app.core.security import verify_password
from app.database import get_db

bp = Blueprint("users", __name__, url_prefix="/api/users")


def _truthy(value, default: bool) -> bool:
    """A JSON flag: missing -> default; false/"false"/0/"no" -> False."""
    if value is None:
        return default
    if isinstance(value, str):
        return value.strip().lower() not in ("false", "0", "no", "off", "")
    return bool(value)


def _joining_error(data) -> str | None:
    value = data.get("dateOfJoining")
    if value is None or not str(value).strip():
        return None
    if not crud.DATE_RE.match(str(value).strip()):
        return "Date of Joining must be a valid date (dd-mm-yyyy)"
    return None


@bp.route("", methods=["GET"])
@token_required
@require_admin
def list_users(current_user):
    with get_db() as db:
        users = crud.list_users(db)
        return jsonify([crud.user_out_dict(u) for u in users])


@bp.route("", methods=["POST"])
@token_required
@require_admin
def create_user(current_user):
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    full_name = (data.get("fullName") or "").strip()
    role = data.get("role") or roles.ASSIGNEE
    # The password is one an admin chose, so by default the person must set
    # their own at first sign-in. The form's tick box can turn this off.
    must_change = _truthy(data.get("mustChangePassword"), default=True)

    activity.note(target=username, summary=f"Created account {username!r} as {role}"
                  + (" (must set own password at first sign-in)" if must_change and roles.can_sign_in(role) else ""))

    if not username or not password or not full_name:
        return jsonify({"detail": "username, password, and fullName are required"}), 400
    if not roles.is_valid(role):
        return jsonify({
            "detail": f"role must be one of: {', '.join(roles.ALL_ROLES)}",
        }), 422
    bad_date = _joining_error(data)
    if bad_date:
        return jsonify({"detail": bad_date}), 422
    denied = roles.superadmin_guard_error(current_user.role, requested_role=role)
    if denied:
        return jsonify({"detail": denied}), 403

    with get_db() as db:
        existing = crud.find_user_by_username(db, username)
        if existing is not None:
            return jsonify({
                "detail": f"Username '{existing.username}' already exists.",
            }), 400
        user = crud.create_user(db, username=username, password=password,
                                full_name=full_name, role=role,
                                email=data.get("email"),
                                location=data.get("location"),
                                must_change_password=must_change,
                                date_of_joining=data.get("dateOfJoining"))
        return jsonify(crud.user_out_dict(user)), 201


@bp.route("/bulk", methods=["POST"])
@token_required
@require_admin
def bulk_upload_users(current_user):
    data = request.get_json(silent=True) or {}
    rows = data.get("rows")
    if not isinstance(rows, list) or not rows:
        return jsonify({"detail": "rows must be a non-empty list"}), 422
    if len(rows) > crud.USER_UPLOAD_MAX_ROWS:
        return jsonify({"detail": f"At most {crud.USER_UPLOAD_MAX_ROWS} rows at a time."}), 422

    with get_db() as db:
        result = crud.bulk_upsert_users(db, rows, settings.NEW_USER_DEFAULT_PASSWORD)
    activity.note(target="users", summary=(
        f"Bulk-uploaded the user list: {len(result['created'])} created, "
        f"{len(result['updated'])} updated, {result['unchanged']} unchanged, "
        f"{len(result['skipped'])} skipped"))
    return jsonify(result)


@bp.route("/restore-accounts", methods=["POST"])
@token_required
@require_superadmin
def restore_accounts(current_user):
    """The sealed Accounts sheet of a Master Data backup (made before Delete
    master data): every account put back as it was -- profile, active and
    password included. Refused if the seal does not match. Superadmin only;
    the account doing it is never changed."""
    from app import master_reset
    data = request.get_json(silent=True) or {}
    activity.note(target="Users", summary="Restored user accounts from a Master Data backup")
    with get_db() as db:
        try:
            out = master_reset.restore_accounts(db, data.get("records"), data.get("seal"), current_user)
        except PermissionError as exc:
            activity.note(summary=f"Refused: restore accounts -- {exc}"[:400])
            return jsonify({"detail": str(exc), "code": "bad_seal"}), 403
        except ValueError as exc:
            return jsonify({"detail": str(exc)}), 422
    activity.note(target="Users",
                  summary=f"Restored user accounts from a Master Data backup: {len(out['created'])} added, "
                          f"{len(out['updated'])} updated, {out['unchanged']} unchanged")
    return jsonify(out)


@bp.route("/<user_id>", methods=["PATCH"])
@token_required
@require_admin
def update_user(current_user, user_id):
    data = request.get_json(silent=True) or {}
    role = data.get("role")

    with get_db() as db:
        user = crud.get_user(db, user_id)
        if user is None:
            return jsonify({"detail": "User not found"}), 404

        # A password reset by an admin for someone else: that person must set
        # their own at next sign-in (unless the tick box was cleared). Changing
        # your own password here never forces it.
        resetting_other = bool(data.get("password")) and user.id != current_user.id
        must_change = (_truthy(data.get("mustChangePassword"), default=True)
                       if resetting_other else None)

        changes = []
        if role and role != user.role:
            changes.append(f"profile {user.role} → {role}")
        if data.get("password"):
            changes.append("password reset" + (" (must set own at next sign-in)" if must_change else ""))
        if "isActive" in data and bool(data.get("isActive")) != bool(user.is_active):
            changes.append("deactivated" if not data.get("isActive") else "reactivated")
        for key, label in (("fullName", "name"), ("email", "email"), ("location", "location"),
                           ("dateOfJoining", "date of joining")):
            if key in data:
                changes.append(label)
        activity.note(
            target=user.username,
            summary=f"Updated {user.username}: {', '.join(changes)}" if changes
                    else f"Updated {user.username}",
        )

        refusal = roles.role_change_error(user.role, role)
        if refusal:
            return jsonify({"detail": refusal}), 422
        bad_date = _joining_error(data)
        if bad_date:
            return jsonify({"detail": bad_date}), 422

        denied = roles.superadmin_guard_error(current_user.role, user.role, role)
        if denied:
            return jsonify({"detail": denied}), 403

        user = crud.update_user(
            db,
            user,
            full_name=data.get("fullName"),
            role=role,
            is_active=data.get("isActive"),
            password=data.get("password"),
            email=data.get("email"),
            location=data.get("location"),
            date_of_joining=data.get("dateOfJoining"),
            must_change_password=must_change,
        )
        return jsonify(crud.user_out_dict(user))


@bp.route("", methods=["DELETE"])
@token_required
@require_superadmin
def clear_all_users(current_user):
    data = request.get_json(silent=True) or {}
    password = data.get("password") or ""
    if not password:
        return jsonify({
            "detail": "Your account password is required to clear the user list.",
        }), 400

    with get_db() as db:
        user = crud.get_user(db, current_user.id)
        if user is None or not verify_password(password, user.password_hash):
            return jsonify({"detail": "Incorrect password. No accounts were deleted."}), 401

        deleted = crud.clear_all_users(db, keep_user_id=user.id)
        return jsonify({"deleted": deleted, "kept": crud.count_users(db)})


def _holding_dict(db, asset) -> dict:
    return {"id": asset.id, "assetId": asset.asset_id, "assetTag": asset.asset_tag or "",
            "model": asset.model or "", "type": asset.type or "", "status": asset.status or "",
            "location": asset.location or "", "user": asset.user or "",
            "verification": asset.verification,
            # Peripherals still linked: it cannot go to stock until they are untagged.
            "linkedPeripherals": [crud.peripheral_label(p) for p in crud.linked_peripherals(db, asset.id)]}


@bp.route("/<user_id>/holdings", methods=["GET"])
@token_required
@require_superadmin
def user_holdings(current_user, user_id):
    """The assets assigned to this person -- each must be sent to stock or
    transferred before the user can be deleted."""
    with get_db() as db:
        user = crud.get_user(db, user_id)
        if user is None:
            return jsonify({"detail": "User not found"}), 404
        return jsonify({"items": [_holding_dict(db, a) for a in crud.assets_held_by(db, user)]})


@bp.route("/<user_id>", methods=["DELETE"])
@token_required
@require_superadmin
def delete_user(current_user, user_id):
    """Delete one user record permanently -- a superadmin only, confirmed with
    their own password. Every asset assigned to the person is first taken off
    them: `assets` = [{id, action: "stock" | "transfer", toUserId}] must cover
    each one (409 with the list otherwise). Kept in the Activity Log. To only
    stop someone signing in, deactivate the account instead (PATCH isActive)."""
    data = request.get_json(silent=True) or {}
    password = data.get("password") or ""
    with get_db() as db:
        user = crud.get_user(db, user_id)
        if user is None:
            return jsonify({"detail": "User not found"}), 404
        label = f"{user.username}" + (f" ({user.full_name})" if user.full_name else "") + f", {user.role}"
        activity.note(target=user.username, summary=f"Deleted user {label} permanently")
        if not password:
            return jsonify({"detail": "Your account password is required to delete a user."}), 400
        me = crud.get_user(db, current_user.id)
        if me is None or not verify_password(password, me.password_hash):
            return jsonify({"detail": "Incorrect password. The user was not deleted."}), 401
        if user.id == current_user.id:
            return jsonify({"detail": "You can't delete your own account."}), 422
        if user.role == roles.SUPERADMIN and user.is_active and crud.count_active_superadmins(db) <= 1:
            return jsonify({"detail": "This is the last active superadmin and can't be deleted."}), 422

        # Every asset they hold is taken off them first: to stock, or to someone else.
        held = crud.assets_held_by(db, user)
        chosen = {str(c.get("id")): c for c in (data.get("assets") or []) if isinstance(c, dict)}
        plan, problems = {}, []
        for asset in held:
            c = chosen.get(asset.id)
            action = (c or {}).get("action")
            if action == "stock":
                linked = crud.linked_peripherals(db, asset.id)
                if linked:
                    problems.append(crud.stock_blocked_message(asset, linked)
                                    + " Or transfer it to someone instead.")
                else:
                    plan[asset.id] = "stock"
            elif action == "transfer":
                to = crud.get_user(db, str(c.get("toUserId") or ""))
                if to is None or to.id == user.id or not (to.full_name or "").strip():
                    problems.append(f"{asset.asset_id}: choose who to transfer it to.")
                else:
                    plan[asset.id] = to.id
            else:
                problems.append(f"{asset.asset_id}: send it to stock or transfer it to someone.")
        if problems:
            return jsonify({
                "detail": [f"{user.full_name or user.username} still has {len(held)} asset(s) assigned. "
                           "Each must be sent to stock or transferred before the user can be deleted."]
                          + problems,
                "code": "holds_assets",
                "holdings": [_holding_dict(db, a) for a in held],
            }), 409

        released = crud.release_holdings(db, user, plan, current_user.username) if held else None
        if released:
            parts = []
            if released["toStock"]:
                parts.append(f"to stock: {', '.join(released['toStock'])}")
            if released["transferred"]:
                parts.append(f"transferred: {', '.join(released['transferred'])}")
            activity.note(summary=f"Deleted user {label} permanently -- their assets first "
                                  + "; ".join(parts))
        crud.delete_user(db, user)
        return "", 204

