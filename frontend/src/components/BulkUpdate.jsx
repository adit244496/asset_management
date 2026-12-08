import { useRef, useState } from 'react';
import { CheckCircle2, UploadCloud } from 'lucide-react';
import api, { errorMessage } from '../api';
import { useAssets } from '../context/AssetsContext';
import { describeDateProblems, parseFile } from '../lib/parser';
import { byKeyFor } from '../lib/schema';
import DateProblemsDialog from './DateProblemsDialog';
import { pathOf } from '../lib/registers';
import { notifyVerificationChanged } from '../lib/verification';

const SHOWN = 200;

/* Bulk Upload, "Update existing records" (superadmin only): a copy of the
   register -- the Report download or the backup -- with cells filled in or
   corrected. Rows are matched to the saved records by ID; only filled-in
   cells that differ are changed (a blank cell never clears anything). A
   preview lists every change by cell before anything is saved. Backend:
   POST /api/<register>/bulk-update/preview | apply (crud.plan_bulk_update). */
const BulkUpdate = () => {
  const { register, meta, refresh } = useAssets();
  const fileInputRef = useRef(null);
  const [dragOver, setDragOver] = useState(false);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState(null);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dateProblems, setDateProblems] = useState(null);
  const idLabel = meta.labels?.assetId || (register === 'peripheral' ? 'Peripheral ID' : 'Asset ID');
  const base = `/${pathOf(register)}/bulk-update`;

  const rowsOf = (p) => p.rows.map((data, i) => ({ row: i, data }));
  const rowNo = (i) => parsed?.rowNumbers?.[i] ?? i + 2;
  const cell = (field, i) => `${parsed?.columnLetters?.[field] || ''}${rowNo(i)}`;
  const reasonOf = (p) => (Number.isInteger(p.otherRow) ? `${p.reason} (row ${rowNo(p.otherRow)})` : p.reason);

  const reset = () => {
    setParsed(null);
    setPreview(null);
    setFileName('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFile = async (file) => {
    if (!file) return;
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      setStatus({ text: 'Unsupported file type. Please upload .xlsx, .xls, or .csv.', kind: 'error' });
      return;
    }
    setResult(null);
    setPreview(null);
    setFileName(file.name);
    setBusy(true);
    setStatus({ text: `Reading ${file.name} and comparing it with the register…`, kind: 'info' });
    try {
      const p = await parseFile(file);
      if (!p.rows.length) throw new Error('no usable rows were found');
      if (!p.columnLetters?.assetId) {
        throw new Error(`it has no ${idLabel} column -- each row is matched to its record by it`);
      }
      // Dates must be dd-mm-yyyy (or a real Excel date): nothing is sent
      // until every such cell is fixed.
      const badDates = describeDateProblems(p, (key) => byKeyFor(key, register)?.label || key);
      if (badDates.length) {
        setDateProblems(badDates);
        setStatus({ text: `${badDates.length} date cell(s) in ${file.name} are not in dd-mm-yyyy — `
          + 'correct them and upload the file again.', kind: 'error' });
        reset();
        return;
      }
      setParsed(p);
      const res = await api.post(`${base}/preview`, { rows: rowsOf(p) });
      setPreview(res.data);
      setStatus(null);
    } catch (err) {
      setStatus({ text: `Could not use this file: ${errorMessage(err, err.message)}`, kind: 'error' });
      reset();
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!parsed || !preview?.changes) return;
    setBusy(true);
    try {
      const res = await api.post(`${base}/submit`, { rows: rowsOf(parsed), fileName });
      setResult(res.data);
      setStatus({
        text: `Sent the updates of ${res.data.submitted.toLocaleString('en-IN')} ${res.data.submitted === 1 ? meta.one : meta.many}`
          + ` (${res.data.changed.toLocaleString('en-IN')} field(s)) to Verification. They are saved to the register`
          + ' once a verifier approves them (Verification → Updates from uploads).',
        kind: 'success',
      });
      notifyVerificationChanged();
      setPreview(null);
      refresh?.();
    } catch (err) {
      setStatus({ text: errorMessage(err, 'Could not send the changes to Verification.'), kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const shown = preview || result;
  const updates = preview?.updates || [];
  const records = updates.length;

  return (
    <>
      <p className="bulk-update-intro">
        Download the register from the Report (or use the backup), fill in or correct cells, and
        upload it here. Each row is matched to its record by <strong>{idLabel}</strong>. Only
        filled-in cells that differ from what is saved are changed &mdash; <strong>a blank cell never
        clears anything</strong>. You see every change first; then it waits in <strong>Verification</strong> and is saved to the register only once a verifier approves it.
        {register !== 'software' && (
          <> Status, Assigned User, Email ID and Assigned Date are not changed here &mdash; use Edit.</>
        )}
      </p>

      <div
        className={`drop-zone${dragOver ? ' dragover' : ''}${busy ? ' is-busy' : ''}`}
        onClick={() => !busy && fileInputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!busy) handleFile(e.dataTransfer.files?.[0]);
        }}
      >
        <UploadCloud size={26} className="drop-icon" />
        <div><strong>Click to browse</strong> or drag the updated register here</div>
        <div className="drop-hint">.xlsx, .xls, .csv &mdash; first sheet is used</div>
      </div>
      <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" hidden
        onChange={(e) => handleFile(e.target.files?.[0])} />

      {status && <div className={`banner banner-${status.kind} upload-status`}>{status.text}</div>}

      {preview && (
        <div className="bulk-update-preview">
          <div className="bulk-update-summary">
            {preview.changes
              ? <><strong>{preview.changes.toLocaleString('en-IN')} change(s)</strong> to {records.toLocaleString('en-IN')} {records === 1 ? meta.one : meta.many}</>
              : <strong>Nothing to change</strong>}
            {' '}in <em>{fileName}</em>
            {preview.unchanged > 0 && <> &middot; {preview.unchanged.toLocaleString('en-IN')} row(s) already match</>}
            {preview.problems.length > 0 && <> &middot; <span className="bulk-update-bad">{preview.problems.length.toLocaleString('en-IN')} row(s) can&rsquo;t be applied</span></>}
          </div>

          {updates.length > 0 && (
            <ul className="bulk-update-list">
              {updates.slice(0, SHOWN).map((u) => (
                <li key={u.row}>
                  <div className="bulk-update-record">Row {rowNo(u.row)} &middot; {u.assetId}</div>
                  {u.shown.map((s) => (
                    <div className="bulk-update-change" key={s.field}>
                      <span className="bulk-update-cell">{cell(s.field, u.row)}</span>
                      <span className="bulk-update-field">{s.label}:</span>
                      <span className={s.old ? 'bulk-update-old' : 'bulk-update-blank'}>{s.old || '(blank)'}</span>
                      <span aria-hidden="true">&rarr;</span>
                      <span className="bulk-update-new">{s.new}</span>
                    </div>
                  ))}
                </li>
              ))}
              {updates.length > SHOWN && (
                <li className="import-report-more">&hellip;and {(updates.length - SHOWN).toLocaleString('en-IN')} more record(s).</li>
              )}
            </ul>
          )}

          <div className="bulk-update-actions">
            <button type="button" className="btn-primary" onClick={apply} disabled={busy || !preview.changes}>
              <CheckCircle2 size={14} /> {busy ? 'Sending…' : `Send ${preview.changes.toLocaleString('en-IN')} change(s) to Verification`}
            </button>
            <button type="button" className="btn-secondary" onClick={() => { reset(); setStatus(null); }} disabled={busy}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {shown && shown.problems?.length > 0 && (
        <details className="import-report-group" open>
          <summary>
            <strong>{shown.problems.length.toLocaleString('en-IN')} row(s) {result ? 'not sent' : 'can’t be applied'}</strong>
            {' '}&mdash; fix them in the file and upload it again
          </summary>
          <ul>
            {shown.problems.slice(0, SHOWN).map((p) => (
              <li key={`p${p.row}`}>
                <span className="import-report-row">Row {rowNo(p.row)}{p.assetId ? ` · ${p.assetId}` : ''}</span>
                <span className="import-report-reason">{reasonOf(p)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {shown && shown.notHere?.length > 0 && (
        <details className="import-report-group">
          <summary>
            <strong>{shown.notHere.length.toLocaleString('en-IN')} cell(s) not changed here</strong>
            {' '}&mdash; Status, Assigned User, Email ID and Assigned Date: use Edit
          </summary>
          <ul>
            {shown.notHere.slice(0, SHOWN).map((n) => (
              <li key={`n${n.row}-${n.field}`}>
                <span className="import-report-row">{cell(n.field, n.row)} &middot; {n.assetId}</span>
                <span className="import-report-reason">{n.label}: {n.old || '(blank)'} &rarr; {n.new}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {dateProblems && (
        <DateProblemsDialog problems={dateProblems} onClose={() => setDateProblems(null)} />
      )}
    </>
  );
};

export default BulkUpdate;
