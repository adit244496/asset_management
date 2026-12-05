import { useEffect, useState } from 'react';
import api from '../api';
import { LIVE_EVENT, TOPIC } from './live';

// Hidden keys -- software Serial Numbers (licence keys) and assets' Windows
// activation keys -- come from the server masked as
// XXXX. Profiles a superadmin allows under Admin controls get an eye button
// that fetches one key at a time; each reveal is in the Activity Log.

export const SERIAL_MASK = 'XXXX';
export const isSerialMask = (value) => String(value ?? '').trim().toUpperCase() === SERIAL_MASK;

// One shared answer to "may I reveal?" for the whole page, refreshed when
// a superadmin changes the setting or this account changes (live updates).
let cached = null;
let pending = null;
const listeners = new Set();

function load() {
  if (!pending) {
    pending = api.get('/softwares/serial-access')
      .then((res) => Boolean(res.data?.canReveal))
      .catch(() => false)
      .then((value) => {
        cached = value;
        pending = null;
        listeners.forEach((fn) => fn(value));
        return value;
      });
  }
  return pending;
}

if (typeof window !== 'undefined') {
  window.addEventListener(LIVE_EVENT, (e) => {
    const changed = e.detail?.topics || [];
    if (cached !== null && (changed.includes(TOPIC.settings) || changed.includes(TOPIC.users))) load();
  });
  window.addEventListener('iam:unauthorized', () => { cached = null; });
}

export function useSerialAccess() {
  const [canReveal, setCanReveal] = useState(cached ?? false);
  useEffect(() => {
    listeners.add(setCanReveal);
    if (cached === null) load();  // otherwise the first render already used it
    return () => { listeners.delete(setCanReveal); };
  }, []);
  return canReveal;
}

// The hidden keys, and the register each belongs to: a software's Serial
// Number (licence key) and an asset's Windows activation key.
export const SECRET_REGISTER = { srl: 'software', windowsKey: 'asset' };
const SECRET_PATH = { srl: 'softwares', windowsKey: 'assets' };

// One record's real hidden key (the same eye button rule; each reveal is in
// the Activity Log): a software's Serial Number, or an asset's Windows key.
export async function revealSerial(id, field = 'srl') {
  const res = await api.post(`/${SECRET_PATH[field] || 'softwares'}/${encodeURIComponent(id)}/serial`,
    field === 'srl' ? undefined : { field });
  return res.data?.value ?? res.data?.srl ?? '';
}

// Cloning copies a hidden key too (a software's licence key, an asset's
// Windows activation key) -- but the list only holds the mask, so it is
// fetched as the eye button does (one reveal, in the Activity Log) when this
// profile may see keys; otherwise it stays blank. Returns the value to use,
// or null when the record has no such hidden key.
export async function cloneSerial(record, registerKey = record?.register, field = 'srl') {
  if (SECRET_REGISTER[field] !== registerKey || !record?.id) return null;
  if (!record[`${field}Masked`] && !isSerialMask(record[field])) return null;
  const may = cached ?? await load();
  if (!may) return '';
  try {
    return await revealSerial(record.id, field);
  } catch {
    return '';
  }
}

// The hidden keys of a record for its clone: { srl? } for a software,
// { windowsKey? } for an asset.
export async function cloneSecrets(record, registerKey = record?.register) {
  const out = {};
  for (const field of ['srl', 'windowsKey']) {
    const value = await cloneSerial(record, registerKey, field);  // eslint-disable-line no-await-in-loop
    if (value !== null) out[field] = value;
  }
  return out;
}
