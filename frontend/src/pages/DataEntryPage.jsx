import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Copy } from 'lucide-react';
import api, { errorMessage } from '../api';
import AssetForm from '../components/AssetForm';
import Banner from '../components/Banner';
import BulkUpload from '../components/BulkUpload';
import PoReminderDialog from '../components/PoReminderDialog';
import RegisterToggle from '../components/RegisterToggle';
import { useAssets } from '../context/AssetsContext';
import { useAuth } from '../context/AuthContext';
import { formatIfDate } from '../lib/dates';
import { ASSET, SOFTWARE, registerOf } from '../lib/registers';
import { isSerialMask } from '../lib/serialAccess';
import { cloneAsset, emptyAsset, validateAsset } from '../lib/schema';
import { notifyVerificationChanged } from '../lib/verification';
import './DataEntryPage.css';

// The note on a cloned form: every field is copied and editable.
const cloneHint = (registerKey) => 'Every field is filled in from it and can be changed — change '
  + 'what is different for this one'
  + (registerKey === SOFTWARE ? '.'
    : ' (its Srl No. and SAP ID must be its own)'
      + (registerKey === ASSET ? ', and link its own peripherals.' : '.'));

// A new software with the Software Name and Serial Number of expired ones:
// renew one of them (it is overwritten once this entry is verified), or add
// this as a new software. `choice`: an expired software's id, 'new', or ''.
const RenewExpiredChoice = ({ matches, choice, onChoose, error }) => (
  <div className={`renew-choice${error ? ' renew-choice-error' : ''}`} id="renewChoice">
    <div className="renew-choice-head">
      This matches {matches.length === 1 ? 'an expired software' : `${matches.length} expired softwares`}
      {' '}with the same Software Name and Serial Number. Renew it?
    </div>
    <div className="renew-choice-list" role="radiogroup" aria-label="Renew an expired software">
      {matches.map((m) => (
        <label key={m.id} className="renew-choice-option">
          <input type="radio" name="renewChoice" value={m.id} checked={choice === m.id}
            onChange={() => onChoose(m.id)} />
          <span>
            <strong>Renew {m.assetId}</strong>
            {' '}— expired {m.warrantyEnd ? formatIfDate(m.warrantyEnd) : '—'}
            {[m.version && `version ${m.version}`, m.vendor, m.quantity && `${m.quantity} seat(s)`]
              .filter(Boolean).map((t) => ` · ${t}`).join('')}
          </span>
        </label>
      ))}
      <label className="renew-choice-option">
        <input type="radio" name="renewChoice" value="new" checked={choice === 'new'}
          onChange={() => onChoose('new')} />
        <span><strong>No — add it as a new software</strong></span>
      </label>
    </div>
    <p className="field-hint">
      Renewing: once this entry is verified, the expired software is overwritten with the
      fields filled in here (blank ones keep their old value) and keeps its Software ID.
    </p>
    {error && <p className="field-error-inline">{error}</p>}
  </div>
);

const DataEntryPage = () => {
  const {
    assets, createAsset, register, meta, setRegister,
  } = useAssets();
  const { isAdmin, isSuperadmin } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const cloneValues = location.state?.cloneValues;
  const cloneFrom = location.state?.cloneFrom;
  // Verification can clone a peripheral or software while another register
  // is selected; switch to it without wiping the pre-filled form.
  const cloneRegister = cloneValues && location.state?.cloneRegister;
  const switchingTo = useRef(cloneRegister && cloneRegister !== register ? cloneRegister : null);
  const formRegister = switchingTo.current || register;
  const isAssets = formRegister === ASSET;

  const [values, setValues] = useState(() => (cloneValues
    ? { ...emptyAsset(formRegister), ...cloneValues } : emptyAsset(formRegister)));
  const [errors, setErrors] = useState({});
  const [linked, setLinked] = useState([]);
  const linkRef = useRef(null);
  const [banner, setBanner] = useState(cloneValues
    ? {
      text: `Cloned${cloneFrom ? ` from ${cloneFrom}` : ''}. ${cloneHint(formRegister)}`,
      kind: 'info',
      sticky: true,
    }
    : null);
  const [saving, setSaving] = useState(false);
  // Set while the "no PO number" reminder is open: { clone } says which
  // button was pressed.
  const [poReminder, setPoReminder] = useState(null);
  const poLabel = registerOf(formRegister).labels.poNo || 'PO No.';
  const one = registerOf(formRegister).label.replace(/s$/, '');

  // Software: expired ones with this Software Name and Serial Number, which
  // this entry may renew -- asked by the server (the serials are hidden here).
  const isSoftware = formRegister === SOFTWARE;
  const [renewFound, setRenewFound] = useState({ key: '', items: [] });
  const [renewChoice, setRenewChoice] = useState('');
  const [renewError, setRenewError] = useState('');
  const renewName = isSoftware ? String(values.assetTag ?? '').trim() : '';
  const renewSrl = isSoftware && !isSerialMask(values.srl) ? String(values.srl ?? '').trim() : '';
  const renewKey = renewName && renewSrl ? `${renewName}\u0000${renewSrl}` : '';
  // Shown only while the name and serial they were found for are still typed.
  const renewMatches = renewKey && renewFound.key === renewKey ? renewFound.items : [];
  useEffect(() => {
    if (!renewKey) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      api.post('/softwares/expired-matches', { name: renewName, srl: renewSrl })
        .then((res) => {
          if (!live) return;
          const items = res.data?.items || [];
          setRenewFound({ key: renewKey, items });
          setRenewChoice((c) => (c === 'new' || items.some((m) => m.id === c) ? c : ''));
        })
        .catch(() => { if (live) setRenewFound({ key: renewKey, items: [] }); });
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [renewKey, renewName, renewSrl]);
  const chooseRenew = (c) => { setRenewChoice(c); setRenewError(''); };

  useEffect(() => {
    if (cloneValues) {
      navigate(location.pathname, { replace: true, state: null });
    }
    if (switchingTo.current) setRegister(switchingTo.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const firstRegister = useRef(register);
  useEffect(() => {
    if (firstRegister.current === register) return;
    firstRegister.current = register;
    if (switchingTo.current === register) {
      switchingTo.current = null;
      return;
    }
    resetForm();
    setBanner(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [register]);

  const handleChange = (key, value) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  const resetForm = () => {
    setValues(emptyAsset(formRegister));
    setErrors({});
    setLinked([]);
    setRenewChoice('');
    setRenewError('');
  };

  // `clone`: Submit & Clone -- save, then refill the form from the saved
  // record, ready for the next device of the same batch.
  const submit = async ({ clone = false } = {}) => {
    if (saving) return;
    const found = validateAsset(values, { register: assets, registerKey: formRegister });
    if (Object.keys(found).length) {
      setErrors(found);
      setBanner({ text: 'Please fix the highlighted fields before submitting.', kind: 'error' });
      return;
    }
    // Matches an expired software: say whether it renews one, or is new.
    if (isSoftware && renewMatches.length && !renewChoice) {
      setRenewError('Choose whether this renews the expired software, or is a new one.');
      setBanner({ text: 'This matches an expired software — choose below whether to renew it.', kind: 'error' });
      setTimeout(() => document.getElementById('renewChoice')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 0);
      return;
    }
    if (!String(values.poNo ?? '').trim()) {
      setPoReminder({ clone });
      return;
    }
    await save({ clone });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    submit();
  };

  const backToPo = () => {
    setPoReminder(null);
    setTimeout(() => {
      const box = document.getElementById('entry_poNo');
      box?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      box?.focus();
    }, 0);
  };

  const save = async ({ clone = false } = {}) => {
    setPoReminder(null);
    let toLink = linked;
    if (isAssets && linkRef.current) {
      const flushed = await linkRef.current.flush();
      if (!flushed.ok) {
        setBanner({
          text: 'That peripheral could not be linked — see the message under Link Peripherals. '
            + 'Clear the box to save without it.',
          kind: 'error',
        });
        return;
      }
      toLink = flushed.items;
    }

    setSaving(true);
    const renews = isSoftware && renewMatches.some((m) => m.id === renewChoice) ? renewChoice : null;
    try {
      const created = await createAsset(
        isAssets ? { ...values, linkedPeripheralIds: toLink.map((p) => p.id) }
          : (renews ? { ...values, renews } : values),
      );
      setBanner({
        text: `${one} "${created.assetTag || created.model}" `
          + `saved as ${created.assetId}.`
          + (created.renewsAssetId
            ? ` It renews expired ${created.renewsAssetId}: once it is verified, ${created.renewsAssetId} `
              + `is overwritten with these details (keeping its Software ID) and ${created.assetId} goes.`
            : '')
          + (created.verification === 'pending'
            ? (isSuperadmin
              ? ' It is waiting in Verification, and joins the register once it is verified '
                + '— as superadmin you can verify it yourself there.'
              : ' It is waiting in Verification, and joins the register once another verifier '
                + 'has checked it. If it is sent back, correct it there and it is resubmitted.')
            : '')
          + (created.linkedPeripheralsText
            ? ` Linked ${created.linkedPeripherals.length} peripheral(s): `
              + `${created.linkedPeripheralsText}.`
            : '')
          + (created.linkWarning ? ` ${created.linkWarning}` : '')
          + (clone ? ` The form is filled in from ${created.assetId} for the next one. ${cloneHint(formRegister)}` : ''),
        kind: created.linkWarning ? 'info' : 'success',
        sticky: clone || undefined,
      });
      if (clone) {
        const next = cloneAsset(created, formRegister);
        // A software's keys come back masked: keep the ones just typed.
        if (created.srlMasked || isSerialMask(next.srl)) next.srl = values.srl ?? '';
        if (created.windowsKeyMasked || isSerialMask(next.windowsKey)) next.windowsKey = values.windowsKey ?? '';
        setValues({ ...emptyAsset(formRegister), ...next });
        setErrors({});
        setLinked([]);
        setTimeout(() => {
          const first = document.getElementById('entry_srl');
          first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
          first?.focus({ preventScroll: true });
        }, 0);
      } else {
        resetForm();
      }
      notifyVerificationChanged();
    } catch (err) {
      setBanner({ text: errorMessage(err, `Could not save this ${meta.one}.`), kind: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page-scroll entry-page">
      <div className="page-header entry-header">
        <div>
          <h1>Data Entry</h1>
        </div>
        <RegisterToggle />
      </div>

      <div className={`entry-columns${isAdmin ? '' : ' entry-columns-single'}`}>
        <div className="panel entry-panel">
          <h2>Manual Entry</h2>
          <div className="panel-sub">Fields marked * are required.</div>

          <Banner banner={banner} onDismiss={() => setBanner(null)} />

          <form onSubmit={handleSubmit} noValidate>
            <AssetForm
              values={values}
              errors={errors}
              onChange={handleChange}
              idPrefix="entry"
              register={formRegister}
              entering
              linked={linked}
              onLinkChange={isAssets ? setLinked : null}
              linkDisabled={saving}
              linkRef={linkRef}
            />
            {isSoftware && renewMatches.length > 0 && (
              <RenewExpiredChoice matches={renewMatches} choice={renewChoice}
                onChoose={chooseRenew} error={renewError} />
            )}
            <div className="form-actions">
              <button type="submit" className="btn-primary" disabled={saving}>
                {saving ? 'Saving…' : `Save ${one}`}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={saving}
                onClick={() => submit({ clone: true })}
                title={`Save this ${registerOf(formRegister).one}, then fill the form in from it for the `
                  + 'next one of the same batch'}
              >
                <Copy size={14} /> Submit &amp; Clone
              </button>
              <button type="button" className="btn-secondary" onClick={resetForm} disabled={saving}>
                Clear Form
              </button>
            </div>
          </form>
        </div>

        {isAdmin && <BulkUpload />}
      </div>

      {poReminder && (
        <PoReminderDialog
          label={poLabel}
          onContinue={() => save({ clone: poReminder.clone })}
          onCancel={backToPo}
        />
      )}
    </div>
  );
};

export default DataEntryPage;
