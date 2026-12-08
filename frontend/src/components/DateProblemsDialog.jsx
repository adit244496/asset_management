import { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { DATE_FORMAT_HINT } from '../lib/dates';
import './UnknownMastersDialog.css';

const MAX_SHOWN = 50;

/* A register upload whose date cells are not written as dd-mm-yyyy: the
   cells, one per line (e.g. "F7 Date of Purchase — "2026/04/15" is not in
   the date format dd-mm-yyyy"). Nothing is imported until they are fixed. */
const DateProblemsDialog = ({ problems = [], onClose }) => {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal unknown-modal link-problems-modal" role="alertdialog" aria-labelledby="date-problems-title"
        onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="date-problems-title"><AlertTriangle size={16} /> Dates not in dd-mm-yyyy</h2>
          <button type="button" className="modal-close" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          <p className="unknown-lead">
            <strong>{problems.length.toLocaleString('en-IN')}</strong> date cell(s) in this file are not
            written as <strong>{DATE_FORMAT_HINT}</strong>. Nothing was imported &mdash; correct these
            cells and upload the file again:
          </p>
          <ul className="unknown-values link-problems-list">
            {problems.slice(0, MAX_SHOWN).map((p, i) => (
              <li key={`${p.cell}-${i}`}>
                <strong className="link-problems-cell">{p.cell}</strong>
                {' '}{p.label} &mdash; {p.reason}
              </li>
            ))}
          </ul>
          {problems.length > MAX_SHOWN && (
            <div className="unknown-more">and {problems.length - MAX_SHOWN} more</div>
          )}
          <p className="unknown-note">
            Type each date as day-month-year with hyphens, two digits for the day and month
            (e.g. 05-04-2026 for 5 April 2026). A cell Excel already shows as a date is fine.
          </p>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-primary" onClick={onClose} autoFocus>
            OK, I&rsquo;ll fix the file
          </button>
        </div>
      </div>
    </div>
  );
};

export default DateProblemsDialog;
