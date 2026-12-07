// The Indian financial year: 1 April to 31 March. 10-03-2024 falls in
// FY 2023-24; 10-04-2024 in FY 2024-25.

// The calendar year an ISO date's financial year starts in (2023 for FY 2023-24).
export function fiscalStartYear(iso) {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(iso || '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  return Number(m[2]) >= 4 ? year : year - 1;
}

export const fiscalLabel = (startYear) => `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;

export function fiscalYearOf(iso) {
  const start = fiscalStartYear(iso);
  return start === null ? null : fiscalLabel(start);
}
