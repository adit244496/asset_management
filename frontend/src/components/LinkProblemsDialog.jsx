import { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import './UnknownMastersDialog.css';

const MAX_SHOWN = 50;

/* Asset bulk upload: Linked Peripherals values that would not be linked,
   cell by cell (e.g. "M14 — MS-778: already linked to LAP_00012"). Go back
   to fix the file, or upload anyway -- those peripherals are skipped, the
   rest of each row is imported and its other peripherals are linked. */
const LinkProblemsDialog = ({ problems = [], linkable = 0, onContinue, onCancel }) => {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="modal-overlay" onMouseDown={onCancel}>
      <div className="modal unknown-modal link-problems-modal" role="alertdialog" aria-labelledby="link-problems-title"
        onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="link-problems-title"><AlertTriangle size={16} /> Linked Peripherals that can&rsquo;t be linked</h2>
          <button type="button" className="modal-close" onClick={onCancel} title="Go back">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <p className="unknown-lead">
            <strong>{problems.length.toLocaleString('en-IN')}</strong> value(s) in the
            {' '}<strong>Linked Peripherals</strong> column can&rsquo;t be linked
            {linkable ? <> ({linkable.toLocaleString('en-IN')} other(s) will be)</> : null}:
          </p>
          <ul className="unknown-values link-problems-list">
            {problems.slice(0, MAX_SHOWN).map((p, i) => (
              <li key={`${p.cell}-${p.value}-${i}`}>
                <strong className="link-problems-cell">{p.cell}</strong>
                {' '}<code>{p.value}</code> &mdash; {p.reason}
              </li>
            ))}
          </ul>
          {problems.length > MAX_SHOWN && (
            <div className="unknown-more">and {problems.length - MAX_SHOWN} more</div>
          )}
          <p className="unknown-note">
            Fix those cells and upload the file again, or upload anyway: the assets are
            imported and only these peripherals are skipped (the import report lists them again).
          </p>
        </div>

        <div className="modal-foot">
          <button type="button" className="btn-secondary" onClick={onContinue}>
            Upload anyway (skip these)
          </button>
          <button type="button" className="btn-primary" onClick={onCancel} autoFocus>
            Go back
          </button>
        </div>
      </div>
    </div>
  );
};

export default LinkProblemsDialog;
