import { fold, matchesAll, searchTerms } from './textSearch';

export const EMPTY_FILTER = Object.freeze({ query: '', fieldKey: '', picks: {}, ranges: {} });

const pickOf = (field, row) => (field.pick ? field.pick(row) : field.get(row));

// Capitals and runs of spaces ignored, for a "starts with" comparison.
const squash = (value) => (value ?? '').toString().toLowerCase().replace(/\s+/g, ' ').trim();

// Options: { prefix: true } matches what was typed against the START of each
// searchable field, letter by letter ("p" finds "Printer", "HP" does not;
// "dell lat" finds "Dell Latitude"), like the Report's search bar. Without
// it, the search matches whole words (lib/textSearch).
export function applyFieldFilter(rows, state, fields, allFieldsHaystack, { prefix = false } = {}) {
  const { query = '', fieldKey = '', picks = {}, ranges = {} } = state || {};
  const field = fields.find((f) => f.key === fieldKey);
  const terms = searchTerms(query);
  const typed = squash(query);
  const searchable = field?.search ? [field] : fields.filter((f) => f.search);
  const picked = fields.filter((f) => f.options && (picks[f.key] || []).length);
  const ranged = fields.filter((f) => f.date && (ranges[f.key]?.from || ranges[f.key]?.to));
  const hasQuery = prefix ? Boolean(typed) : terms.length > 0;
  if (!hasQuery && !picked.length && !ranged.length) return rows || [];

  return (rows || []).filter((row) => {
    if (hasQuery && prefix) {
      if (!searchable.some((f) => squash(f.get(row)).startsWith(typed))) return false;
    } else if (hasQuery) {
      const hay = field?.search ? fold(field.get(row)) : allFieldsHaystack(row);
      if (!matchesAll(hay, terms)) return false;
    }
    for (const f of picked) {
      if (!picks[f.key].includes(pickOf(f, row))) return false;
    }
    for (const f of ranged) {
      const { from, to } = ranges[f.key];
      const value = String(f.get(row) || '').slice(0, 10);
      if (!value) return false;
      if (from && value < from) return false;
      if (to && value > to) return false;
    }
    return true;
  });
}

export function isFiltering(state) {
  const { query = '', picks = {}, ranges = {} } = state || {};
  return Boolean(query.trim())
    || Object.values(picks).some((list) => (list || []).length)
    || Object.values(ranges).some((r) => r && (r.from || r.to));
}

export function optionsFrom(rows, get) {
  const seen = new Set();
  (rows || []).forEach((row) => {
    const v = String(get(row) ?? '').trim();
    if (v) seen.add(v);
  });
  return [...seen].sort((a, b) => a.localeCompare(b)).map((v) => ({ value: v, label: v }));
}
