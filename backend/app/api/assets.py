import io

from flask import Blueprint, jsonify, request, send_file

from typing import Any

from app import (
    activity, approvals, crud, history_export, joiners, notices, qrcodes, registers, roles, secret_serials,
)
from app.api.auth import (
    require_admin, require_edit, require_superadmin, require_write, token_required,
)
from app.core.config import settings
from app.core.security import verify_password
from app.database import get_db
from app.datefmt import display_date, today_ist
from app.registers import Register


def make_blueprint(register: Register) -> Blueprint:
    bp = Blueprint(register.plural, __name__, url_prefix=f"/api/{register.plural}")

    Noun = register.noun.capitalize()
    is_assets = register is registers.ASSETS
    is_software = register is registers.SOFTWARES

    def mark_pending(db, bodies):
        waiting = approvals.pending_map(db, register)
        if waiting:
            for body in bodies:
                if body["id"] in waiting:
                    body["pendingApproval"] = waiting[body["id"]]
        # Updates from an upload waiting in Verification: the record cannot be
        # edited until they are approved or rejected.
        queued = crud.waiting_updates_map(db, register)
        if queued:
            for body in bodies:
                if body["id"] in queued:
                    body["updateWaiting"] = queued[body["id"]]
        return bodies

    def serialize_many(db, items):
        if is_software:
            return mark_pending(db, [crud.asset_to_dict(s) for s in items])
        if is_assets:
            links = crud.linked_peripherals_map(db, [a.id for a in items])
            return mark_pending(db, [crud.asset_to_dict(a, links=links.get(a.id)) for a in items])
        assets = crud.linked_assets_map(db, items)
        shared = crud.shared_type_names(db)
        return mark_pending(db, [crud.asset_to_dict(p, linked_to=assets.get(p.id), shared=shared)
                                 for p in items])

    def frozen(db, items):
        problem = approvals.first_frozen_error(db, items)
        return (jsonify({"detail": [problem], "code": "pending_approval"}), 409) if problem else None

    def no_software_scrap():
        # Software is not scrapped: an expired licence shows as Expired, and a
        # superadmin can delete one permanently.
        activity.note(summary="Refused: scrap a software")
        return jsonify({"detail": ["Software cannot be scrapped. A superadmin can delete a software "
                                   "permanently instead."], "code": "no_scrap"}), 422

    def selling(asset, status) -> bool:
        return (crud.is_verified(asset) and not asset.is_deleted
                and approvals.is_sold(status) and not approvals.is_sold(asset.status))

    def hidden_from(current_user, item) -> bool:
        return not crud.is_verified(item) and not roles.can_verify(current_user.role)

    def sold_error(item):
        if item.is_deleted or not crud.is_sold(item.status):
            return None
        return jsonify({"detail": [f"{item.asset_id} was sold, so it cannot be scrapped."],
                        "code": "sold"}), 409

    def waiting_error(item):
        if crud.is_verified(item):
            return None
        return jsonify({"detail": f"{item.asset_id} is waiting in Verification. "
                                  "Verify it before transferring, scrapping or restoring it."}), 409

    def serialize_one(db, item):
        if is_software:
            return mark_pending(db, [crud.asset_to_dict(item)])[0]
        if is_assets:
            body = crud.asset_to_dict(item, links=crud.linked_peripherals(db, item.id))
        else:
            body = crud.asset_to_dict(item, linked_to=crud.linked_assets(db, item.id),
                                      shared=crud.shared_type_names(db))
        return mark_pending(db, [body])[0]

    def serialize_lookup_hit(db, item, shared):
        if registers.of(item) is registers.SOFTWARES:
            return crud.asset_to_dict(item)
        if registers.of(item) is registers.ASSETS:
            return crud.asset_to_dict(item, links=crud.linked_peripherals(db, item.id))
        return crud.asset_to_dict(item, linked_to=crud.linked_assets(db, item.id),
                                  shared=shared)

    def read_link_ids(data):
        if "linkedPeripheralIds" not in data:
            return None, None
        if not is_assets:
            return None, ("Peripherals are linked to an asset, not to another "
                          "peripheral. Set this on the asset instead.")
        value = data.get("linkedPeripheralIds")
        if value is None:
            return [], None
        if not isinstance(value, list) or any(not isinstance(v, str) for v in value):
            return None, "linkedPeripheralIds must be a list of peripheral ids"
        seen, ids = set(), []
        for v in value:
            if v and v not in seen:
                seen.add(v)
                ids.append(v)
        return ids, None

    def read_release(db, asset, data, link_ids, current_user):
        """`peripheralRelease`: [{id, status, comments}] -- for each peripheral
        untagged by this save, the status it is left with, and why it was
        untagged ("comments": kept as "<its comment>, Untagged Because: <why>").
        {id, scrap: true, comments} (or status SCRAP) scraps it instead, as the
        Scrap button would -- admins only.
        Returns ({peripheral id: {...}}, [ids to scrap], errors)."""
        raw = data.pop("peripheralRelease", None)
        if raw in (None, []):
            return {}, [], []
        if not is_assets or not isinstance(raw, list):
            return {}, [], ["peripheralRelease must be a list of {id, status, comments} for untagged peripherals"]
        current = {p.id: p for p in crud.linked_peripherals(db, asset.id)}
        kept = set(link_ids) if link_ids is not None else set(current)
        out, scrap, errors = {}, [], []
        for item in raw:
            pid = str((item or {}).get("id") or "")
            peripheral = current.get(pid)
            if peripheral is None or pid in kept:
                errors.append("A peripheral given a status on untagging is not being untagged from "
                              f"{asset.asset_id}.")
                continue
            chosen = {"status": str(item.get("status") or "").strip()}
            label = crud.peripheral_label(peripheral)
            # Why it was untagged: kept after the peripheral's own comment as
            # "<comment>, Untagged Because: <why>". One reason at a time --
            # untagging again edits it (an empty one removes it).
            if "comments" in item:
                base, reason = crud.split_untag_comment(peripheral.comments)
                note = str(item.get("comments") or "").strip()
                combined = crud.join_untag_comment(base, note)
                if combined == str(peripheral.comments or "").strip() or (not note and not reason):
                    combined = None   # nothing to change
                if combined is not None and len(combined) > crud.COMMENTS_MAX_LENGTH:
                    errors.append(f"{label}: its comments would be too long with this reason "
                                  f"(at most {crud.COMMENTS_MAX_LENGTH} characters in all). "
                                  "Shorten the reason.")
                    continue
                if combined is not None:
                    chosen["comments"] = combined
            if item.get("scrap") or chosen["status"].upper() == crud.SCRAP_STATUS:
                if not roles.can_write(current_user.role):
                    errors.append(f"{label}: only an admin or superadmin can scrap a peripheral.")
                elif not crud.is_verified(peripheral):
                    errors.append(f"{label} is waiting in Verification. Verify it before scrapping it.")
                elif crud.is_sold(peripheral.status):
                    errors.append(f"{label} was sold, so it cannot be scrapped.")
                else:
                    problem = approvals.first_frozen_error(db, [peripheral])
                    if problem:
                        errors.append(problem)
                    else:
                        chosen.pop("status")
                        out[pid] = chosen
                        scrap.append(pid)
                continue
            if not chosen["status"]:
                errors.append(f"{label}: choose its status.")
                continue
            problems = crud.validate_asset_fields(chosen, partial=True, register=registers.PERIPHERALS,
                                                  current_status=peripheral.status, current=peripheral)
            reserved = crud.reserved_status_error(chosen["status"], peripheral.status)
            if reserved:
                problems = [*problems, reserved]
            if problems:
                errors.extend(f"{label}: {p}" for p in problems)
                continue
            out[pid] = chosen
        return out, scrap, errors

    def scrap_untagged(db, unlinked, scrap_ids, current_user, asset):
        """Untagged and chosen to be scrapped: scrapped as the Scrap button
        would (IT-head approval first when that is on). Returns
        (scrapped asset ids, approval request or None)."""
        items = [p for p in unlinked if p.id in set(scrap_ids) and not p.is_deleted]
        if not items:
            return [], None
        mode = approvals.current_mode(db)
        reason = f"Untagged from {asset.asset_id} to be scrapped"
        if mode == "approve":
            # (Already set to In Stock on untagging -- see update_asset.)
            req = approvals.create_request(db, kind=approvals.SCRAP, register=registers.PERIPHERALS,
                                           items=items, user=current_user, reason=reason)
            activity.note(target=asset.asset_id,
                          summary="Asked the IT head to approve scrapping "
                                  + ", ".join(p.asset_id for p in items))
            return [], req
        for p in items:
            crud.delete_asset(db, p, current_user.username)
        if mode == "inform":
            approvals.notify_done(approvals.SCRAP, registers.PERIPHERALS, items, current_user.username, reason)
        activity.note(target=asset.asset_id,
                      summary=f"Untagged and scrapped {', '.join(p.asset_id for p in items)}")
        return [p.asset_id for p in items], None

    def link_warning(result):
        n = len(result["missing"])
        return (f"{n} scanned code(s) matched no peripheral and were not linked. "
                "They may have been deleted, or belong to another system.")

    def _transfer_onto_asset(db, peripheral, onto_id: str, actor: str):
        if not onto_id:
            return jsonify({"detail": [
                f"This {register.noun} is in use, so it moves onto an asset. "
                "Choose the asset it is being plugged into."
            ]}), 422

        onto = crud.get_asset(db, onto_id, registers.ASSETS)
        if onto is None or not crud.is_verified(onto):
            return jsonify({"detail": ["That asset is no longer in the register."]}), 422

        was = notices.where(peripheral)
        already = [p.id for p in crud.linked_peripherals(db, onto.id)]
        if peripheral.id not in already:
            already.append(peripheral.id)
        crud.link_peripherals(db, onto, already, actor)

        crud.update_asset(db, peripheral, {
            "location": onto.location,
            "floor": onto.floor,
        }, actor)

        db.commit()
        notices.transferred(db, peripheral, was, actor, onto=onto)
        body = serialize_one(db, peripheral)
        body["transferredOnto"] = onto.asset_id
        return jsonify(body)

    @bp.route("", methods=["GET"])
    @token_required
    def list_assets(current_user):
        with get_db() as db:
            items = crud.list_assets(db, register)
            return jsonify({"items": serialize_many(db, items), "total": len(items)})

    @bp.route("", methods=["POST"])
    @token_required
    @require_write
    def create_asset(current_user):
        data = request.get_json(silent=True) or {}
        # A cloned XXXX is not a key (a software's serial, an asset's Windows key).
        secret_serials.drop_mask(data, register.key)
        # Software: "renews" -- the id of an expired software (same name and
        # serial) this entry renews once it is verified.
        renews = str(data.pop("renews", None) or "").strip() if is_software else ""
        # (An asset's price may be entered by anyone who enters assets -- once
        # saved, only the users given access to prices see it.)
        errors = crud.validate_asset_fields(data, partial=False, register=register)
        reserved = crud.reserved_status_error(data.get("status"))
        if reserved:
            errors = [*errors, reserved]
        with get_db() as db:
            taken = crud.duplicate_srl_error(db, data, register=register)
            if taken:
                errors = [*errors, taken]
            target = None
            if renews:
                target = next((t for t in crud.expired_renewal_matches(db, data.get("assetTag"), data.get("srl"))
                               if t.id == renews), None)
                if target is None:
                    errors = [*errors, "The software chosen to renew is no longer an expired software "
                                       "with this Software Name and Serial Number. Choose again."]
            wrong_type = crud.type_use_error(db, register, data)
            if wrong_type:
                errors = [*errors, wrong_type]
            link_ids, link_error = read_link_ids(data)
            if link_error:
                errors = [*errors, link_error]
            if errors:
                return jsonify({"detail": errors}), 422

            asset = crud.create_asset(db, data, current_user.username, register)
            if target is not None:
                asset.renews_id = target.id
                db.commit()
                db.refresh(asset)
                activity.note(target=asset.asset_id,
                              summary=f"Entered {asset.asset_id} to renew expired {target.asset_id} "
                                      "(overwrites it once verified)")
            joiners.check(db, [(asset, None)], current_user.username)
            notices.registered(db, [asset], current_user.username, "entered")
            notices.awaiting_verification(db, [asset], current_user.username, "entered")
            links = None
            if link_ids is not None:
                links = crud.link_peripherals(db, asset, link_ids, current_user.username)
                db.commit()
            body = serialize_one(db, asset)
            if target is not None:
                body["renewsAssetId"] = target.asset_id
            if links and links["missing"]:
                body["linkWarning"] = link_warning(links)
            return jsonify(body), 201

    if is_software:
        @bp.route("/expired-matches", methods=["POST"])
        @token_required
        @require_write
        def expired_matches(current_user):
            """Expired softwares with this Software Name and Serial Number:
            what a new entry may renew (Data Entry asks which). POST, so the
            serial is not written into URLs and server logs."""
            body = request.get_json(silent=True) or {}
            with get_db() as db:
                hits = crud.expired_renewal_matches(db, body.get("name"), body.get("srl"))
                return jsonify({"items": [crud.renewal_dict(t) for t in hits]})

        @bp.route("/<asset_id>/reminders", methods=["POST"])
        @token_required
        def set_reminders(current_user, asset_id):
            """{"on": false} stops the daily renewal reminder email for this
            expired software (for its current Renewal Date); {"on": true}
            resumes it. Superadmin and verifier -- who may edit expired
            software."""
            if not roles.can_edit_expired(current_user.role):
                activity.note(summary="Refused: stop/resume a software's renewal reminder")
                return jsonify({"detail": "Only a superadmin or a verifier can stop or resume a "
                                          "software's renewal reminder."}), 403
            data = request.get_json(silent=True) or {}
            if not isinstance(data.get("on"), bool):
                return jsonify({"detail": 'Send {"on": true} to resume or {"on": false} to stop.'}), 422
            on = data["on"]
            with get_db() as db:
                item = crud.get_asset(db, asset_id, register)
                if item is None or item.is_deleted:
                    return jsonify({"detail": f"{Noun} not found"}), 404
                if not on and not crud.licence_expired(item):
                    return jsonify({"detail": f"{item.asset_id} has not expired, so there is no daily "
                                              "reminder to stop."}), 409
                changed = crud.reminders_muted(item) == on
                crud.set_reminders(db, item, on, current_user.username)
                if changed:
                    from app.datefmt import display_date
                    activity.note(target=item.asset_id,
                                  summary=(f"Resumed the daily renewal reminder for {item.asset_id}" if on else
                                           f"Stopped the daily renewal reminder for {item.asset_id} "
                                           f"(expired {display_date(item.warranty_end)})"))
                return jsonify(serialize_one(db, item))

    @bp.route("/<asset_id>", methods=["GET"])
    @token_required
    def get_asset(current_user, asset_id):
        with get_db() as db:
            asset = crud.get_asset(db, asset_id, register)
            if asset is None or hidden_from(current_user, asset):
                return jsonify({"detail": f"{Noun} not found"}), 404
            return jsonify(serialize_one(db, asset))

    @bp.route("/<asset_id>", methods=["PATCH"])
    @token_required
    @require_edit
    def update_asset(current_user, asset_id):
        data = request.get_json(silent=True) or {}
        # The form shows a hidden key (a software's licence key, an asset's
        # Windows key) as XXXX; sent back unchanged, it means "keep the saved one".
        secret_serials.drop_mask(data, register.key)
        with get_db() as db:
            # A saved asset's price: changed or removed only by the users given
            # access to prices (anyone may enter one on a new asset).
            if is_assets:
                secret_serials.drop_unseen_price(db, current_user, [data])
            asset = crud.get_asset(db, asset_id, register)
            if asset is None:
                return jsonify({"detail": f"{Noun} not found"}), 404
            if crud.update_waiting(db, asset):
                return jsonify({"detail": [crud.update_waiting_error(asset)], "code": "update_waiting"}), 409
            if crud.expired_locked_for(asset, current_user.role):
                activity.note(target=asset.asset_id, summary="Refused: edit an expired software")
                return jsonify({"detail": [crud.expired_edit_error(asset)], "code": "expired"}), 409
            if (asset.verification == crud.REJECTED and asset.created_by
                    and not crud.entered_by(asset, current_user.username)):
                return jsonify({
                    "detail": [f"{asset.asset_id} was sent back to {asset.created_by} for correction. "
                               f"Only {asset.created_by} can correct and resubmit it."],
                    "code": "sent_back",
                }), 409
            errors = crud.validate_asset_fields(data, partial=True, register=register,
                                                current_status=asset.status, current=asset)
            reserved = crud.reserved_status_error(data.get("status"), asset.status)
            if reserved:
                errors = [*errors, reserved]
            taken = crud.duplicate_srl_error(db, data, asset)
            if taken:
                errors = [*errors, taken]
            wrong_type = crud.type_use_error(db, register, data, asset)
            if wrong_type:
                errors = [*errors, wrong_type]
            link_ids, link_error = read_link_ids(data)
            if link_error:
                errors = [*errors, link_error]
            release, scrap_ids, release_errors = read_release(db, asset, data, link_ids, current_user)
            errors = [*errors, *release_errors]
            if errors:
                return jsonify({"detail": errors}), 422
            refused = frozen(db, [asset])
            if refused:
                return refused
            # An asset goes to stock only once its peripherals are untagged.
            if "status" in data:
                blockers = crud.stock_blockers(db, asset, data.get("status"), link_ids)
                if blockers:
                    activity.note(target=asset.asset_id,
                                  summary=f"Refused: send {asset.asset_id} to stock with peripherals linked")
                    return jsonify({"detail": [crud.stock_blocked_message(asset, blockers)],
                                    "code": "untag_first",
                                    "peripherals": [p.asset_id for p in blockers]}), 422

            sale = selling(asset, data.get("status"))
            # Selling an asset: its linked peripherals go to stock -- or are
            # scrapped, if asked (shared ones too with scrapShared).
            scrap_linked = sale and is_assets and bool(data.get("scrapLinked"))
            scrap_shared = scrap_linked and bool(data.get("scrapShared"))
            mode = approvals.current_mode(db) if sale else "off"
            if sale and mode == "approve":
                held = {k: v for k, v in data.items()
                        if k in crud.ALL_FIELD_KEYS or k == "linkedPeripheralIds"}
                if scrap_linked:
                    on = [p.asset_id for p in crud.linked_peripherals(db, asset.id)]
                    if on:
                        held["scrapLinkedPeripherals"] = ", ".join(on)
                        if scrap_shared:
                            held["scrapSharedPeripherals"] = "yes"
                req = approvals.create_request(
                    db, kind=approvals.SALE, register=register, items=[asset],
                    user=current_user, reason=data.get("approvalReason") or "", changes=held)
                activity.note(target=asset.asset_id,
                              summary=f"Asked the IT head to approve marking {asset.asset_id} "
                                      f"as {data.get('status')}")
                body = serialize_one(db, asset)
                body["approvalRequested"] = approvals.request_dict(req, with_items=False)
                return jsonify(body), 202

            holder_before = asset.user
            was_sent_back = asset.verification == crud.REJECTED
            asset = crud.update_asset(db, asset, data, current_user.username,
                                      scrap_linked=scrap_linked, scrap_shared=scrap_shared)
            joiners.check(db, [(asset, holder_before)], current_user.username)
            if was_sent_back and asset.verification == crud.PENDING:
                notices.awaiting_verification(db, [asset], current_user.username, "resubmitted")
            released = getattr(asset, "sale_released", None)
            links = None
            # A sold asset keeps no peripherals: the form's link list is not
            # re-applied (they went to stock). Untagged ones get the status and
            # comments chosen for them.
            scrapped, scrap_req = [], None
            if link_ids is not None and released is None and not crud.is_sold(asset.status):
                if scrap_ids and approvals.current_mode(db) == "approve":
                    # Off the asset, so back with IT (In Stock) until the IT head
                    # decides on scrapping it.
                    stock = crud.in_stock_status(db)
                    for pid in scrap_ids:
                        release[pid] = {**release.get(pid, {}), "status": stock}
                links = crud.link_peripherals(db, asset, link_ids, current_user.username,
                                              release=release)
                db.commit()
                if scrap_ids:
                    scrapped, scrap_req = scrap_untagged(db, links["unlinked"], scrap_ids,
                                                         current_user, asset)
                    db.refresh(asset)
            if sale and mode == "inform":
                approvals.notify_done(approvals.SALE, register, [asset], current_user.username)
            body = serialize_one(db, asset)
            if scrapped:
                body["peripheralsScrapped"] = scrapped
            if scrap_req is not None:
                body["scrapApprovalRequested"] = approvals.request_dict(scrap_req, with_items=False)
            if links and links["missing"]:
                body["linkWarning"] = link_warning(links)
            if released is not None:
                body["linkedReleased"] = released
            return jsonify(body)

    @bp.route("/<asset_id>/transfer", methods=["POST"])
    @token_required
    @require_write
    def transfer_asset(current_user, asset_id):
        data = request.get_json(silent=True) or {}
        location = (data.get("location") or "").strip()
        user_id = (data.get("userId") or "").strip()
        onto_id = (data.get("assetId") or "").strip()

        with get_db() as db:
            asset = crud.get_asset(db, asset_id, register)
            if asset is None:
                return jsonify({"detail": f"{Noun} not found"}), 404
            refused = waiting_error(asset) or frozen(db, [asset])
            if refused:
                return refused
            if crud.update_waiting(db, asset):
                return jsonify({"detail": [crud.update_waiting_error(asset)], "code": "update_waiting"}), 409
            if is_software:
                return jsonify({"detail": ["Software has no location or holder to move. "
                                           "Edit the record instead."]}), 422

            if (register is registers.PERIPHERALS
                    and crud.peripheral_transfer_mode(asset) == crud.TRANSFER_BY_ASSET):
                return _transfer_onto_asset(db, asset, onto_id, current_user.username)

            if not location:
                return jsonify({"detail": ["A destination location is required."]}), 422

            changes: dict[str, Any] = {"location": location}
            if "floor" in data:
                changes["floor"] = (data.get("floor") or "") or None

            if user_id and register is registers.ASSETS:
                holder = crud.get_user(db, user_id)
                if holder is None:
                    return jsonify({"detail": ["That person no longer has a record."]}), 422

                mismatch = crud.transfer_location_error(holder, location)
                if mismatch and not data.get("allowElsewhere"):
                    return jsonify({"detail": [mismatch], "code": "location_mismatch"}), 422

                changes["user"] = holder.full_name
                changes["email"] = holder.email or ""

            name = (data.get("assetTag") or "").strip()
            if name and register is registers.ASSETS:
                changes["assetTag"] = name
            if (crud.handing_over_from_stock(asset, changes)
                    and not (changes.get("assetTag") or asset.asset_tag or "").strip()):
                return jsonify({"detail": [f"Give {asset.asset_id} a name as you assign it -- "
                                           "its old one was cleared when it went into stock."],
                                "code": "name_required"}), 422

            errors = crud.validate_asset_fields(changes, partial=True, register=register,
                                                current_status=asset.status, current=asset)
            if errors:
                return jsonify({"detail": errors}), 422

            holder_before, was = asset.user, notices.where(asset)
            asset = crud.update_asset(db, asset, changes, current_user.username)
            joiners.check(db, [(asset, holder_before)], current_user.username)
            notices.transferred(db, asset, was, current_user.username)
            return jsonify(serialize_one(db, asset))

    def price_hidden(db, current_user) -> bool:
        """An asset's price is not shown at all -- not even its changes in
        History -- to anyone not given access to prices."""
        return is_assets and not secret_serials.can_see_price(db, current_user)

    def shown_events(db, current_user, events):
        if not price_hidden(db, current_user):
            return events
        return [e for e in events if e.field != secret_serials.PRICE_FIELD]

    def history_query(args):
        actions = [a.strip() for a in args.getlist("action") if a.strip()]
        if any(a not in crud.EVENT_ACTIONS for a in actions):
            return None, f"action must be one of {', '.join(crud.EVENT_ACTIONS)}"
        search_in = (args.get("in") or "").strip()
        if search_in and search_in not in crud.HISTORY_SEARCH_IN:
            return None, f"in must be one of {', '.join(crud.HISTORY_SEARCH_IN)}"
        try:
            min_changes = int(args.get("minChanges") or 0)
        except ValueError:
            return None, "minChanges must be a whole number"
        if min_changes < 0:
            return None, "minChanges cannot be negative"
        return {
            "query": args.get("q") or "",
            "action": actions,
            "actor": args.getlist("actor"),
            "field": args.get("field") or "",
            "date_from": args.get("from") or "",
            "date_to": args.get("to") or "",
            "search_in": search_in,
            "types": args.getlist("type"),
            "statuses": args.getlist("status"),
            "min_changes": min_changes,
        }, None

    def history_filters_applied(query):
        out = []
        if query["min_changes"] > 1:
            out.append(f"{query['min_changes']} or more changes")
        if query["query"]:
            out.append(f"search {query['query']!r}" + (f" in {query['search_in']}" if query["search_in"] else ""))
        for key, label in (("types", "type"), ("statuses", "status"), ("action", "what happened"),
                           ("actor", "changed by")):
            if query[key]:
                out.append(f"{label}: {', '.join(query[key])}")
        start, end = display_date(query["date_from"]), display_date(query["date_to"])
        if start and end:
            out.append(f"changed {start} to {end}")
        elif start or end:
            out.append(f"changed from {start}" if start else f"changed until {end}")
        return out

    @bp.route("/history", methods=["GET"])
    @token_required
    def register_history(current_user):
        args = request.args
        try:
            limit = int(args.get("limit", 50))
            offset = int(args.get("offset", 0))
        except ValueError:
            return jsonify({"detail": ["limit and offset must be whole numbers"]}), 422
        query, problem = history_query(args)
        if problem:
            return jsonify({"detail": [problem]}), 422

        with get_db() as db:
            query["hide_price"] = price_hidden(db, current_user)
            items, total = crud.list_history_by_asset(
                db, limit=limit, offset=offset, register=register, **query,
            )
            return jsonify({
                "items": items,
                "total": total,
                "limit": limit,
                "offset": offset,
                "actors": crud.list_event_actors(db, register),
                "actions": crud.EVENT_ACTIONS,
            })

    @bp.route("/history/export", methods=["GET", "POST"])
    @token_required
    def register_history_export(current_user):
        pks = None
        if request.method == "POST":
            activity.dont_record()
            ids = (request.get_json(silent=True) or {}).get("ids")
            if not isinstance(ids, list) or not ids or any(not isinstance(i, str) for i in ids):
                return jsonify({"detail": [f"Choose at least one {register.noun}."]}), 422
            if len(ids) > history_export.MAX_RECORDS:
                return jsonify({"detail": [f"At most {history_export.MAX_RECORDS} at once."]}), 422
            pks = list(dict.fromkeys(ids))
        query, problem = history_query(request.args)
        if problem:
            return jsonify({"detail": [problem]}), 422
        applied = history_filters_applied(query)
        with get_db() as db:
            query["hide_price"] = price_hidden(db, current_user)
            book, _, _ = history_export.history_workbook(
                db, register, current_user.username, applied, pks=pks, **query)
        name = f"{register.plural}-movement-history-{today_ist().strftime('%d-%m-%Y')}.xlsx"
        response = send_file(io.BytesIO(book), as_attachment=True, download_name=name,
                             mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        response.headers["Access-Control-Expose-Headers"] = "Content-Disposition"
        return response

    @bp.route("/<asset_id>/history", methods=["GET"])
    @token_required
    def asset_history(current_user, asset_id):
        with get_db() as db:
            asset = crud.get_asset(db, asset_id, register)
            if asset is None:
                # Permanently deleted: its history is kept, so it is still shown,
                # with what the record was (saved when it was deleted).
                view = crud.deleted_record_view(db, asset_id, register)
                if view is None:
                    return jsonify({"detail": f"{Noun} not found"}), 404
                events = shown_events(db, current_user, crud.list_asset_events(db, asset_id, register=register))
                return jsonify({
                    "items": [crud.event_to_dict(e) for e in events],
                    "total": len(events),
                    "asset": view,
                })
            if hidden_from(current_user, asset):
                return jsonify({"detail": f"{Noun} not found"}), 404
            events = shown_events(db, current_user, crud.list_asset_events(db, asset.id, register=register))
            return jsonify({
                "items": [crud.event_to_dict(e) for e in events],
                "total": len(events),
                "asset": serialize_one(db, asset),
            })

    # (Editing several records at once -- PATCH /bulk, "Edit selected" -- was
    # removed: each record is edited on its own.)

    @bp.route("/bulk-delete", methods=["POST"])
    @token_required
    @require_admin
    def bulk_delete(current_user):
        if is_software:
            return no_software_scrap()
        data = request.get_json(silent=True) or {}
        ids = data.get("ids")

        if not isinstance(ids, list) or not ids:
            return jsonify({"detail": [f"ids must be a non-empty list of {register.noun} ids"]}), 422

        with get_db() as db:
            found = [a for a in (crud.get_asset(db, i, register) for i in ids)
                     if a is not None and crud.is_verified(a)]
            missing = len(ids) - len(found)
            live = [a for a in found if not a.is_deleted]
            already = len(found) - len(live)
            sold = [a for a in live if crud.is_sold(a.status)]
            live = [a for a in live if not crud.is_sold(a.status)]

            if not live:
                if sold:
                    return jsonify({
                        "detail": [f"The selected {register.plural} were sold, so they cannot "
                                   "be scrapped."],
                        "code": "sold",
                    }), 409
                return jsonify({
                    "detail": [f"None of the selected {register.plural} can be deleted."],
                }), 422
            refused = frozen(db, live)
            if refused:
                return refused

            reason = (data.get("reason") or "").strip()
            # Assets only: scrap their linked peripherals too, instead of sending them to stock.
            scrap_linked = bool(data.get("scrapLinked")) and is_assets
            # ...including shared ones still on other assets (taken off all of them).
            scrap_shared = scrap_linked and bool(data.get("scrapShared"))
            mode = approvals.current_mode(db)
            if mode == "approve":
                held = {}
                if scrap_linked:
                    on = sorted({p.asset_id for a in live for p in crud.linked_peripherals(db, a.id)})
                    if on:
                        held = {"scrapLinkedPeripherals": ", ".join(on)}
                        if scrap_shared:
                            held["scrapSharedPeripherals"] = "yes"
                req = approvals.create_request(db, kind=approvals.SCRAP, register=register,
                                               items=live, user=current_user, reason=reason,
                                               changes=held)
                activity.note(target=register.plural,
                              summary=f"Asked the IT head to approve scrapping {len(live)} "
                                      f"{register.plural}")
                return jsonify({
                    "deleted": 0,
                    "alreadyDeleted": already,
                    "notFound": missing,
                    "skippedSold": len(sold),
                    "approvalRequested": approvals.request_dict(req, with_items=False),
                }), 202

            to_stock, scrapped_too, unlinked, off_others = [], [], [], []
            for asset in live:
                crud.delete_asset(db, asset, current_user.username, scrap_linked=scrap_linked,
                                  scrap_shared=scrap_shared)
                released = getattr(asset, "scrap_released", None) or {}
                to_stock += [i for i in released.get("toStock", []) if i not in to_stock]
                scrapped_too += [i for i in released.get("scrapped", []) if i not in scrapped_too]
                unlinked += [i for i in released.get("unlinked", []) if i not in unlinked]
                off_others += [i for i in released.get("offOthers", []) if i not in off_others]
            if mode == "inform":
                approvals.notify_done(approvals.SCRAP, register, live, current_user.username, reason)

            activity.note(
                target=register.plural,
                summary=f"Scrapped {len(live)} {register.plural} at once"
                        + (f"; linked peripherals sent to stock: {', '.join(to_stock[:10])}" if to_stock else "")
                        + (f"; linked peripherals scrapped too: {', '.join(scrapped_too[:10])}"
                           if scrapped_too else "")
                        + (f"; shared peripherals taken off {', '.join(off_others[:10])}"
                           if off_others else "")
                        + (f"; unlinked from {', '.join(unlinked[:10])}"
                           if unlinked and register is registers.PERIPHERALS else ""),
            )
            return jsonify({
                "deleted": len(live),
                "alreadyDeleted": already,
                "notFound": missing,
                "skippedSold": len(sold),
                "peripheralsToStock": to_stock,
                "peripheralsScrapped": scrapped_too,
                "unlinkedFromOthers": off_others,
                "unlinked": unlinked,
            })

    @bp.route("/lookup", methods=["GET"])
    @token_required
    def lookup_asset(current_user):
        raw = request.args.get("q", "")
        scope = (request.args.get("scope") or "").strip().lower()

        with get_db() as db:
            query, matched_by, assets = crud.lookup_assets(
                db, raw, register if scope == "this" else None
            )
            return jsonify({
                "query": query,
                "matchedBy": matched_by,
                "items": [serialize_lookup_hit(db, a, crud.shared_type_names(db))
                          for a in assets],
                "total": len(assets),
            })

    @bp.route("/qr", methods=["POST"])
    @token_required
    def asset_qr_codes(current_user):
        if is_software:
            return jsonify({"detail": ["QR labels are not made for software."]}), 404
        data = request.get_json(silent=True) or {}
        ids = data.get("ids")

        if not isinstance(ids, list) or not ids:
            return jsonify({"detail": [f"ids must be a non-empty list of {register.noun} ids"]}), 422
        if len(ids) > qrcodes.MAX_CODES:
            return jsonify({
                "detail": [f"Up to {qrcodes.MAX_CODES} labels at a time. "
                           f"{len(ids)} were selected -- print them in batches."],
            }), 422

        with get_db() as db:
            found = {}
            for asset_id in ids:
                asset = crud.get_asset(db, asset_id, register)
                if asset is not None and crud.is_verified(asset):
                    found[asset_id] = asset
            items = [qrcodes.asset_qr_dict(found[i]) for i in ids if i in found]
            return jsonify({
                "items": items,
                "total": len(items),
                "notFound": len(ids) - len(items),
            })

    @bp.route("/<asset_id>/restore", methods=["POST"])
    @token_required
    @require_superadmin
    def restore_asset(current_user, asset_id):
        data = request.get_json(silent=True) or {}
        status = (data.get("status") or "").strip() or None

        with get_db() as db:
            asset = crud.get_asset(db, asset_id, register)
            if asset is None:
                return jsonify({"detail": f"{Noun} not found"}), 404
            refused = waiting_error(asset)
            if refused:
                return refused

            problem = crud.restore_status_error(asset, status, db=db)
            if problem:
                return jsonify({"detail": [problem]}), 422

            asset = crud.restore_asset(db, asset, current_user.username, status)
            return jsonify(serialize_one(db, asset))

    @bp.route("/<asset_id>", methods=["DELETE"])
    @token_required
    @require_admin
    def delete_asset(current_user, asset_id):
        if is_software:
            return no_software_scrap()
        with get_db() as db:
            asset = crud.get_asset(db, asset_id, register)
            if asset is None:
                return jsonify({"detail": f"{Noun} not found"}), 404
            refused = waiting_error(asset) or sold_error(asset) or frozen(db, [asset])
            if refused:
                return refused
            mode = approvals.current_mode(db) if not asset.is_deleted else "off"
            if mode == "approve":
                data = request.get_json(silent=True) or {}
                req = approvals.create_request(db, kind=approvals.SCRAP, register=register,
                                               items=[asset], user=current_user,
                                               reason=data.get("reason") or "")
                activity.note(target=asset.asset_id,
                              summary=f"Asked the IT head to approve scrapping {asset.asset_id}")
                return jsonify({"approvalRequested": approvals.request_dict(req, with_items=False)}), 202
            was_live = not asset.is_deleted
            crud.delete_asset(db, asset, current_user.username)
            if mode == "inform" and was_live:
                approvals.notify_done(approvals.SCRAP, register, [asset], current_user.username)
            return "", 204

    @bp.route("/<asset_id>/permanent", methods=["DELETE"])
    @token_required
    @require_superadmin
    def purge_asset(current_user, asset_id):
        data = request.get_json(silent=True) or {}
        password = data.get("password") or ""
        if not password:
            return jsonify({
                "detail": f"Your account password is required to permanently delete a {register.noun}.",
            }), 400

        with get_db() as db:
            user = crud.get_user(db, current_user.id)
            if user is None or not verify_password(password, user.password_hash):
                return jsonify({"detail": "Incorrect password. Nothing was deleted."}), 401

            asset = crud.get_asset(db, asset_id, register)
            if asset is None:
                return jsonify({"detail": f"{Noun} not found"}), 404
            refused = waiting_error(asset) or frozen(db, [asset])
            if refused:
                return refused
            was = crud.purge_asset(db, asset, current_user.username)
            released = getattr(asset, "purge_released", None) or {}
            to_stock = released.get("toStock") or []
            unlinked = [i for i in released.get("unlinked") or [] if i not in to_stock]
            tail = ""
            if is_assets and to_stock:
                tail += (f" Linked peripheral{'s' if len(to_stock) > 1 else ''} "
                         f"{', '.join(to_stock)} sent to stock.")
            if is_assets and unlinked:
                tail += f" Unlinked (still on another asset, or not in use): {', '.join(unlinked)}."
            if not is_assets and unlinked:
                tail += f" Unlinked from {', '.join(unlinked)}."
            activity.note(target=was, summary=f"Permanently deleted {was}." + tail)
            return jsonify({
                "deleted": was,
                "peripheralsToStock": to_stock,
                "unlinked": released.get("unlinked") or [],
                "detail": f"{Noun} {was} was permanently deleted. Its history was kept." + tail,
            })

    @bp.route("", methods=["DELETE"])
    @token_required
    @require_superadmin
    def clear_all_assets(current_user):
        data = request.get_json(silent=True) or {}
        password = data.get("password") or ""
        if not password:
            return jsonify({
                "detail": "Your account password is required to clear the register.",
            }), 400

        with get_db() as db:
            user = crud.get_user(db, current_user.id)
            if user is None or not verify_password(password, user.password_hash):
                return jsonify({"detail": "Incorrect password. Nothing was deleted."}), 401

            going = crud.count_register(db, register)
            activity.note(
                target=register.plural,
                summary=f"CLEARED ALL DATA: {going} {register.plural} deleted permanently",
            )

            crud.clear_all_assets(db, register)
            return "", 204

    @bp.route("/bulk", methods=["POST"])
    @token_required
    @require_admin
    def bulk_import(current_user):
        data = request.get_json(silent=True) or {}
        rows = data.get("rows")
        dedupe_key = data.get("dedupeKey")
        unknown_masters = data.get("unknownMasters") or crud.UNKNOWN_INCLUDE

        if not isinstance(rows, list):
            return jsonify({"detail": ["rows must be a list"]}), 422
        if unknown_masters not in crud.UNKNOWN_MODES:
            return jsonify({
                "detail": [
                    'unknownMasters must be "include" (register values the master '
                    'lists do not have) or "reject" (skip those rows)',
                ],
            }), 422
        if (dedupe_key is not None and dedupe_key != crud.DEDUPE_OFF
                and dedupe_key not in crud.fields_for(register)):
            return jsonify({
                "detail": [
                    'dedupeKey must be null (automatic duplicate check), "none" (import everything), '
                    "or a field key such as assetTag, srl or poNo",
                ],
            }), 422

        with get_db() as db:
            # (A new asset's price is taken from anyone uploading -- like Data
            # Entry; only the users given access to prices see it afterwards.)
            # Abbreviations picked for types not in Master Data yet (shown and
            # editable before the import): all checked first, nothing imported
            # if one is unusable.
            chosen = None
            # Abbreviations picked for new types: a superadmin's only -- anyone
            # else's new types get the ones made up from their names.
            if (register in registers.HARDWARE and unknown_masters == crud.UNKNOWN_INCLUDE
                    and current_user.role == roles.SUPERADMIN):
                from app import type_codes
                chosen, problems = type_codes.check_chosen_codes(db, data.get("typeCodes"))
                if problems:
                    return jsonify({"detail": problems}), 422
            accepted: list = []
            added, skipped, errors, warnings, unknown, normalised = crud.bulk_import_assets(
                db, rows, dedupe_key, current_user.username, register,
                unknown_masters=unknown_masters, accepted_out=accepted,
                type_codes_chosen=chosen,
            )
            notices.registered(db, accepted, current_user.username, "uploaded")
            notices.awaiting_verification(db, accepted, current_user.username, "uploaded")

            accounts = None
            if data.get("createUsers") and not is_software:
                created, user_skipped = crud.create_users_from_names(
                    db,
                    [str(r.get("user") or "") for r in rows if isinstance(r, dict)],
                    settings.NEW_USER_DEFAULT_PASSWORD,
                    emails=crud.emails_by_person(rows),
                    locations=crud.locations_by_person(rows),
                    joining=crud.joining_dates_by_person(rows),
                )
                joined_filled = crud.fill_joining_dates(db, crud.joining_dates_by_person(rows))
                accounts = {
                    "created": created,
                    "skipped": user_skipped,
                    "joiningDatesFilled": joined_filled,
                    "defaultPassword": settings.NEW_USER_DEFAULT_PASSWORD,
                }

            total = len(crud.list_assets(db, register))
            made_accounts = len((accounts or {}).get("created") or [])
            activity.note(
                target=register.plural,
                summary=(
                    f"Imported {added} {register.plural} ({skipped} skipped)"
                    + (f", created {made_accounts} accounts" if made_accounts else "")
                ),
            )
            return jsonify({
                "added": added,
                "skipped": skipped,
                "total": total,
                "awaitingVerification": any(a.verification == crud.PENDING for a in accepted),
                "accounts": accounts,
                "errors": errors,
                "warnings": warnings,
                "unknownMasters": unknown,
                "unknownMastersMode": unknown_masters,
                "normalised": normalised,
            })

    # Update existing records from an uploaded copy of the register (e.g. a
    # Report download with new fields filled in) -- superadmin only. Matched
    # by ID; only filled-in cells that differ are taken, nothing is cleared.
    def bulk_update_rows():
        data = request.get_json(silent=True) or {}
        rows = data.get("rows")
        if not isinstance(rows, list) or any(not isinstance(r, dict) for r in rows):
            return None, (jsonify({"detail": ["rows must be a list of {row, data}"]}), 422)
        if len(rows) > 20000:
            return None, (jsonify({"detail": ["At most 20,000 rows at once."]}), 422)
        return rows, None

    def bulk_update_body(plan):
        return {
            "updates": [{k: u[k] for k in ("row", "assetId", "shown")} for u in plan["updates"]],
            "problems": plan["problems"],
            "notHere": plan["notHere"],
            "unchanged": plan["unchanged"],
            "changes": sum(len(u["changes"]) for u in plan["updates"]),
        }

    @bp.route("/bulk-update/preview", methods=["POST"])
    @token_required
    @require_superadmin
    def bulk_update_preview(current_user):
        activity.dont_record()  # a look, not an action
        rows, problem = bulk_update_rows()
        if problem:
            return problem
        with get_db() as db:
            return jsonify(bulk_update_body(crud.plan_bulk_update(db, register, rows)))

    @bp.route("/bulk-update/submit", methods=["POST"])
    @token_required
    @require_superadmin
    def bulk_update_submit(current_user):
        """The upload's changes go to Verification -- saved to the register
        only once a verifier approves them (api/verification.py)."""
        rows, problem = bulk_update_rows()
        if problem:
            return problem
        file_name = str((request.get_json(silent=True) or {}).get("fileName") or "")[:120]
        with get_db() as db:
            plan = crud.submit_bulk_update(db, register, rows, current_user.username, file_name)
        activity.note(
            target=register.plural,
            summary=(f"Sent updates of {plan['submitted']} {register.plural} from an uploaded register"
                     + (f" ({file_name})" if file_name else "")
                     + f" to Verification: {plan['changed']} field(s), "
                       f"{len(plan['problems'])} row(s) not sent"),
        )
        body = bulk_update_body(plan)
        body.update({"submitted": plan["submitted"], "changed": plan["changed"]})
        return jsonify(body)

    if is_software:
        @bp.route("/serial-access", methods=["GET"])
        @token_required
        def serial_access(current_user):
            """May this profile reveal licence keys with the eye button?"""
            with get_db() as db:
                return jsonify({"canReveal": secret_serials.can_reveal(db, current_user.role),
                                "mask": secret_serials.MASK})

    if is_assets:
        @bp.route("/price-access", methods=["GET"])
        @token_required
        def price_access(current_user):
            """May this user see asset prices (eye button, Report download)?"""
            with get_db() as db:
                return jsonify({"canSee": secret_serials.can_see_price(db, current_user)})

        @bp.route("/link-check", methods=["POST"])
        @token_required
        @require_admin
        def link_check(current_user):
            """Before an asset bulk upload: the Linked Peripherals values that
            would not be linked, row by row ({"rows": [{"row", "text", "srl"}]})
            -- the upload screen shows them by cell, and an upload anyway
            skips just those."""
            activity.dont_record()
            data = request.get_json(silent=True) or {}
            rows = [r for r in (data.get("rows") or []) if isinstance(r, dict)][:20000]
            with get_db() as db:
                plan = crud.resolve_linked_peripherals(
                    db, [(int(r.get("row") or 0), r.get("text"), r.get("srl")) for r in rows])
            problems = [{"row": i, **p} for i, found in sorted(plan.items()) for p in found["problems"]]
            linkable = sum(len(found["ids"]) for found in plan.values())
            return jsonify({"problems": problems, "linkable": linkable})

        @bp.route("/price-totals", methods=["POST"])
        @token_required
        def price_totals(current_user):
            """The Dashboard's Total Amount chart: the prices of these assets
            (the ones the Dashboard shows, its filters applied) added up by
            financial year of purchase (DOP, 1 April - 31 March) -- with the
            ids behind each year, for a click to open them in the Report.
            Only for the users given access to prices (and superadmins); the
            prices themselves are not sent."""
            activity.dont_record()  # a Dashboard view, not an action
            data = request.get_json(silent=True) or {}
            ids = list(dict.fromkeys(str(i) for i in (data.get("ids") or []) if i))[:50000]
            with get_db() as db:
                if not secret_serials.can_see_price(db, current_user):
                    return jsonify({"detail": "You are not allowed to see asset prices."}), 403
                return jsonify(crud.price_totals_by_fiscal_year(db, ids))

    # The register's hidden values: a software's Serial Number; an asset's
    # Windows activation key and price (app/secret_serials.py).
    secrets = secret_serials.secret_fields(register.key)
    if secrets:
        reply_key = {secret_serials.SERIAL_FIELD: "serials",
                     secret_serials.WINDOWS_KEY_FIELD: "windowsKeys",
                     secret_serials.PRICE_FIELD: "prices"}

        @bp.route("/serials", methods=["POST"])
        @token_required
        def export_serials(current_user):
            """The Report download: the real hidden values of the rows being
            downloaded that this user may have ({"serials" | "windowsKeys" |
            "prices": {id: value}}) -- a superadmin: all of them; a user given
            access to asset prices: the prices. Everything else stays masked
            (XXXX). In the Activity Log."""
            data = request.get_json(silent=True) or {}
            ids = [str(i) for i in (data.get("ids") or []) if i][:20000]
            with get_db() as db:
                superadmin = current_user.role == roles.SUPERADMIN
                fields = {f: a for f, a in secrets.items()
                          if superadmin or (f == secret_serials.PRICE_FIELD
                                            and secret_serials.can_see_price(db, current_user))}
                if not fields:
                    return jsonify({"detail": "You are not allowed to download these hidden values."}), 403
                rows = (db.query(register.model).filter(register.model.id.in_(ids)).all()
                        if ids else [])
                out, counts = {}, []
                for field, attr in fields.items():
                    found = {r.id: getattr(r, attr) for r in rows if getattr(r, attr)}
                    out[reply_key[field]] = found
                    counts.append(f"{secret_serials.SECRET_LABELS[field]}s "
                                  f"({len(found)} of {len(ids)} have one)")
                activity.note(target=register.plural,
                              summary=f"Downloaded the {register.plural} report with " + " and ".join(counts))
                return jsonify(out)

        @bp.route("/<asset_id>/serial", methods=["POST"])
        @token_required
        def reveal_serial(current_user, asset_id):
            """The eye button: one record's real hidden key (a software's Serial
            Number; an asset's Windows activation key -- {"field": ...}), for a
            profile allowed under Admin controls. Each reveal is in the Activity Log."""
            data = request.get_json(silent=True) or {}
            field = data.get("field") or next(iter(secrets))
            if field not in secrets:
                return jsonify({"detail": f"field must be one of: {', '.join(secrets)}"}), 422
            what = secret_serials.SECRET_LABELS[field]
            with get_db() as db:
                item = crud.get_asset(db, asset_id, register)
                if item is None or hidden_from(current_user, item):
                    return jsonify({"detail": f"{Noun} not found"}), 404
                if not secret_serials.can_reveal_field(db, current_user, register.key, field):
                    who = "You are" if field == secret_serials.PRICE_FIELD else "Your profile is"
                    return jsonify({"detail": f"{who} not allowed to see {register.noun} {what}s. "
                                              "A superadmin can allow it under Admin controls."}), 403
                activity.note(target=item.asset_id,
                              summary=f"Revealed the {what} of {item.asset_id}"
                                      + (f" ({item.asset_tag})" if item.asset_tag else ""))
                value = getattr(item, secrets[field]) or ""
                body = {"id": item.id, "assetId": item.asset_id, "field": field, "value": value}
                if field == secret_serials.SERIAL_FIELD:
                    body["srl"] = value
                return jsonify(body)

    return bp


bp = make_blueprint(registers.ASSETS)
peripherals_bp = make_blueprint(registers.PERIPHERALS)
softwares_bp = make_blueprint(registers.SOFTWARES)

BLUEPRINTS = (bp, peripherals_bp, softwares_bp)

