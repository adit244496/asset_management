import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Eye, EyeOff, ListPlus, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import api, { errorMessage } from '../api';
import Banner from '../components/Banner';
import DeleteMasterDataModal from '../components/DeleteMasterDataModal';
import MasterBulkAdd from '../components/MasterBulkAdd';
import MasterWorkbookUpload from '../components/MasterWorkbookUpload';
import FieldFilterBar from '../components/FieldFilterBar';
import MasterOptionModal from '../components/MasterOptionModal';
import NotificationsPanel from '../components/NotificationsPanel';
import UsersPanel from '../components/UsersPanel';
import { useAuth } from '../context/AuthContext';
import { useMasters } from '../context/MastersContext';
import { EMPTY_FILTER, applyFieldFilter, isFiltering } from '../lib/fieldFilter';
import { TOPIC, useLiveEvent } from '../lib/live';
import { masterHaystack } from '../lib/masterSearch';
import { downloadMasterWorkbook } from '../lib/masterWorkbook';
import { registerOf } from '../lib/registers';
import './MasterDataPage.css';

const USERS_TAB = 'users';
const NOTIFY_TAB = 'notifications';
const SUB_LISTS = { floor: 'location' };
const TYPE_VIEWS = [
  { key: 'asset', label: 'Assets', one: 'Asset', other: 'peripherals' },
  { key: 'peripheral', label: 'Peripherals', one: 'Peripheral', other: 'assets' },
];
const inTypeView = (row, view) => !row.usedFor || row.usedFor === 'both' || row.usedFor === view;
const THRESHOLD_MAX = 100000;

/* A peripheral type's restock threshold: digits only, saved on Enter or on
   leaving the box; blank = not watched. Beside it, how many are In Stock --
   red once that is at or below the threshold. */
const ThresholdCell = ({ row, busy, onSave }) => {
  const saved = row.restockThreshold ?? null;
  const [draft, setDraft] = useState(null);
  const shown = draft ?? (saved === null ? '' : String(saved));
  const inStock = row.inStock ?? 0;
  const low = saved !== null && inStock <= saved;

  const commit = () => {
    if (draft === null) return;
    const next = draft === '' ? null : Number(draft);
    setDraft(null);
    if (next !== saved) onSave(row, next);
  };

  return (
    <div className="master-threshold">
      <input
        type="text"
        inputMode="numeric"
        className="master-threshold-input"
        value={shown}
        placeholder="—"
        maxLength={String(THRESHOLD_MAX).length}
        disabled={busy}
        aria-label={`Restock threshold for ${row.name}`}
        title="Alert when this many or fewer are In Stock. Blank = not watched."
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, '');
          setDraft(digits && Number(digits) > THRESHOLD_MAX ? String(THRESHOLD_MAX) : digits);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === 'Escape') setDraft(null);
          if (e.key.length === 1 && !/\d/.test(e.key) && !e.ctrlKey && !e.metaKey) e.preventDefault();
        }}
        onBlur={commit}
      />
      <span className={`master-stock${low ? ' is-low' : ''}`}
        title={low ? 'At or below the threshold — the stock alert is emailed' : 'Peripherals of this type In Stock'}>
        {inStock.toLocaleString('en-IN')} in stock{low ? ' · low' : ''}
      </span>
    </div>
  );
};

/* Superadmin only: change a type's abbreviation. New IDs of the type use the
   new one; IDs already given keep the old one. */
const AbbreviationModal = ({ row, onClose, onSaved }) => {
  const [code, setCode] = useState(row.code || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const valid = /^[A-Z][A-Z0-9]{2}$/.test(code);
  const changed = code !== (row.code || '');

  const save = async () => {
    if (!valid) {
      setError('Exactly 3 letters or digits, starting with a letter (e.g. LAP, HDD, DE1).');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api.patch(`/masters/type/${encodeURIComponent(row.id)}`, { code });
      onSaved(`Abbreviation of "${row.name}" changed ${row.code || '(none)'} → ${code}: new IDs are `
        + `${code}_…; IDs already given stay as they are.`);
    } catch (err) {
      setError(errorMessage(err, 'Could not change the abbreviation.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal modal-narrow abbr-modal">
        <div className="modal-head">
          <h2>Abbreviation of {row.name}</h2>
          <button type="button" className="modal-close" onClick={onClose} title="Close"><X size={18} /></button>
        </div>
        <div className="modal-body">
          {error && <div className="banner banner-error">{error}</div>}
          <div className="field">
            <label htmlFor="abbrCode">Abbreviation *</label>
            <input
              id="abbrCode"
              className="field-input serial-mono"
              type="text"
              autoFocus
              maxLength={3}
              value={code}
              onChange={(e) => { setCode(e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase()); setError(''); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (changed) save(); } }}
            />
            <div className="field-hint">
              Exactly 3 letters or digits, starting with a letter; each type needs its own.
            </div>
          </div>
          {changed && valid && (
            <div className="banner banner-info">
              New {row.name} records will be numbered <strong>{code}_…</strong>. IDs already
              given{row.code ? <> ({row.code}_…)</> : null} stay as they are.
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" onClick={save} disabled={saving || !changed}>
            {saving ? 'Saving…' : 'Save abbreviation'}
          </button>
        </div>
      </div>
    </div>
  );
};

const MasterDataPage = ({ initialTab = null }) => {
  const { categories, loaded, reload: reloadMasters } = useMasters();
  const { isSuperadmin } = useAuth();
  const [selected, setSelected] = useState(initialTab);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState(null);
  const [modalOption, setModalOption] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [recoding, setRecoding] = useState(null);  // the type whose abbreviation is being changed
  const [deletingAll, setDeletingAll] = useState(false);
  const [filter, setFilter] = useState(EMPTY_FILTER);
  // Type is one list shown as two: Assets and Peripherals (its "used for").
  const [typeView, setTypeView] = useState(TYPE_VIEWS[0].key);

  const active = (selected === NOTIFY_TAB && !isSuperadmin ? null : selected)
    || categories[0]?.key || null;
  const spec = categories.find((c) => c.key === active) || null;
  const parentOf = (c) => SUB_LISTS[c.key]
    || (c.classification ? categories.find((o) => o.field === c.field && o.classification)?.key : null);
  const tabLabel = (c) => (c.key === 'type' ? c.label
    : c.classification ? `${c.field[0].toUpperCase()}${c.field.slice(1)}s` : c.plural);
  const subLabel = (c) => (c.classification ? registerOf(c.classification).label : c.plural);
  const tabCategories = categories.filter((c) => !parentOf(c) || parentOf(c) === c.key);
  const activeTab = (spec && parentOf(spec)) || active;
  const family = categories.filter((c) => c.key === activeTab || parentOf(c) === activeTab);
  const showingUsers = active === USERS_TAB;
  const showingNotify = active === NOTIFY_TAB;

  const load = useCallback(async (key, { quiet = false } = {}) => {
    if (!key || key === USERS_TAB || key === NOTIFY_TAB) return;
    if (!quiet) setLoading((prev) => (prev ? prev : true));
    try {
      const res = await api.get(`/masters/${encodeURIComponent(key)}?includeInactive=true`);
      setRows(res.data?.items || []);
    } catch (err) {
      if (quiet) return;
      setBanner({ text: errorMessage(err, 'Could not load this master table.'), kind: 'error' });
      setRows([]);
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => { load(active); }, [active, load]);

  // Someone else changed a master list: refresh the table shown, quietly.
  // An open add/edit dialog keeps its own copy, so typing is not disturbed.
  useLiveEvent(TOPIC.masters, () => { load(active, { quiet: true }); });

  const refreshAll = useCallback(async () => {
    await load(active);
    reloadMasters().catch(() => { });
  }, [active, load, reloadMasters]);

  const selectCategory = (key) => {
    if (key === active) return;
    setSelected(key);
    setBanner(null);
    setFilter(EMPTY_FILTER);
  };

  const openCreate = () => { setModalOption(null); setModalOpen(true); };
  const openEdit = (row) => { setModalOption(row); setModalOpen(true); };

  const handleSaved = async (message) => {
    setModalOpen(false);
    setModalOption(null);
    setBanner({ text: message, kind: 'success' });
    await refreshAll();
  };

  const handleBulkDone = async (message) => {
    setBulkOpen(false);
    setBanner({ text: message, kind: 'success' });
    await refreshAll();
  };

  const downloadAll = async () => {
    setDownloading(true);
    try {
      const res = await api.get('/masters/export');
      await downloadMasterWorkbook(res.data?.categories || categories, res.data?.items || {}, {
        users: res.data?.users || [],
      });
    } catch (err) {
      setBanner({ text: errorMessage(err, 'Could not download the master data.'), kind: 'error' });
    } finally {
      setDownloading(false);
    }
  };

  const handleAllDone = async (message, kind = 'success') => {
    setUploadOpen(false);
    setBanner({ text: message, kind });
    await refreshAll();
  };

  const existingNames = rows.map((r) => r.name);

  const toggleActive = async (row) => {
    setBusyId(row.id);
    try {
      await api.patch(`/masters/${encodeURIComponent(active)}/${encodeURIComponent(row.id)}`, {
        isActive: !row.isActive,
      });
      setBanner({
        text: row.isActive
          ? `"${row.name}" retired — it is no longer offered on new assets. Existing assets are unchanged.`
          : `"${row.name}" reactivated.`,
        kind: 'success',
      });
      await refreshAll();
    } catch (err) {
      setBanner({ text: errorMessage(err, 'Could not update this value.'), kind: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const toggleShared = async (row) => {
    setBusyId(row.id);
    try {
      await api.patch(`/masters/type/${encodeURIComponent(row.id)}`, {
        isShared: !row.isShared,
      });
      setBanner({
        text: row.isShared
          ? `A "${row.name}" now belongs to one asset at a time — linking one to another `
          + 'asset will move it.'
          : `A "${row.name}" can now be linked to several assets at once.`,
        kind: 'success',
      });
      await refreshAll();
    } catch (err) {
      setBanner({ text: errorMessage(err, 'Could not update this value.'), kind: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const saveThreshold = async (row, value) => {
    setBusyId(row.id);
    try {
      await api.patch(`/masters/type/${encodeURIComponent(row.id)}`, { restockThreshold: value });
      setBanner({
        text: value === null
          ? `"${row.name}" is no longer watched for low stock.`
          : `Restock threshold of "${row.name}" set to ${value}: the stock alert is emailed when `
          + `${value} or fewer are In Stock.`,
        kind: 'success',
      });
      await refreshAll();
    } catch (err) {
      setBanner({ text: errorMessage(err, 'Could not save the restock threshold.'), kind: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (row) => {
    const label = spec?.label || 'value';
    if (!window.confirm(`Delete the ${label} "${row.name}"? This can't be undone.`)) return;
    setBusyId(row.id);
    try {
      await api.delete(`/masters/${encodeURIComponent(active)}/${encodeURIComponent(row.id)}`);
      setBanner({ text: `"${row.name}" deleted.`, kind: 'success' });
      await refreshAll();
    } catch (err) {
      setBanner({ text: errorMessage(err, 'Could not delete this value.'), kind: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const isTypes = active === 'type';
  const view = TYPE_VIEWS.find((v) => v.key === typeView) || TYPE_VIEWS[0];
  // "Shared" (linked to several assets at once) is a peripheral setting.
  const showShared = isTypes && view.key === 'peripheral';
  const colCount = isTypes ? (showShared ? 6 : 4) : 3;
  const listRows = useMemo(
    () => (isTypes ? rows.filter((r) => inTypeView(r, view.key)) : rows),
    [rows, isTypes, view.key],
  );
  const listLabel = isTypes ? `${view.one} Type` : (spec?.label || 'Value');

  const filterFields = useMemo(() => [
    { key: 'name', label: spec?.label || 'Value', search: true, get: (r) => r.name },
    ...(isTypes ? [{ key: 'code', label: 'Abbreviation', search: true, get: (r) => r.code }] : []),
    { key: 'description', label: 'Description', search: true, get: (r) => r.description },
    {
      key: 'state', label: 'Active / Retired', get: (r) => (r.isActive ? 'active' : 'retired'),
      options: [{ value: 'active', label: 'Active' }, { value: 'retired', label: 'Retired' }],
    },
    {
      key: 'used', label: 'In use', get: (r) => ((r.inUse || 0) > 0 ? 'used' : 'unused'),
      options: [{ value: 'used', label: 'Used by records' }, { value: 'unused', label: 'Not used' }],
    },
    ...(showShared ? [{
      key: 'shared', label: 'Shared', get: (r) => (r.isShared ? 'shared' : 'single'),
      options: [{ value: 'shared', label: 'Several assets' }, { value: 'single', label: 'One at a time' }],
    }] : []),
  ], [spec?.label, isTypes, showShared]);

  const shown = useMemo(
    () => applyFieldFilter(listRows, filter, filterFields, masterHaystack),
    [listRows, filter, filterFields],
  );
  const searching = isFiltering(filter);

  const activeCount = listRows.filter((r) => r.isActive).length;
  const retiredCount = listRows.length - activeCount;

  return (
    <div className="page-scroll">
      <div className="page-card">
        <div className="page-header master-page-header">
          <div>
            <h1>Master Data</h1>
          </div>
          {categories.length > 0 && !showingUsers && !showingNotify && (
            <div className="master-all-actions">
              <button
                type="button"
                className="btn-secondary master-create-btn"
                onClick={downloadAll}
                disabled={downloading}
                title="Every list and the users in one Excel workbook, a sheet each"
              >
                <Download size={14} /> {downloading ? 'Preparing…' : 'Download all'}
              </button>
              <button
                type="button"
                className="btn-secondary master-create-btn"
                onClick={() => setUploadOpen(true)}
                title="Fill the lists and users from a Master Data workbook"
              >
                <Upload size={14} /> Upload workbook
              </button>
              {isSuperadmin && (
                <button
                  type="button"
                  className="btn-danger master-create-btn"
                  onClick={() => setDeletingAll(true)}
                  title="Download a backup, then delete every list value and every user but you"
                >
                  <Trash2 size={14} /> Delete master data
                </button>
              )}
            </div>
          )}
        </div>

        {!showingUsers && !showingNotify && <Banner banner={banner} onDismiss={() => setBanner(null)} />}

        {!categories.length ? (
          <div className="panel">
            {loaded ? 'No master tables are configured on the server.' : 'Loading master tables…'}
          </div>
        ) : (
          <>
            <div className="master-tabs" role="tablist">
              {tabCategories.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  role="tab"
                  aria-selected={c.key === activeTab}
                  className={`master-tab${c.key === activeTab ? ' active' : ''}`}
                  onClick={() => selectCategory(c.key)}
                >
                  {tabLabel(c)}
                </button>
              ))}
              <button
                type="button"
                role="tab"
                aria-selected={showingUsers}
                className={`master-tab master-tab-users${showingUsers ? ' active' : ''}`}
                onClick={() => selectCategory(USERS_TAB)}
              >
                Users
              </button>
              {isSuperadmin && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={showingNotify}
                  className={`master-tab${showingNotify ? ' active' : ''}`}
                  onClick={() => selectCategory(NOTIFY_TAB)}
                >
                  Notifications
                </button>
              )}
            </div>

            {showingNotify ? <NotificationsPanel /> : showingUsers ? <UsersPanel /> : (
              <>
                {family.length > 1 && (
                  <div className="master-sublists" role="tablist" aria-label={`${tabLabel(family[0])} lists`}>
                    {family.map((c) => (
                      <button
                        key={c.key}
                        type="button"
                        role="tab"
                        aria-selected={c.key === active}
                        className={`master-sublist${c.key === active ? ' active' : ''}`}
                        onClick={() => selectCategory(c.key)}
                      >
                        {subLabel(c)}
                      </button>
                    ))}
                  </div>
                )}
                {isTypes && (
                  <div className="master-sublists" role="tablist" aria-label="Type lists">
                    {TYPE_VIEWS.map((v) => (
                      <button
                        key={v.key}
                        type="button"
                        role="tab"
                        aria-selected={v.key === view.key}
                        className={`master-sublist${v.key === view.key ? ' active' : ''}`}
                        onClick={() => { setTypeView(v.key); setFilter(EMPTY_FILTER); }}
                      >
                        {v.label}
                      </button>
                    ))}
                  </div>
                )}
                {isTypes && (
                  <p className="master-type-note">
                    A type cannot be edited once added. To change one, delete it and add it again — a
                    type still used by records cannot be deleted, so retire it and add the new one.
                    {showShared && ' Shared and Restock threshold can be changed here at any time.'}
                    {isSuperadmin
                      ? ' As superadmin you can change a type’s abbreviation with the pencil (IDs already given keep theirs).'
                      : ' Only a superadmin can change a type’s abbreviation.'}
                  </p>
                )}
                <FieldFilterBar
                  key={isTypes ? `${active}-${view.key}` : active}
                  fields={filterFields}
                  value={filter}
                  onChange={setFilter}
                  allPlaceholder={`Search ${isTypes ? `${view.one.toLowerCase()} types` : (spec?.plural?.toLowerCase() || 'values')}…`}
                >
                  <span className="master-meta">
                    {searching && `${shown.length.toLocaleString('en-IN')} of ${listRows.length.toLocaleString('en-IN')} — `}
                    {activeCount.toLocaleString('en-IN')} active
                    {retiredCount > 0 && `, ${retiredCount.toLocaleString('en-IN')} retired`}
                  </span>
                  <div className="master-toolbar-actions">
                    <button type="button" className="btn-secondary master-create-btn" onClick={() => setBulkOpen(true)}>
                      <ListPlus size={14} /> Bulk Add
                    </button>
                    <button type="button" className="btn-primary master-create-btn" onClick={openCreate}>
                      <Plus size={14} /> New {listLabel}
                    </button>
                  </div>
                </FieldFilterBar>

                <div className="data-table-wrap master-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>{listLabel}</th>
                        {isTypes && (
                          <th title="Starts the ID of every new asset or peripheral of this type, e.g. LAP_00001">
                            Abbreviation
                          </th>
                        )}
                        <th>Description</th>
                        {showShared && <th>Shared</th>}
                        {showShared && (
                          <th title="Alert when this many or fewer are In Stock (Notifications tab: Peripheral stock is running low)">
                            Restock threshold
                          </th>
                        )}
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {loading && (
                        <tr><td className="table-empty" colSpan={colCount}>Loading&hellip;</td></tr>
                      )}
                      {!loading && listRows.length === 0 && (
                        <tr><td className="table-empty" colSpan={colCount}>No values yet.</td></tr>
                      )}
                      {!loading && listRows.length > 0 && shown.length === 0 && (
                        <tr>
                          <td className="table-empty" colSpan={colCount}>
                            Nothing matches {filter.query.trim()
                              ? <>&ldquo;{filter.query.trim()}&rdquo;</> : 'these filters'}.{' '}
                            <button type="button" className="users-empty-clear" onClick={() => setFilter(EMPTY_FILTER)}>
                              Clear the filters
                            </button>
                          </td>
                        </tr>
                      )}
                      {!loading && shown.map((row) => (
                        <tr key={row.id} className={row.isActive ? undefined : 'row-retired'}>
                          <td>
                            {row.name}
                            {isTypes && (!row.usedFor || row.usedFor === 'both') && (
                              <span className="master-both-tag" title={`Offered for ${view.other} too`}>
                                also {view.other}
                              </span>
                            )}
                          </td>
                          {isTypes && (
                            <td>
                              {row.code
                                ? <span className="serial-mono" title={`New IDs: ${row.code}_00001, ${row.code}_00002 …`}>{row.code}</span>
                                : <span className="cell-empty">&mdash;</span>}
                            </td>
                          )}
                          <td className="master-desc">{row.description || ''}</td>
                          {showShared && (
                            <td>
                              <label className="master-shared" title={row.isShared
                                ? `A ${row.name} can be linked to several assets at once.`
                                : `A ${row.name} belongs to one asset at a time — linking it `
                                + 'to another moves it.'}>
                                <input
                                  type="checkbox"
                                  checked={Boolean(row.isShared)}
                                  disabled={busyId === row.id}
                                  onChange={() => toggleShared(row)}
                                />
                                <span>{row.isShared ? 'Several assets' : 'One at a time'}</span>
                              </label>
                            </td>
                          )}
                          {showShared && (
                            <td>
                              <ThresholdCell row={row} busy={busyId === row.id} onSave={saveThreshold} />
                            </td>
                          )}
                          <td className="actions-cell">
                            {isTypes && isSuperadmin && (
                              <button
                                type="button"
                                className="icon-btn"
                                disabled={busyId === row.id}
                                title="Change the abbreviation (superadmin)"
                                aria-label={`Change the abbreviation of ${row.name}`}
                                onClick={() => setRecoding(row)}
                              >
                                <Pencil size={13} />
                              </button>
                            )}
                            {!isTypes && (
                              <button
                                type="button"
                                className="icon-btn"
                                title="Edit"
                                aria-label="Edit"
                                onClick={() => openEdit(row)}
                              >
                                <Pencil size={13} />
                              </button>
                            )}
                            <button
                              type="button"
                              className="icon-btn"
                              disabled={busyId === row.id}
                              title={row.isActive ? 'Retire — hide from the asset form' : 'Reactivate'}
                              aria-label={row.isActive ? 'Retire' : 'Reactivate'}
                              onClick={() => toggleActive(row)}
                            >
                              {row.isActive ? <EyeOff size={13} /> : <Eye size={13} />}
                            </button>
                            {isSuperadmin && (
                              <button
                                type="button"
                                className="icon-btn icon-btn-danger"
                                disabled={busyId === row.id || (row.inUse || 0) > 0}
                                title={(row.inUse || 0) > 0
                                  ? `Used by ${row.inUse} asset(s) — retire it instead of deleting`
                                  : 'Delete'}
                                aria-label="Delete"
                                onClick={() => handleDelete(row)}
                              >
                                <Trash2 size={13} />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}

        {deletingAll && (
          <DeleteMasterDataModal
            onClose={() => setDeletingAll(false)}
            onDone={async (message) => {
              setDeletingAll(false);
              setBanner({ text: message, kind: 'success', sticky: true });
              await refreshAll();
            }}
          />
        )}

        {recoding && (
          <AbbreviationModal
            row={recoding}
            onClose={() => setRecoding(null)}
            onSaved={async (message) => {
              setRecoding(null);
              setBanner({ text: message, kind: 'success' });
              await refreshAll();
            }}
          />
        )}

        {modalOpen && spec && (
          <MasterOptionModal
            category={spec.key}
            label={listLabel}
            option={isTypes ? null : modalOption}
            typeView={isTypes ? view : null}
            onClose={() => { setModalOpen(false); setModalOption(null); }}
            onSaved={handleSaved}
          />
        )}

        {bulkOpen && spec && (
          <MasterBulkAdd
            category={spec.key}
            label={listLabel}
            plural={isTypes ? `${view.one} Types` : spec.plural}
            extra={isTypes ? { usedFor: view.key } : null}
            existingNames={existingNames}
            onClose={() => setBulkOpen(false)}
            onDone={handleBulkDone}
          />
        )}

        {uploadOpen && (
          <MasterWorkbookUpload
            categories={categories}
            onClose={() => setUploadOpen(false)}
            onDone={handleAllDone}
          />
        )}

      </div>
    </div>
  );
};

export default MasterDataPage;
