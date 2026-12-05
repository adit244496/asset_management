import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import api, { errorMessage } from '../api';
import { useAuth } from '../context/AuthContext';
import PersonPicker from './PersonPicker';
import './ClearAllModal.css';

const STOCK = 'stock';

/* Deleting user records for good, confirmed with the superadmin's own
   password: every account but yours ("Clear all users"), or -- with
   `target` -- one account. Either way it is in the Activity Log.
   Deleting one account: every asset assigned to that person is first taken
   off them -- sent to stock or transferred to someone in `people` -- chosen
   here for each one. */
const ClearAllUsersModal = ({ total, target = null, people = [], onClose, onCleared }) => {
  const { user } = useAuth();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [clearing, setClearing] = useState(false);

  const one = Boolean(target);
  const doomed = one ? 1 : Math.max(0, (total || 0) - 1);
  const who = one ? `${target.username}${target.fullName ? ` (${target.fullName})` : ''}` : '';

  // The assets this person holds, and what happens to each: STOCK or a user id.
  const [holdings, setHoldings] = useState(one ? null : []);
  const [plan, setPlan] = useState({});
  useEffect(() => {
    if (!one) return undefined;
    let live = true;
    api.get(`/users/${encodeURIComponent(target.id)}/holdings`)
      .then((res) => { if (live) setHoldings(res.data?.items || []); })
      .catch((err) => {
        if (!live) return;
        setHoldings([]);
        setError(errorMessage(err, 'Could not load the assets assigned to this user.'));
      });
    return () => { live = false; };
  }, [one, target?.id]);
  const recipients = useMemo(() => (people || [])
    .filter((p) => p.id !== target?.id && p.isActive && (p.fullName || '').trim())
    .sort((a, b) => a.fullName.localeCompare(b.fullName)), [people, target?.id]);
  const undecided = (holdings || []).filter((h) => !plan[h.id]).length;
  // An asset with peripherals still linked cannot go to stock (untag them first).
  const hasLinks = (h) => (h.linkedPeripherals || []).length > 0;
  // "All of them": to stock -- all that can go (the others keep their choice);
  // unticked -- the stock choices are cleared; a person -- every one transferred.
  const setAll = (value) => setPlan((prev) => Object.fromEntries((holdings || []).map((h) => {
    if (value === STOCK) return [h.id, hasLinks(h) ? (prev[h.id] || '') : STOCK];
    if (value === '') return [h.id, prev[h.id] === STOCK ? '' : (prev[h.id] || '')];
    return [h.id, value];
  })));
  const personById = (id) => (id && id !== STOCK ? recipients.find((p) => p.id === id) || null : null);
  const nameOf = (id) => personById(id)?.fullName || '';
  // The "All of them" line: ticked / filled in while every asset shares that choice.
  const choices = (holdings || []).map((h) => plan[h.id] || '');
  const allSame = choices.length > 0 && choices.every((c) => c === choices[0]) ? choices[0] : '';
  const stockable = (holdings || []).filter((h) => !hasLinks(h));
  const allStock = stockable.length > 0 && stockable.every((h) => plan[h.id] === STOCK);
  const allTo = personById(allSame);

  const handleClear = async () => {
    if (!password) {
      setError('Enter your account password to confirm.');
      return;
    }
    if (one && undecided) {
      setError('Choose what happens to each asset first — send it to stock or transfer it.');
      return;
    }
    setClearing(true);
    setError('');
    try {
      if (one) {
        const assets = (holdings || []).map((h) => (plan[h.id] === STOCK
          ? { id: h.id, action: 'stock' }
          : { id: h.id, action: 'transfer', toUserId: plan[h.id] }));
        await api.delete(`/users/${encodeURIComponent(target.id)}`, { data: { password, assets } });
        const toStock = (holdings || []).filter((h) => plan[h.id] === STOCK).length;
        const moved = (holdings || []).length - toStock;
        onCleared(`User "${target.username}" deleted permanently. It is recorded in the Activity Log.`
          + (toStock ? ` ${toStock} asset(s) sent to stock.` : '')
          + (moved ? ` ${moved} asset(s) transferred.` : ''));
      } else {
        const res = await api.delete('/users', { data: { password } });
        const n = res.data?.deleted ?? doomed;
        onCleared(`Deleted ${n.toLocaleString('en-IN')} account(s). Yours is the only one left.`);
      }
    } catch (err) {
      setError(errorMessage(err, one ? 'Could not delete the user.' : 'Could not clear the user list.'));
      // Holdings changed meanwhile (assigned elsewhere): show the current list.
      if (err.response?.data?.code === 'holds_assets') setHoldings(err.response.data.holdings || []);
      else setPassword('');
    } finally {
      setClearing(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="modal modal-narrow">
        <div className="modal-head">
          <h2>{one ? 'Delete user' : 'Clear all users'}</h2>
          <button type="button" className="modal-close" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {error && <div className="banner banner-error">{error}</div>}

          {one ? (
            <div className="clear-warning">
              <strong>This permanently deletes the user {who}.</strong>
              <ul>
                <li>
                  The record is removed from Master Data &gt; Users &mdash; not just
                  deactivated. They can no longer sign in, and the username is free again.
                </li>
                <li>
                  Any asset assigned to them is taken off them first &mdash; sent to stock or
                  transferred, as you choose below. Each asset&rsquo;s history keeps their
                  name, so the trail survives.
                </li>
                <li>The deletion is recorded in the Activity Log.</li>
                <li>
                  This cannot be undone. To only stop them signing in, deactivate the
                  account instead.
                </li>
              </ul>
            </div>
          ) : null}

          {one && holdings === null && <p className="field-hint">Checking the assets assigned to them&hellip;</p>}
          {one && holdings && holdings.length > 0 && (
            <div className="holdings">
              <div className="holdings-head">
                <strong>
                  {target.fullName || target.username} has {holdings.length} asset
                  {holdings.length === 1 ? '' : 's'} assigned.
                </strong>{' '}
                Take {holdings.length === 1 ? 'it' : 'each one'} off them first &mdash; send it to
                stock, or transfer it to someone else.
              </div>
              {holdings.length > 1 && (
                <div className="holdings-all">
                  <span>All of them:</span>
                  <label className="holdings-stock">
                    <input type="checkbox" checked={allStock}
                      onChange={(e) => setAll(e.target.checked ? STOCK : '')} />
                    Send to stock
                  </label>
                  <PersonPicker
                    id="holdingsAll"
                    offered={recipients}
                    selected={allTo}
                    onPick={(p) => { if (p) setAll(p.id); }}
                    disabled={allStock}
                    placeholder={allStock ? 'All going to stock' : 'Or type a name to transfer them all to…'}
                  />
                </div>
              )}
              <table className="holdings-table">
                <tbody>
                  {holdings.map((h) => {
                    const toStock = plan[h.id] === STOCK;
                    return (
                      <tr key={h.id}>
                        <td>
                          <span className="serial-mono">{h.assetId}</span>
                          <div className="holdings-sub">
                            {[h.assetTag, h.model].filter(Boolean).join(' · ')}
                            {h.verification && h.verification !== 'verified' ? ' · waiting in Verification' : ''}
                          </div>
                          {hasLinks(h) && (
                            <div className="holdings-sub holdings-linked">
                              Peripherals linked ({h.linkedPeripherals.join(', ')}) — it can go to stock
                              only once they are untagged (Edit the asset). Transfer it, or untag them first.
                            </div>
                          )}
                        </td>
                        <td className={plan[h.id] ? '' : 'holdings-unset'}>
                          <div className="holdings-choice">
                            <label className="holdings-stock"
                              title={hasLinks(h) ? 'Untag its peripherals first — or transfer it' : undefined}>
                              <input type="checkbox" checked={toStock} disabled={hasLinks(h)}
                                aria-label={`Send ${h.assetId} to stock`}
                                onChange={(e) => setPlan((p) => ({ ...p, [h.id]: e.target.checked ? STOCK : '' }))} />
                              Send to stock
                            </label>
                            <PersonPicker
                              id={`holding_${h.id}`}
                              offered={recipients}
                              selected={toStock ? null : personById(plan[h.id])}
                              onPick={(p) => setPlan((pl) => ({ ...pl, [h.id]: p ? p.id : '' }))}
                              disabled={toStock}
                              placeholder={toStock ? 'Going to stock' : 'Type a name to transfer it to…'}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="field-hint">
                {undecided
                  ? `${undecided} still to choose.`
                  : `${Object.values(plan).filter((v) => v === STOCK).length} to stock`
                  + (Object.values(plan).some((v) => v !== STOCK)
                    ? `, the rest to ${[...new Set(Object.values(plan).filter((v) => v !== STOCK).map(nameOf))].join(', ')}`
                    : '')
                  + '. Going to stock clears the holder (and the name), and its peripherals go to stock too.'}
              </div>
            </div>
          )}

          {!one && (
            <div className="clear-warning">
              <strong>
                This permanently deletes {doomed.toLocaleString('en-IN')} account(s).
              </strong>
              <ul>
                <li>
                  <strong>Your own account ({user?.username}) is kept</strong> &mdash; it has
                  to be, or nobody could sign in afterwards.
                </li>
                <li>
                  <strong>Every other account goes, including other admins.</strong> Anyone
                  else who signs in will lose access until you recreate them.
                </li>
                <li>
                  Assets and their history are <strong>not</strong> affected &mdash; who
                  created or changed each asset is recorded by name, so the trail survives.
                </li>
                <li>This cannot be undone.</li>
              </ul>
            </div>
          )}

          {/* Own form + hidden username, so the browser's password manager
              does not fill the saved username into the page's search box. */}
          <form className="field" autoComplete="on" onSubmit={(e) => e.preventDefault()}>
            <input type="text" name="username" autoComplete="username" value={user?.username || ''}
              readOnly hidden tabIndex={-1} aria-hidden="true" />
            <label htmlFor="clearUsersPassword">
              Password for {user?.username ? <strong>{user.username}</strong> : 'your account'}
            </label>
            <input
              name="password"
              id="clearUsersPassword"
              className="field-input"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleClear(); } }}
            />
            <div className="field-hint">
              Confirming with your own password is what makes this deliberate.
            </div>
          </form>
        </div>

        <div className="modal-foot">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn-danger"
            onClick={handleClear}
            disabled={clearing || !password || doomed === 0 || (one && (holdings === null || undecided > 0))}
            title={one && undecided > 0 ? 'Choose what happens to each asset first' : undefined}
          >
            {clearing ? 'Deleting…' : (one ? `Delete ${target.username}` : `Delete ${doomed.toLocaleString('en-IN')} account(s)`)}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ClearAllUsersModal;
