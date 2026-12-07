import { fiscalLabel, fiscalStartYear } from './fiscal';
import { ASSET } from './registers';
import { haystackOf, wordMatch } from './textSearch';

export const NEW = 'new';
export const REPLACED = 'replaced';

export const LIFECYCLE_TABS = [
  { key: NEW, label: 'New' },
  { key: REPLACED, label: 'Replaced' },
];

export const lifecycleOf = (row) => (row?.lifecycle === REPLACED ? REPLACED : NEW);

export const inFleet = (rows) => (rows || []).filter((r) => r && !r.isDeleted);

export function splitByLifecycle(rows) {
  const out = { [NEW]: [], [REPLACED]: [] };
  inFleet(rows).forEach((r) => out[lifecycleOf(r)].push(r));
  return out;
}

export function lifecycleColumns(register) {
  return [
    { key: 'model', label: 'Model Name' },
    register === ASSET
      ? { key: 'user', label: 'Assigned User' }
      : { key: 'linkedAssetText', label: 'Assigned Assets' },
    { key: 'location', label: 'Location' },
    { key: 'status', label: 'Status' },
  ];
}

export function searchRows(rows, query, columns) {
  const q = (query || '').trim().toLowerCase();
  if (!q) return rows;
  const keys = [...columns.map((c) => c.key), 'assetId', 'srl', 'assetTag'];
  return rows.filter((r) => wordMatch(haystackOf(...keys.map((k) => r[k])), q));
}

// New and replaced records per year of purchase (DOP). `fiscal`: by financial
// year (April to March), labelled "FY 2023-24", instead of calendar year.
export function trendByYear(rows, { fiscal = false } = {}) {
  const counts = {};
  let undated = 0;
  inFleet(rows).forEach((r) => {
    const year = fiscal
      ? fiscalStartYear(r.dop)
      : Number(/^(\d{4})-\d{2}-\d{2}$/.exec(String(r.dop || '').trim())?.[1]) || null;
    if (year === null) { undated += 1; return; }
    counts[year] = counts[year] || { [NEW]: 0, [REPLACED]: 0 };
    counts[year][lifecycleOf(r)] += 1;
  });
  const present = Object.keys(counts).map(Number).sort((a, b) => a - b);
  const starts = [];
  if (present.length) {
    for (let y = present[0]; y <= present[present.length - 1]; y += 1) starts.push(y);
  }
  return {
    years: starts.map((y) => (fiscal ? fiscalLabel(y) : String(y))),
    [NEW]: starts.map((y) => counts[y]?.[NEW] || 0),
    [REPLACED]: starts.map((y) => counts[y]?.[REPLACED] || 0),
    undated,
  };
}
