import { useEffect, useState } from 'react';
import api from '../api';
import { LIVE_EVENT, TOPIC } from './live';
import { setPriceShown } from './schema';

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
let generation = 0;  // +1 at each sign-in / sign-out (resetSecretAccess)
const listeners = new Set();

function load() {
  if (!pending) {
    const asked = generation;
    pending = api.get('/softwares/serial-access')
      .then((res) => Boolean(res.data?.canReveal))
      .catch(() => false)
      .then((value) => {
        if (asked !== generation) return value;  // asked for the account signed in before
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

// Asset prices: seen only by the user accounts a superadmin gives access to
// (and superadmins) -- the eye button and their Report download. One shared
// answer, refreshed like the one above.
let priceCached = null;
let pricePending = null;
const priceListeners = new Set();

function loadPrice() {
  if (!pricePending) {
    const asked = generation;
    pricePending = api.get('/assets/price-access')
      .then((res) => Boolean(res.data?.canSee))
      .catch(() => false)
      .then((value) => {
        if (asked !== generation) return value;  // asked for the account signed in before
        priceCached = value;
        pricePending = null;
        // The Price column exists only for them (lib/schema.js).
        setPriceShown(value);
        priceListeners.forEach((fn) => fn(value));
        return value;
      });
  }
  return pricePending;
}

if (typeof window !== 'undefined') {
  window.addEventListener(LIVE_EVENT, (e) => {
    const changed = e.detail?.topics || [];
    if (priceCached !== null && (changed.includes(TOPIC.settings) || changed.includes(TOPIC.users))) loadPrice();
  });
  window.addEventListener('iam:unauthorized', () => { priceCached = null; setPriceShown(false); });
}

// Someone signed in or out: forget what the last account was allowed, and
// ask again for this one (`reload`) -- the eye buttons and the Price column.
export function resetSecretAccess({ reload = false } = {}) {
  generation += 1;
  cached = null;
  priceCached = null;
  pending = null;
  pricePending = null;
  setPriceShown(false);
  listeners.forEach((fn) => fn(false));
  priceListeners.forEach((fn) => fn(false));
  if (reload) {
    if (listeners.size) load();
    loadPrice();
  }
}

export function usePriceAccess() {
  const [canSee, setCanSee] = useState(priceCached ?? false);
  useEffect(() => {
    priceListeners.add(setCanSee);
    if (priceCached === null) loadPrice();
    return () => { priceListeners.delete(setCanSee); };
  }, []);
  return canSee;
}

// Whether this user may reveal a hidden field: an asset's price by the user
// list, the keys by profile.
export function useSecretAccess(field) {
  const keys = useSerialAccess();
  const price = usePriceAccess();
  return field === 'price' ? price : keys;
}

// The hidden values, and the register each belongs to: a software's Serial
// Number (licence key); an asset's Windows activation key and price.
export const SECRET_REGISTER = { srl: 'software', windowsKey: 'asset', price: 'asset' };
const SECRET_PATH = { srl: 'softwares', windowsKey: 'assets', price: 'assets' };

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
  const may = field === 'price' ? (priceCached ?? await loadPrice()) : (cached ?? await load());
  if (!may) return '';
  try {
    return await revealSerial(record.id, field);
  } catch {
    return '';
  }
}

// The hidden values of a record for its clone: { srl? } for a software,
// { windowsKey?, price? } for an asset.
export async function cloneSecrets(record, registerKey = record?.register) {
  const out = {};
  for (const field of ['srl', 'windowsKey', 'price']) {
    const value = await cloneSerial(record, registerKey, field);  // eslint-disable-line no-await-in-loop
    if (value !== null) out[field] = value;
  }
  return out;
}
