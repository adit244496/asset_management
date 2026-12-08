import { formatDate, formatDateTime, todayIST } from './dates';
import { normalizeKey } from './masterFile';
import { readOptions, uses1904 } from './parser';
import { USED_FOR_SHORT } from './typeUse';
import { USER_COLUMNS, mapRows, rowProblems } from './userImport';

const loadXLSX = () => import('xlsx');

const ABOUT_SHEET = 'About';
export const USERS_SHEET = 'Users';
// In the backup made before Delete master data only: every account, sealed
// (app/master_reset.py). Restored by a superadmin, as it was.
export const ACCOUNTS_SHEET = 'Accounts';
const USER_INFO_HEADERS = ['Username', 'Profile', 'Active'];
const yesNo = (v) => (v ? 'Yes' : 'No');

const headerFor = (category) => [
  category.label, 'Description', 'Active', 'Order',
  ...(category.key === 'type' ? ['Shared', 'Used for', 'Abbreviation', 'Restock threshold'] : []),
  'In use',
];

export function workbookFilename(prefix = 'master-data', when = new Date()) {
  return `${prefix}-${todayIST(when)}.xlsx`;
}

export async function downloadMasterWorkbook(categories, items, { users = [], filename, note } = {}) {
  const XLSX = await loadXLSX();
  const wb = XLSX.utils.book_new();
  categories.forEach((category) => {
    const rows = (items?.[category.key] || []).map((r) => [
      r.name, r.description || '', yesNo(r.isActive), r.sortOrder ?? '',
      ...(category.key === 'type' ? [
        yesNo(r.isShared), USED_FOR_SHORT[r.usedFor] || 'Both', r.code || '',
        r.restockThreshold ?? '',
      ] : []),
      r.inUse ?? '',
    ]);
    const ws = XLSX.utils.aoa_to_sheet([headerFor(category), ...rows]);
    ws['!cols'] = headerFor(category).map((h, i) => ({ wch: i === 0 ? 28 : i === 1 ? 40 : 10 }));
    XLSX.utils.book_append_sheet(wb, ws, category.plural.slice(0, 31));
  });
  const userHeader = [...USER_COLUMNS.map((c) => c.header), ...USER_INFO_HEADERS];
  const usersWs = XLSX.utils.aoa_to_sheet([userHeader, ...users.map((u) => [
    ...USER_COLUMNS.map((c) => (c.key === 'dateOfJoining' ? formatDate(u[c.key]) : u[c.key] || '')),
    u.username || '', u.role || '', yesNo(u.isActive),
  ])]);
  usersWs['!cols'] = userHeader.map((h, i) => ({ wch: [26, 32, 22, 15][i] || 14 }));
  XLSX.utils.book_append_sheet(wb, usersWs, USERS_SHEET);

  const total = categories.reduce((n, c) => n + (items?.[c.key]?.length || 0), 0);
  const about = XLSX.utils.aoa_to_sheet([
    ['IT Asset Engine — Master Data'],
    ['Saved', formatDateTime(new Date())],
    ...(note ? [['Why', note]] : []),
    ['Values', total],
    ['Users', users.length],
    [],
    ['One sheet per list, and one for Users. To fill them from this file, open Master Data and choose Upload workbook.'],
    ['Active and Shared take Yes or No. Used for (Types) takes Assets, Peripherals or Both. Order sets the dropdown order. In use is for reading only and is not uploaded.'],
    ['Types cannot be edited: for a type already in the list only Active, Shared and Restock threshold are taken from the sheet; a new type is added with its Used for.'],
    ['Abbreviation (3 letters or digits, starting with a letter) starts new IDs of that type. It is taken from the sheet only when a superadmin uploads it; otherwise a new type gets one made up from its name.'],
    ['Restock threshold applies to peripheral types: the stock alert is emailed when that many or fewer are In Stock. Blank = not watched.'],
    ['A value already in a list is updated to what the sheet says; a value not in the list is added; nothing is deleted.'],
    ['Users: matched by Email ID. Someone already on file has Email ID, Location and Date of Joining updated; someone new '
      + 'is added as an assignee on the starting password. All four columns are needed. Username, Profile and Active are '
      + 'for reading only -- a profile or password is never set from this file.'],
  ]);
  about['!cols'] = [{ wch: 14 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, about, ABOUT_SHEET);
  XLSX.writeFile(wb, filename || workbookFilename());
}

const NAME_HEADERS = ['name', 'value'];
const COLUMN_HEADERS = {
  description: ['description', 'desc'],
  isActive: ['active', 'is active', 'status (active)'],
  sortOrder: ['order', 'sort order', 'sortorder'],
  isShared: ['shared', 'is shared'],
  usedFor: ['used for', 'usedfor', 'register'],
  code: ['abbreviation', 'abbr', 'code', 'id prefix'],
  restockThreshold: ['restock threshold', 'threshold', 'restock'],
};

export async function readMasterWorkbook(file, categories) {
  const XLSX = await loadXLSX();
  const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), readOptions(file.name));
  const date1904 = uses1904(wb);
  let users = null;
  const byName = new Map();
  categories.forEach((c) => [c.plural, c.label, c.key].forEach((n) => byName.set(normalizeKey(n), c)));
  // Workbooks saved before the list was renamed have an "Asset Types" sheet.
  const typeList = categories.find((c) => c.key === 'type');
  if (typeList) ['Asset Types', 'Asset Type'].forEach((n) => byName.set(normalizeKey(n), typeList));

  const lists = {};
  const rowNumbers = {};
  const sheets = [];
  const ignored = [];
  let accounts = null;
  wb.SheetNames.forEach((sheetName) => {
    if (normalizeKey(sheetName) === normalizeKey(ACCOUNTS_SHEET) && !accounts) {
      const matrix = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '', raw: false });
      const header = (matrix[0] || []).map(normalizeKey);
      const recCol = header.indexOf(normalizeKey('Sealed record'));
      const records = [];
      let seal = '';
      matrix.slice(1).forEach((row) => {
        if (String(row[0] ?? '').trim() === 'Seal') { seal = String(row[1] ?? '').trim(); return; }
        const rec = recCol >= 0 ? String(row[recCol] ?? '').trim() : '';
        if (rec) records.push(rec);
      });
      accounts = { records, seal, sheetName };
      return;
    }
    if (normalizeKey(sheetName) === normalizeKey(USERS_SHEET) && !users) {
      const raw = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '', raw: true });
      users = { rows: [], rowNumbers: [], sheetName, signInLeftOut: 0 };
      raw.forEach((r) => {
        const [row] = mapRows([r], { date1904 }).rows;
        if (!row) return;
        const profileKey = Object.keys(r).find((h) => normalizeKey(h) === 'profile');
        const profile = String(profileKey ? r[profileKey] : '').trim().toLowerCase();
        if (profile && profile !== 'assignee' && rowProblems(row).length) {
          users.signInLeftOut += 1;
          return;
        }
        users.rows.push(row);
        users.rowNumbers.push((r.__rowNum__ ?? 0) + 1);
      });
      return;
    }
    const category = byName.get(normalizeKey(sheetName));
    if (!category || lists[category.key]) {
      if (normalizeKey(sheetName) !== normalizeKey(ABOUT_SHEET)) ignored.push(sheetName);
      return;
    }
    const matrix = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], {
      header: 1, defval: '', raw: false, blankrows: true,
    });
    const header = (matrix[0] || []).map(normalizeKey);
    const find = (names) => header.findIndex((h) => names.includes(h));
    let nameCol = find([normalizeKey(category.label), normalizeKey(category.plural), ...NAME_HEADERS]);
    if (nameCol < 0) nameCol = 0;
    const cols = Object.fromEntries(Object.entries(COLUMN_HEADERS).map(([k, names]) => [k, find(names)]));

    const entries = [];
    const numbers = [];
    matrix.slice(1).forEach((row, i) => {
      if (!(row || []).some((cell) => String(cell ?? '').trim())) return;
      const entry = { name: String(row[nameCol] ?? '').trim() };
      Object.entries(cols).forEach(([k, idx]) => {
        if (idx >= 0) entry[k] = String(row[idx] ?? '').trim();
      });
      if (category.key !== 'type') {
        delete entry.isShared;
        delete entry.usedFor;
        delete entry.code;
        delete entry.restockThreshold;
      }
      entries.push(entry);
      numbers.push(i + 2);
    });
    lists[category.key] = entries;
    rowNumbers[category.key] = numbers;
    sheets.push({ key: category.key, plural: category.plural, sheetName, count: entries.length });
  });
  return { lists, sheets, ignored, rowNumbers, users, accounts };
}
