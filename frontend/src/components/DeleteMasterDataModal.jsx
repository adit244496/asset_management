import { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import api, { errorMessage } from '../api';
import './UserModal.css';

// Saves a base64 file the server sent as a download on this computer.
function saveBase64(base64, filename) {
  const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/* Superadmin only. Step 1 downloads the backup (every list, every user and a
   sealed Accounts sheet) to this computer; step 2 deletes every list value
   and every user but you. Upload workbook with that file puts it all back. */
const DeleteMasterDataModal = ({ onClose, onDone }) => {
  const [password, setPassword] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const run = async () => {
    if (!password || !understood) return;
    setError('');
    setBusy('Downloading the backup…');
    let backup;
    try {
      backup = (await api.post('/masters/backup', { password })).data;
      saveBase64(backup.file, backup.filename);
    } catch (err) {
      setBusy('');
      setError(errorMessage(err, 'Could not make the backup. Nothing was deleted.'));
      return;
    }
    setBusy('Deleting…');
    try {
      const res = await api.post('/masters/delete-all', { password, backupToken: backup.token });
      onDone(`Deleted all master data: ${res.data.values.toLocaleString('en-IN')} list value(s) and `
        + `${res.data.users.toLocaleString('en-IN')} user(s). The backup ${backup.filename} was downloaded `
        + '— Upload workbook with it puts everything back (accounts with their passwords too).', backup.filename);
    } catch (err) {
      setBusy('');
      setError(errorMessage(err, 'Could not delete the master data.')
        + ` The backup ${backup.filename} was downloaded; nothing was deleted.`);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal modal-narrow delete-master-modal">
        <div className="modal-head">
          <h2><AlertTriangle size={16} /> Delete all master data</h2>
          <button type="button" className="modal-close" onClick={onClose} disabled={Boolean(busy)} title="Close">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          {error && <div className="banner banner-error">{error}</div>}
          <div className="banner banner-warning">
            This deletes <strong>every value in every Master Data list</strong> (Types with their
            abbreviations and restock thresholds, Statuses, Departments, Companies, Locations,
            Floors, Makes) and <strong>every user except you</strong>. Records in the registers are
            not touched.
          </div>
          <p className="field-hint">
            First a backup is downloaded to this computer: every list, every user, and the accounts
            sealed with their profiles and passwords. Choose <strong>Upload workbook</strong> with
            that file to put everything back as it was. Keep the file private.
          </p>
          <div className="field">
            <label htmlFor="deleteMasterPassword">Your password *</label>
            <input
              id="deleteMasterPassword"
              className="field-input"
              type="password"
              autoComplete="current-password"
              value={password}
              disabled={Boolean(busy)}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <label className="user-must-change" htmlFor="deleteMasterUnderstood">
            <input
              id="deleteMasterUnderstood"
              type="checkbox"
              checked={understood}
              disabled={Boolean(busy)}
              onChange={(e) => setUnderstood(e.target.checked)}
            />
            <span>I understand: everything above is deleted until I upload the backup.</span>
          </label>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={Boolean(busy)}>Cancel</button>
          <button type="button" className="btn-danger" onClick={run} disabled={!password || !understood || Boolean(busy)}>
            {busy || 'Download backup and delete'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default DeleteMasterDataModal;
