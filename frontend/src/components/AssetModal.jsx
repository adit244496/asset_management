import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, History, Unlink, X } from 'lucide-react';
import api, { errorMessage } from '../api';
import { useAssets } from '../context/AssetsContext';
import { useAuth } from '../context/AuthContext';
import { joinUntagComment, splitUntagComment } from '../lib/historyGroups';
import { isInStock } from '../lib/inventory';
import { ASSET, SOFTWARE, labelFor } from '../lib/registers';
import { emptyAsset, validateAsset } from '../lib/schema';
import { isSerialMask } from '../lib/serialAccess';
import AssetForm from './AssetForm';
import AssetHistory from './AssetHistory';

const chipLabel = (p) => p?.label || [p?.assetId, p?.type].filter(Boolean).join(' · ') || 'the peripheral';

// The untag window's "Scrap" choice: scraps the peripheral as the Scrap
// button would (not a status set by hand -- SCRAP is the scrapped state).
const SCRAP_CHOICE = 'SCRAP';

/* Untagging a peripheral from the asset: choose the status it is left with,
   and say why it was untagged. Its comments then read "<its comment>,
   Untagged Because: <why>" -- its own comment shown here, not editable; the
   reason from an earlier untag comes filled in, to edit. Applied on Save. */
const UntagDialog = ({ peripheral, assetId, statuses, canScrap, onConfirm, onCancel }) => {
  const [status, setStatus] = useState(() => statuses.find((s) => isInStock(s)) || '');
  const [comments, setComments] = useState('');
  const [existing, setExisting] = useState('');
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    api.get(`/peripherals/${encodeURIComponent(peripheral.id)}`)
      .then((res) => {
        if (!live) return;
        const { base, reason } = splitUntagComment(res.data?.comments);
        setExisting(base);
        setComments(reason || '');
      })
      .catch(() => {  })
      .finally(() => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [peripheral.id]);
  const saved = joinUntagComment(existing, comments);
  return (
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="modal modal-narrow untag-modal">
        <div className="modal-head">
          <h2><Unlink size={16} /> Untag {peripheral.assetId || 'peripheral'}</h2>
          <button type="button" className="modal-close" onClick={onCancel} title="Keep it linked">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          <p className="field-hint untag-lead">
            <strong>{chipLabel(peripheral)}</strong> comes off {assetId}. What happens to it now?
            Applied when you save the asset.
          </p>
          <div className="field">
            <label htmlFor="untagStatus">Status of the peripheral *</label>
            <select id="untagStatus" className="field-input" value={status}
              onChange={(e) => setStatus(e.target.value)}>
              <option value="">Select Status</option>
              {statuses.map((s) => <option key={s} value={s}>{s}</option>)}
              {canScrap && <option value={SCRAP_CHOICE}>SCRAP</option>}
            </select>
            {status === SCRAP_CHOICE && (
              <p className="field-hint untag-scrap-note">
                It is scrapped on save, as the Scrap button would — or sent to the IT head
                for approval first, when that is switched on.
              </p>
            )}
          </div>
          <div className="field">
            <span className="field-label">Comment</span>
            <div className="untag-existing" id="untagExisting">
              {!loaded ? 'Loading…' : (existing || <span className="untag-existing-none">No comments yet</span>)}
            </div>
          </div>
          <div className="field">
            <label htmlFor="untagComments">Untagged because</label>
            <textarea id="untagComments" className="field-input" rows={3} value={comments}
              disabled={!loaded} placeholder={loaded ? 'Why it was untagged, its condition…' : 'Loading…'}
              onChange={(e) => setComments(e.target.value)} />
            {loaded && (
              <p className="field-hint untag-preview">
                Saved as: {saved ? <q>{saved}</q> : <em>no comments</em>}
              </p>
            )}
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-secondary" onClick={onCancel}>Keep it linked</button>
          <button type="button" className="btn-primary" disabled={!status || !loaded}
            onClick={() => onConfirm({ status, comments })}>
            Untag
          </button>
        </div>
      </div>
    </div>
  );
};

const AssetModal = ({
  asset, onClose, sentBack = null, onSaved = null, onlyFields = null, fieldLabels = null,
  focusLink = false, highlightLink = false,
  // Every field of the record, leaving out the values the system works out
  // itself (Asset ID, Site, Availability, Linked To) -- so all shown is editable.
  editableOnly = false,
}) => {
  const { assets, updateAsset, register, meta, formOptionsFor } = useAssets();
  const [values, setValues] = useState(() => ({ ...emptyAsset(asset?.register || register), ...asset }));
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pendingNotice, setPendingNotice] = useState('');
  const isAssets = register === ASSET;
  const frozen = asset?.pendingApproval;
  // Updates from an upload wait in Verification: no edits until decided.
  const queued = asset?.updateWaiting;
  const [linked, setLinked] = useState(() => asset?.linkedPeripherals || []);
  const linkRef = useRef(null);
  const [showHistory, setShowHistory] = useState(false);

  // Untagging a peripheral that was linked when the window opened asks what
  // happens to it (UntagDialog); the choices are sent with Save.
  const originalIds = useMemo(() => new Set((asset?.linkedPeripherals || []).map((p) => p.id)), [asset]);
  const [release, setRelease] = useState({});
  const [untagging, setUntagging] = useState(null);
  // Not Sold (a peripheral is not sold) nor SCRAP itself (offered on its own
  // below, to admins, as a real scrap).
  const peripheralStatuses = useMemo(
    () => (formOptionsFor('status') || []).filter((s) => !/sold|scrap/i.test(s)),
    [formOptionsFor],
  );
  const { canWrite: canScrap } = useAuth();
  const askUntag = (peripheral) => (originalIds.has(peripheral.id)
    ? new Promise((resolve) => setUntagging({ peripheral, resolve }))
    : Promise.resolve(true));
  const changeLinked = (list) => {
    setLinked(list);
    // Linked again: nothing to apply to it any more.
    setRelease((r) => Object.fromEntries(Object.entries(r).filter(([id]) => !list.some((p) => p.id === id))));
  };

  useEffect(() => {
    if (!focusLink) return undefined;
    const timer = setTimeout(() => linkRef.current?.focus?.(), 60);
    return () => clearTimeout(timer);
  }, [focusLink]);

  const handleChange = (key, value) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  const handleSave = async () => {
    const all = validateAsset(values, {
      register: assets, selfId: asset.id, registerKey: register, original: asset,
    });
    const found = onlyFields
      ? Object.fromEntries(Object.entries(all).filter(([key]) => onlyFields.includes(key)))
      : all;
    if (Object.keys(found).length) {
      setErrors(found);
      setError('Please fix the highlighted fields below.');
      return;
    }

    // The serial number box was emptied: say so and ask before removing it --
    // not for software, whose Serial Number may simply be left blank.
    const savedSerial = String(asset?.srl ?? '').trim();
    const removingSerial = (asset?.register || register) !== SOFTWARE
      && savedSerial && !String(values.srl ?? '').trim()
      && (!onlyFields || onlyFields.includes('srl'));
    if (removingSerial) {
      const label = labelFor('srl', 'Srl No.', asset?.register || register);
      const which = isSerialMask(savedSerial) ? 'its serial number' : `serial number ${savedSerial}`;
      const ok = window.confirm(
        `${label} is empty.\n\nSaving will remove ${which} from ${asset.assetId || 'this record'}. `
        + 'This is recorded in its history.\n\nRemove it and save?',
      );
      if (!ok) return;
    }

    let toLink = linked;
    if (isAssets && !onlyFields && linkRef.current) {
      const flushed = await linkRef.current.flush();
      if (!flushed.ok) {
        setError('That peripheral could not be linked — see the message under '
          + 'Link Peripherals. Clear the box to save without it.');
        return;
      }
      toLink = flushed.items;
    }

    // An asset goes to stock only once its peripherals are untagged.
    if (isAssets && !onlyFields && isInStock(values.status) && !isInStock(asset.status) && toLink.length) {
      setErrors((prev) => ({ ...prev, status: 'Untag its peripherals first' }));
      setError(`${asset.assetId} still has ${toLink.length} peripheral${toLink.length === 1 ? '' : 's'} `
        + `linked (${toLink.map(chipLabel).join(', ')}). Untag ${toLink.length === 1 ? 'it' : 'them'} first `
        + '— the × on each under Linked Peripherals — then send the asset to stock.');
      return;
    }
    const peripheralRelease = Object.entries(release)
      .filter(([id]) => !toLink.some((p) => p.id === id))
      .map(([id, v]) => (v.status === SCRAP_CHOICE
        ? { id, scrap: true, comments: v.comments }
        : { id, status: v.status, comments: v.comments }));

    setSaving(true);
    setError('');
    try {
      const saved = await updateAsset(asset.id, onlyFields
        ? Object.fromEntries(onlyFields.map((key) => [key, values[key] ?? '']))
        : isAssets
          ? {
            ...values,
            linkedPeripheralIds: toLink.map((p) => p.id),
            ...(peripheralRelease.length ? { peripheralRelease } : {}),
          }
          : values);
      if (saved?.approvalRequested) {
        setPendingNotice('This edit marks it sold, so it has been sent to the IT head for '
          + 'approval. Nothing has changed yet; the record is locked until they decide.');
        return;
      }
      onSaved?.(saved);
      if (saved?.scrapApprovalRequested) {
        setPendingNotice('Saved. Scrapping the untagged peripheral needs the IT head\'s approval, so it has '
          + 'been sent to them; until they decide it stays In Stock and locked.');
        return;
      }
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save changes.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="modal">
        <div className="modal-head">
          <h2>Edit {meta.label.replace(/s$/, '')}</h2>
          <button type="button" className="modal-close" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {pendingNotice && <div className="banner banner-info">{pendingNotice}</div>}
          {sentBack && (
            <div className="banner banner-warning">
              <strong>Sent back{sentBack.by ? ` by ${sentBack.by}` : ''}:</strong> {sentBack.note || 'no reason given'}
              <br />
              Correct it below and press Save &amp; resubmit — it goes back to the verifiers.
            </div>
          )}
          {queued && !frozen && (
            <div className="banner banner-info">
              {queued.fields} change(s) from an upload (by {queued.submittedBy}) are waiting in
              Verification. It cannot be changed until they are approved or rejected.
            </div>
          )}
          {frozen && !pendingNotice && (
            <div className="banner banner-warning">
              Waiting for the IT head to approve its {frozen.kind === 'scrap' ? 'scrapping' : 'sale'}
              {' '}(asked by {frozen.requestedBy}). It cannot be changed until that is decided
              or withdrawn by a superadmin on Master Data &gt; Notifications.
            </div>
          )}
          {error && <div className="banner banner-error">{error}</div>}
          <AssetForm
            values={values}
            errors={errors}
            onChange={handleChange}
            idPrefix="edit"
            originalStatus={asset.status}
            linked={linked}
            onLinkChange={isAssets ? changeLinked : null}
            onLinkRemove={isAssets ? askUntag : null}
            linkDisabled={saving}
            linkRef={linkRef}
            linkHighlight={focusLink || highlightLink}
            onlyFields={onlyFields}
            fieldLabels={fieldLabels}
            hideGenerated={editableOnly}
          />

          {Object.keys(release).length > 0 && (
            <div className="banner banner-info untag-pending">
              <strong>Untagged on save:</strong>{' '}
              {Object.values(release).map((v) => `${chipLabel(v.peripheral)} → ${v.status}`).join('; ')}
            </div>
          )}

          {untagging && (
            <UntagDialog
              peripheral={untagging.peripheral}
              assetId={asset.assetId}
              statuses={peripheralStatuses}
              canScrap={canScrap}
              onCancel={() => { untagging.resolve(false); setUntagging(null); }}
              onConfirm={({ status, comments }) => {
                setRelease((r) => ({ ...r, [untagging.peripheral.id]: { status, comments, peripheral: untagging.peripheral } }));
                untagging.resolve(true);
                setUntagging(null);
              }}
            />
          )}

          <div className="asset-history-section">
            <button
              type="button"
              className="asset-history-toggle"
              onClick={() => setShowHistory((open) => !open)}
              aria-expanded={showHistory}
            >
              {showHistory ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <History size={13} /> History
            </button>
            {showHistory && (
              <div className="asset-history-panel">
                <AssetHistory key={asset.id} assetId={asset.id} assetNumber={asset.assetId} />
              </div>
            )}
          </div>
        </div>

        <div className="modal-foot">
          {pendingNotice ? (
            <button type="button" className="btn-primary" onClick={onClose}>Close</button>
          ) : (
            <>
              <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
              <button type="button" className="btn-primary" onClick={handleSave}
                disabled={saving || Boolean(frozen) || Boolean(queued)}>
                {saving ? 'Saving…' : sentBack ? 'Save & resubmit' : 'Save Changes'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default AssetModal;
