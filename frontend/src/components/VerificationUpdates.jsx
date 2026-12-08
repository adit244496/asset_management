import { useEffect, useMemo, useState } from 'react';
import { CheckCheck, X } from 'lucide-react';
import api, { errorMessage } from '../api';
import { useAssets } from '../context/AssetsContext';
import { formatDateTime } from '../lib/dates';
import { TOPIC, useLiveTick } from '../lib/live';
import { REGISTER_LIST, registerOf } from '../lib/registers';
import { notifyVerificationChanged } from '../lib/verification';
import Banner from './Banner';
import SearchBox from './SearchBox';

/* Verification, "Updates from uploads": changes to saved records from an
   "Update existing records" upload (Bulk Upload, superadmin). Each record's
   changed fields with the value now and the value to be saved. Approved, they
   are saved to the register (History records them); rejected (with a
   reason), they are dropped and the record stays as it is.
   Backend: /api/verification/updates[/approve|/reject]. */

const RejectModal = ({ count, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    if (!reason.trim()) return;
    setSaving(true);
    try {
      await onDone(reason.trim());
    } catch (err) {
      setError(errorMessage(err, 'Could not reject.'));
      setSaving(false);
    }
  };
  return (
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div className="modal verify-modal" role="dialog" aria-labelledby="rejectUpdatesTitle">
        <div className="modal-head">
          <h2 id="rejectUpdatesTitle">Reject {count === 1 ? 'this update' : `${count} updates`}</h2>
          <button type="button" className="modal-close" onClick={onClose} title="Close" disabled={saving}>
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          {error && <div className="banner banner-error">{error}</div>}
          <p className="verify-lede">
            The changes are dropped and the {count === 1 ? 'record stays' : 'records stay'} as
            {count === 1 ? ' it is' : ' they are'}. Your reason is kept in the record&rsquo;s History.
          </p>
          <div className="field">
            <label htmlFor="rejectUpdatesReason">Why? *</label>
            <textarea id="rejectUpdatesReason" className="field-input verify-reason" rows={3} maxLength={500}
              value={reason} onChange={(e) => setReason(e.target.value)} disabled={saving} autoFocus
              placeholder="e.g. Wrong vendor for these laptops" />
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className="btn-primary" onClick={submit} disabled={saving || !reason.trim()}>
            <X size={14} /> {saving ? 'Rejecting…' : 'Reject'}
          </button>
        </div>
      </div>
    </div>
  );
};

const VerificationUpdates = ({ onCount }) => {
  const { invalidateAll } = useAssets();
  const [items, setItems] = useState(null);
  const [banner, setBanner] = useState(null);
  const [register, setRegister] = useState('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const liveTick = useLiveTick(TOPIC.verification, { paused: Boolean(rejecting) });

  useEffect(() => {
    let live = true;
    api.get('/verification/updates')
      .then((res) => {
        if (!live) return;
        const list = res.data?.items || [];
        setItems(list);
        onCount?.(list.length);
        setSelected((prev) => {
          const here = new Set(list.map((u) => u.id));
          const kept = [...prev].filter((id) => here.has(id));
          return kept.length === prev.size ? prev : new Set(kept);
        });
      })
      .catch((err) => {
        if (!live) return;
        setItems((prev) => prev || []);
        setBanner({ text: errorMessage(err, 'Could not load the updates waiting.'), kind: 'error' });
      });
    return () => { live = false; };
  }, [reloadKey, liveTick, onCount]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items || []).filter((u) => (register === 'all' || u.register === register)
      && (!q || [u.assetId, u.name, u.type, u.submittedBy, u.fileName, ...u.fields.map((f) => f.label)]
        .some((v) => String(v || '').toLowerCase().includes(q))));
  }, [items, register, query]);
  const chosen = shown.filter((u) => selected.has(u.id));
  const allChosen = shown.length > 0 && chosen.length === shown.length;

  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAll = () => setSelected(allChosen ? new Set() : new Set(shown.map((u) => u.id)));

  const after = (text, kind = 'success') => {
    setBanner({ text, kind });
    setSelected(new Set());
    invalidateAll();
    notifyVerificationChanged();
    setReloadKey((k) => k + 1);
  };

  const approve = async (list) => {
    if (!list.length) return;
    setBusy(true);
    try {
      const res = await api.post('/verification/updates/approve', { ids: list.map((u) => u.id) });
      const d = res.data || {};
      const parts = [];
      if (d.approved?.length) parts.push(`Approved — ${d.changed} field(s) saved to ${d.approved.length} record(s).`);
      if (d.gone?.length) parts.push(`${d.gone.join(', ')} no longer in the register — dropped.`);
      if (d.errors?.length) parts.push(`Not approved: ${d.errors.map((e) => `${e.assetId} (${e.reason})`).join('; ')}`);
      after(parts.join(' ') || 'Nothing to approve.', d.errors?.length ? 'error' : 'success');
    } catch (err) {
      setBanner({ text: errorMessage(err, 'Could not approve.'), kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const reject = async (reason) => {
    const list = rejecting;
    const res = await api.post('/verification/updates/reject', { ids: list.map((u) => u.id), reason });
    setRejecting(null);
    after(`Rejected the updates of ${(res.data?.rejected || []).join(', ')} — they stay as they were.`, 'info');
  };

  return (
    <>
      <Banner banner={banner} onDismiss={() => setBanner(null)} />
      <p className="verify-updates-intro">
        Changes to records already in the register, from an <strong>Update existing records</strong>
        {' '}upload. Nothing is saved until it is approved here.
      </p>
      <div className="verify-filters">
        <select value={register} onChange={(e) => setRegister(e.target.value)} aria-label="Register">
          <option value="all">All registers</option>
          {REGISTER_LIST.map((reg) => <option key={reg.key} value={reg.key}>{reg.label}</option>)}
        </select>
        <SearchBox value={query} onChange={setQuery} placeholder="Search ID, name, field, who uploaded…"
          label="Search the updates waiting" />
      </div>
      <div className="verify-bar">
        <span className="verify-count">
          {items === null ? 'Loading…'
            : !items.length ? 'No updates waiting.'
              : `${shown.length.toLocaleString('en-IN')} update(s)${chosen.length ? ` · ${chosen.length} selected` : ''}`}
        </span>
        <div className="verify-actions">
          {shown.length > 0 && (
            <label className="verify-updates-all">
              <input type="checkbox" checked={allChosen} onChange={toggleAll} /> Select all
            </label>
          )}
          <button type="button" className="btn-secondary verify-btn" disabled={busy || !chosen.length}
            onClick={() => setRejecting(chosen)}>
            <X size={14} /> Reject{chosen.length ? ` (${chosen.length})` : ''}
          </button>
          <button type="button" className="btn-primary verify-btn" disabled={busy || !chosen.length}
            onClick={() => approve(chosen)}>
            <CheckCheck size={14} /> Approve{chosen.length ? ` (${chosen.length})` : ''}
          </button>
        </div>
      </div>

      <div className="verify-updates">
        {shown.map((u) => (
          <div key={u.id} className={`verify-update${selected.has(u.id) ? ' is-selected' : ''}`}>
            <div className="verify-update-head">
              <label className="verify-update-pick">
                <input type="checkbox" checked={selected.has(u.id)} onChange={() => toggle(u.id)}
                  aria-label={`Select the update of ${u.assetId}`} />
                <strong>{u.assetId}</strong>
                {u.name && <span className="verify-update-name">{u.name}</span>}
                <span className="verify-update-reg">{registerOf(u.register).label.replace(/s$/, '')}</span>
              </label>
              <span className="verify-update-meta">
                {u.fields.length} change(s) · uploaded by <strong>{u.submittedBy || '—'}</strong>
                {u.submittedAt ? ` · ${formatDateTime(u.submittedAt)}` : ''}
                {u.fileName ? ` · ${u.fileName}` : ''}
              </span>
            </div>
            {u.missing && (
              <div className="verify-update-warn">No longer in the register (scrapped or deleted) — approving just drops it.</div>
            )}
            <table className="verify-update-table">
              <thead>
                <tr><th>Field</th><th>Now</th><th>New value</th></tr>
              </thead>
              <tbody>
                {u.fields.map((f) => (
                  <tr key={f.field}>
                    <td className="verify-update-field">{f.label}</td>
                    <td className="verify-update-now">
                      {f.current || <em>(blank)</em>}
                      {f.changedSince && <span className="verify-update-flag" title="The saved value changed after the upload">changed since upload</span>}
                    </td>
                    <td className="verify-update-new">{f.new || <em>(blank)</em>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="verify-update-row-actions">
              <button type="button" className="btn-secondary verify-btn" disabled={busy}
                onClick={() => setRejecting([u])}>
                <X size={13} /> Reject
              </button>
              <button type="button" className="btn-primary verify-btn" disabled={busy}
                onClick={() => approve([u])}>
                <CheckCheck size={13} /> Approve
              </button>
            </div>
          </div>
        ))}
        {items !== null && items.length > 0 && !shown.length && (
          <div className="verify-empty">Nothing matches these filters.</div>
        )}
        {items !== null && !items.length && (
          <div className="verify-empty">All caught up. Updates from an &ldquo;Update existing records&rdquo; upload will appear here.</div>
        )}
      </div>

      {rejecting && (
        <RejectModal count={rejecting.length} onClose={() => setRejecting(null)} onDone={reject} />
      )}
    </>
  );
};

export default VerificationUpdates;
