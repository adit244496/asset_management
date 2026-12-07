import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { errorMessage } from '../api';
import { SECRET_REGISTER, isSerialMask, revealSerial, useSecretAccess } from '../lib/serialAccess';
import './SecretSerial.css';

// A Serial Number -- or, with field="windowsKey" / "price", an asset's Windows
// activation key or price -- as shown in lists and on records. A hidden value
// comes from the server masked (XXXX); whoever is allowed under Admin controls
// (the keys: by profile; an asset's price: the users given access) gets an eye
// button to see it, and again to hide it. Anything else is shown as it is.
const WHAT = { srl: 'serial number', windowsKey: 'Windows activation key', price: 'price' };
const RUPEES = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const asShown = (field, value) => (field === 'price' && Number.isFinite(Number(value)) && String(value).trim() !== ''
  ? `₹ ${RUPEES.format(Number(value))}` : value);

const SecretSerial = ({ record, className = 'serial-mono', field = 'srl' }) => {
  const what = WHAT[field] || 'value';
  const canReveal = useSecretAccess(field);
  const [shown, setShown] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // Hide it again if the record changes, or if this profile loses the right.
  const [seenVersion, setSeenVersion] = useState(record?.updatedAt);
  if (record?.updatedAt !== seenVersion) {
    setSeenVersion(record?.updatedAt);
    setShown(null);
  }
  if (!canReveal && shown !== null) setShown(null);
  const value = record?.[field];
  const masked = record?.register === SECRET_REGISTER[field]
    && (record?.[`${field}Masked`] || isSerialMask(value));

  if (!masked) return <span className={className}>{value}</span>;

  const toggle = async (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (shown !== null) { setShown(null); return; }
    setBusy(true);
    setProblem('');
    try {
      setShown(await revealSerial(record.id, field));
    } catch (err) {
      setProblem(errorMessage(err, `Could not show the ${what}.`));
    } finally {
      setBusy(false);
    }
  };
  const stop = (e) => e.stopPropagation();

  return (
    <span className="secret-serial" onClick={stop} onKeyDown={stop} onPointerDown={stop}>
      <span className={`${className}${shown === null ? ' secret-serial-mask' : ''}`}
        title={shown === null ? `${what[0].toUpperCase()}${what.slice(1)} hidden` : undefined}>
        {shown === null ? value : asShown(field, shown)}
      </span>
      {canReveal && (
        <button
          type="button"
          className="secret-serial-eye"
          onClick={toggle}
          disabled={busy}
          title={shown === null ? `Show the ${what} (recorded in the Activity Log)` : 'Hide it again'}
          aria-label={shown === null ? `Show the ${what}` : `Hide the ${what}`}
        >
          {shown === null ? <Eye size={13} /> : <EyeOff size={13} />}
        </button>
      )}
      {problem && <span className="secret-serial-problem" role="alert">{problem}</span>}
    </span>
  );
};

export default SecretSerial;
