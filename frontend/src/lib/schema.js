import { DATE_FORMAT_HINT, typedDateProblem } from './dates';
import { isInStock, isInUse } from './inventory';
import {
  ASSET, PERIPHERAL, REGISTER_KEYS, SOFTWARE, fieldsOf, labelFor, registerOf,
} from './registers';
import { findSerialOwner, serialTakenMessage } from './serials';

export const SEED_OPTIONS = {
  type: ['LAPTOP', 'MACBOOK', 'DESKTOP', 'MONITOR', 'PRINTER', 'SERVER', 'NETWORK DEVICE', 'MOBILE', 'TABLET', 'OTHER'],
  company: ['AHUICL', 'USL', 'SEBRL', 'Ganesh Realty', 'QMVL', 'ANHVL', 'ARDL', 'AREML', 'Hospitality', 'MIPL',
    'CLASSICAL PARADISE', 'S.E. BUILDERS', 'BAHDL', 'ANI', 'AMBUJA NEOTIA HOLDINGS', 'TO BE GIVEN', 'UTKARSH'],
  site: ['ECOSPACE', 'UTPALAA', 'PATNA', 'ECOHUB', 'HALDIA', 'CCSG', 'RAIPUR', 'UTALIKA', 'UTSODHARAA', 'URVISHA',
    'USSHAR', 'QUEENS PARK', 'VISHWAKARMA', 'ECOCENTRE', 'DIGHA', 'RESIDENCIA', 'CCNT', 'RAICHAK', 'EXTERNAL', 'SOLD'],
  department: ['ACCOUNTS', 'IT', 'FM ACCOUNTS', 'PROCUREMENT & STORES', 'CONTRACTS & PROCUREMENT',
    'FACILITY MANAGEMENT', 'MDS', 'CORPORATE STRATEGY', 'CUSTOMER CARE SERVICES', 'PROJECTS',
    'BUSINESS DEVELOPMENT', 'MARKETING', 'QUALITY ASSURANCE & SAFETY', 'ADMIN', 'SAFETY',
    'MARKETING & EVENTS', 'PURCHASE'],
  floor: ['Grd', '1st', '2nd', '3rd', '4th', '5th', '6th', 'ROOFTOP', 'OUTSIDE'],
  status: ['A', 'B', 'C', 'C - IN STOCK', 'C - LATER ADDED', 'D'],
};

export const COLUMNS = [
  { key: 'srl', label: 'Srl No.', type: 'text', group: 'identification', required: false, filterType: 'text', sortType: 'number', width: 70, scannable: true, headerAliases: ['srl', 'sl', 's.no', 'sno', 'sl no', 'serial number', 'serial no', 'licence key', 'license key', 'product key'] },

  // An asset's Windows activation key: a secret, shown masked (XXXX) and
  // revealed with the eye button. 25 letters/digits + 4 hyphens = 29 characters.
  { key: 'windowsKey', label: 'Windows Activation Key', type: 'text', group: 'identification', required: false, filterType: 'text', width: 250, onlyIn: ASSET, maxLength: 255, secret: true, headerAliases: ['windows activation key', 'windows key', 'win key', 'windows product key', 'activation key', 'os key'] },

  { key: 'assetId', label: 'Asset ID', type: 'text', group: 'identification', required: false, filterType: 'text', width: 110, generated: true, headerAliases: ['asset id', 'assetid', 'amb id', 'peripheral id', 'peripheralid'] },

  { key: 'sapId', label: 'SAP ID', type: 'text', group: 'identification', required: false, filterType: 'text', width: 110, maxLength: 12, digits: 12, headerAliases:['sap id', 'sapid', 'sap', 'sap no', 'sap no.', 'sap number', 'sap asset id', 'sap asset no', 'sap asset number', 'sap code'] },

  { key: 'type', label: 'Asset Type', type: 'select', group: 'identification', required: true, filterType: 'select', options: SEED_OPTIONS.type, width: 110, headerAliases: ['type', 'asset type', 'peripheral type'] },
  { key: 'assetTag', label: 'Computer / Asset Name', type: 'text', group: 'identification', required: true, filterType: 'text', width: 170, headerAliases: ['computer name', 'asset name', 'computer/asset name', 'hostname', 'peripheral name', 'software name'] },
  { key: 'model', label: 'Model', type: 'text', group: 'identification', required: true, filterType: 'text', width: 190, headerAliases: ['model'] },

  { key: 'make', label: 'Make', type: 'select', group: 'identification', required: false, filterType: 'select', width: 100, headerAliases: ['make', 'manufacturer', 'brand', 'oem', 'publisher'] },

  { key: 'description', label: 'Description', type: 'text', group: 'identification', required: true, filterType: 'text', width: 220, headerAliases: ['description'] },
  { key: 'status', label: 'Status', type: 'select', group: 'identification', required: true, filterType: 'select', options: SEED_OPTIONS.status, width: 110, headerAliases: ['status', 'usage'] },

  { key: 'user', label: 'Assigned User', type: 'text', group: 'assignment', required: true, filterType: 'text', width: 160, onlyIn: ASSET, headerAliases: ['user'] },
  { key: 'email', label: 'Email ID', type: 'email', group: 'assignment', required: false, filterType: 'text', width: 200, onlyIn: ASSET, headerAliases: ['email id', 'email'] },
  { key: 'department', label: 'Department', type: 'select', group: 'assignment', required: false, filterType: 'select', options: SEED_OPTIONS.department, width: 170, headerAliases: ['department'] },

  { key: 'location', label: 'Location', type: 'select', group: 'location', required: true, options: SEED_OPTIONS.site, filterType: 'select', width: 190, headerAliases: ['location'] },
  { key: 'site', label: 'Site', type: 'select', group: 'location', required: false, generated: true, derivedFrom: 'Location', filterType: 'select', options: SEED_OPTIONS.site, width: 170, headerAliases: ['site'] },
  { key: 'floor', label: 'Floor', type: 'select', group: 'location', required: false, filterType: 'select', options: SEED_OPTIONS.floor, width: 90, hiddenInReport: true, headerAliases: ['floor'] },

  { key: 'company', label: 'Company', type: 'select', group: 'procurement', required: true, filterType: 'select', options: SEED_OPTIONS.company, width: 170, headerAliases: ['company'] },
  { key: 'poNo', label: 'PO No.', type: 'text', group: 'procurement', required: false, filterType: 'text', width: 130, maxLength: 10, digits: 10, headerAliases: ['po no', 'po no.', 'po number'] },
  { key: 'dop', label: 'Date of Purchase (DOP)', type: 'date', group: 'procurement', required: false, filterType: 'date', width: 130, headerAliases: ['dop', 'date of purchase'] },
  { key: 'warrantyEnd', label: 'Warranty / AMC End', type: 'date', group: 'procurement', required: false, filterType: 'date', width: 145, headerAliases: ['warranty end', 'warranty', 'warranty expiry', 'warranty expiry date', 'amc end', 'amc expiry', 'warranty / amc end', 'renewal date', 'renewal', 'renews on', 'subscription end', 'licence expiry', 'license expiry'] },
  { key: 'insuranceEnd', label: 'Insurance Expiry', type: 'date', group: 'procurement', required: false, filterType: 'date', width: 135, headerAliases: ['insurance expiry', 'insurance', 'insurance end', 'insurance expiry date', 'insurance end date', 'insurance valid till', 'insurance valid upto', 'insured till'] },
  { key: 'assignedDate', label: 'Assigned Date', type: 'date', group: 'assignment', required: false, filterType: 'date', width: 130, hint: 'Only while the status is In Use. Filled in automatically when it is handed over; change it only to back-date a hand-over.', headerAliases: ['assigned date', 'assignment date', 'date assigned', 'assigned on', 'date of assignment', 'issue date', 'date of issue'] },

  // Comments and Miscellaneous: side by side in forms (pair: half width each).
  { key: 'comments', label: 'Comments', type: 'textarea', group: 'notes', required: false, filterType: 'text', width: 200, pair: true, headerAliases: ['comments', 'comment', 'remarks'] },
  { key: 'misc', label: 'Miscellaneous', type: 'textarea', group: 'notes', required: false, filterType: 'text', width: 200, pair: true, maxLength: 2000, headerAliases: ['miscellaneous', 'misc', 'misc.', 'miscellaneous details', 'other details', 'others'] },

  { key: 'linkedPeripheralsText', label: 'Linked Peripherals', type: 'text', group: 'identification', required: false, filterType: 'text', width: 220, generated: true, wide: true, onlyIn: ASSET, headerAliases: ['linked peripherals'] },
  // A peripheral: the asset(s) it is linked to, and the user that asset is assigned to.
  { key: 'linkedAssetText', label: 'Linked To', type: 'text', group: 'identification', required: false, filterType: 'text', width: 150, generated: true, onlyIn: PERIPHERAL, headerAliases: ['linked to', 'linked asset'] },
  { key: 'linkedUserText', label: 'User', type: 'text', group: 'identification', required: false, filterType: 'text', width: 170, generated: true, onlyIn: PERIPHERAL, headerAliases: ['linked user', 'user of linked asset'] },

  { key: 'version', label: 'Version', type: 'text', group: 'identification', required: false, filterType: 'text', width: 110, onlyIn: SOFTWARE, maxLength: 100, headerAliases: ['version', 'software version', 'ver'] },
  { key: 'startDate', label: 'Start Date', type: 'date', group: 'procurement', required: false, filterType: 'date', width: 120, onlyIn: SOFTWARE, headerAliases: ['start date', 'licence start', 'license start', 'subscription start', 'start', 'valid from', 'activation date', 'activated on'] },
  { key: 'quantity', label: 'Quantity', type: 'number', group: 'procurement', required: false, filterType: 'number', width: 90, onlyIn: SOFTWARE, headerAliases: ['quantity', 'qty', 'seats', 'licences', 'licenses', 'no of licences', 'no of licenses'] },
  // Vendor Name and Price: softwares and assets (not peripherals). An asset's
  // Vendor Name is picked from the Vendors master list (selectIn; a
  // software's stays free text). An asset's price is a column only for the
  // users given access (secretFor), and even they see it masked (XXXX) with
  // the eye button.
  { key: 'vendor', label: 'Vendor Name', type: 'text', group: 'procurement', required: false, filterType: 'text', width: 170, onlyIn: [ASSET, SOFTWARE], selectIn: [ASSET], maxLength: 255, headerAliases: ['vendor name', 'vendor', 'vendor / used by', 'used by', 'who uses it', 'supplier', 'vendor or who uses it'] },
  // A software's Total Price: Price per License × Quantity (a blank Quantity
  // counts as 1), worked out as it is shown -- never stored (softwareTotalPrice).
  { key: 'totalPrice', label: 'Total Price', type: 'text', group: 'procurement', required: false, filterType: 'text', sortType: 'number', width: 130, generated: true, onlyIn: SOFTWARE, derivedFrom: 'Price per License × Quantity', headerAliases: ['total price', 'total amount', 'total cost'] },
  { key: 'price', label: 'Price', type: 'text', group: 'procurement', required: false, filterType: 'text', sortType: 'number', width: 130, onlyIn: [ASSET, SOFTWARE], secretFor: [ASSET], maxLength: 50, headerAliases: ['price per license', 'price per licence', 'price', 'cost', 'amount', 'purchase price'] },

  { key: 'availability', label: 'Availability', type: 'text', group: 'identification', required: false, filterType: 'select', width: 110, generated: true, derivedFrom: 'Status', headerAliases: ['availability', 'available'] },
];

// Whether a column belongs to a register (onlyIn: one register, or a list).
// A software's Total Price: Price per License × Quantity (a blank Quantity
// counts as 1, as the Dashboard's licence totals). '' when there is no price.
// Worked out wherever it is shown -- it is not saved anywhere.
export function softwareTotalPrice(record) {
  const price = String(record?.price ?? '').replace(/[\s,₹]/g, '');
  if (!price || !Number.isFinite(Number(price))) return '';
  const qty = Number.parseInt(String(record?.quantity ?? '').trim(), 10);
  const total = Number(price) * (Number.isFinite(qty) && qty > 0 ? qty : 1);
  return String(Math.round(total * 100) / 100);
}

export function appliesTo(col, registerKey) {
  if (!col?.onlyIn) return true;
  return Array.isArray(col.onlyIn) ? col.onlyIn.includes(registerKey) : col.onlyIn === registerKey;
}

export const REPORT_COLUMNS = COLUMNS.filter((col) => !col.hiddenInReport);

export const EXPORT_COLUMNS = COLUMNS;

function relabel(columns, registerKey) {
  const own = fieldsOf(registerKey);
  const picked = own
    ? own.map((key) => columns.find((col) => col.key === key)).filter(Boolean)
    : columns.filter((col) => appliesTo(col, registerKey));
  return picked
    .map((col) => {
      const label = labelFor(col.key, col.label, registerKey);
      const own = label === col.label ? col : { ...col, label };
      // A master list in this register only (an asset's Vendor Name): picked
      // from the list, no longer than a list value.
      return col.selectIn?.includes(registerKey) ? { ...own, type: 'select', maxLength: 150 } : own;
    });
}

// An asset's price is a column only for the users given access to prices --
// everyone else does not see it (not in the Report, its download, the Edit
// form, record pages or History) -- but may still enter one on a new asset
// (Data Entry, Bulk Upload: entryColumnsFor). Set from the server's answer
// (serialAccess.usePriceAccess); hidden until it says so.
let priceShown = false;
export function setPriceShown(on) { priceShown = Boolean(on); }
export function isPriceShown() { return priceShown; }

function withoutHidden(columns, registerKey) {
  if (priceShown) return columns;
  return columns.filter((col) => !(col.key === 'price' && col.secretFor?.includes(registerKey)));
}

// The Report shows some columns next to another one, e.g. a peripheral's
// Linked To right after its name, then the User of that asset.
const REPORT_PLACEMENT = { [PERIPHERAL]: [['linkedAssetText', 'assetTag'], ['linkedUserText', 'linkedAssetText']] };

function placeColumns(columns, registerKey) {
  let out = columns;
  (REPORT_PLACEMENT[registerKey] || []).forEach(([key, after]) => {
    const col = out.find((c) => c.key === key);
    if (!col || !out.some((c) => c.key === after)) return;
    out = out.filter((c) => c.key !== key);
    out.splice(out.findIndex((c) => c.key === after) + 1, 0, col);
  });
  return out;
}

const COLUMN_SETS = Object.fromEntries(
  REGISTER_KEYS.map((key) => [key, {
    all: relabel(COLUMNS, key),
    report: placeColumns(relabel(REPORT_COLUMNS, key).filter((col) => !col.hiddenInReportFor?.includes(key)), key),
    export: relabel(EXPORT_COLUMNS, key),
  }]),
);

// The same lists without the hidden columns (made once: the same array each time).
const SHOWN_SETS = Object.fromEntries(
  Object.entries(COLUMN_SETS).map(([key, sets]) => [key, Object.fromEntries(
    Object.entries(sets).map(([kind, cols]) => [kind, withoutHidden(cols, key)]),
  )]),
);

function columnSet(registerKey, kind) {
  const key = COLUMN_SETS[registerKey] ? registerKey : ASSET;
  return (priceShown ? COLUMN_SETS : SHOWN_SETS)[key][kind];
}

export function columnsFor(registerKey) {
  return columnSet(registerKey, 'all');
}

// Entering new records (Data Entry, the upload template): every column --
// anyone who enters assets may type a price, though only the users given
// access see it once saved.
export function entryColumnsFor(registerKey) {
  return COLUMN_SETS[COLUMN_SETS[registerKey] ? registerKey : ASSET].all;
}

export function reportColumnsFor(registerKey) {
  return columnSet(registerKey, 'report');
}

export function exportColumnsFor(registerKey) {
  return columnSet(registerKey, 'export');
}

export function byKeyFor(key, registerKey) {
  return columnsFor(registerKey).find((col) => col.key === key) || null;
}

export const GROUPS = [
  { key: 'identification', label: 'Asset Identification' },
  { key: 'assignment', label: 'Assignment' },
  { key: 'location', label: 'Location' },
  { key: 'procurement', label: 'Procurement' },
  { key: 'notes', label: 'Notes' },
];

export function groupsFor(registerKey) {
  if (registerKey === ASSET || !REGISTER_KEYS.includes(registerKey)) return GROUPS;
  const one = registerOf(registerKey).label.replace(/s$/, '');
  return GROUPS.map((g) => (
    g.key === 'identification' ? { ...g, label: `${one} Identification` } : g
  ));
}

export function isNumericColumn(col) {
  return Boolean(col) && (col.type === 'number' || col.sortType === 'number');
}

export function byKey(key) {
  return COLUMNS.find((col) => col.key === key) || null;
}

export function columnsInGroup(groupKey) {
  return COLUMNS.filter((col) => col.group === groupKey);
}

export function normalizeHeader(h) {
  return String(h || '')
    .toLowerCase()
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const SERIAL_RE = /^[A-Za-z0-9-]+$/;
// A peripheral's serial may also contain spaces.
export const PERIPHERAL_SERIAL_RE = /^[A-Za-z0-9 -]+$/;

const QUANTITY_RE = /^\d+(\.0+)?$/;
const PRICE_RE = /^\d+(\.\d{1,2})?$/;
export const cleanPrice = (v) => String(v ?? '').replace(/[\s,₹$€£]|rs\.?|inr/gi, '');

// An asset's Windows activation key: plain text, saved as typed (any
// characters) -- no format rule. At most what the column holds.
export const WINDOWS_KEY_LENGTH = 255;

// `original`: the record being edited. A SAP ID or PO number it already has is
// left alone even if it predates the digits rule; a new or changed one is checked.
export function validateAsset(values, {
  register = null, selfId = null, registerKey = ASSET, original = null,
} = {}) {
  const errors = {};
  const software = registerKey === SOFTWARE;
  const serialRe = registerKey === PERIPHERAL ? PERIPHERAL_SERIAL_RE : SERIAL_RE;
  const released = !software && isInStock(values.status);
  const columns = registerKey === ASSET ? COLUMNS : columnsFor(registerKey);
  columns.forEach((col) => {
    const value = (values[col.key] ?? '').toString().trim();
    if (released && (col.key === 'user' || col.key === 'email' || col.key === 'assetTag')) return;
    if (!appliesTo(col, registerKey)) return;
    if (col.required && !value) {
      errors[col.key] = 'Required';
    } else if (col.type === 'email' && value && !EMAIL_RE.test(value)) {
      errors[col.key] = 'Enter a valid email address';
    } else if (col.key === 'quantity' && value && !QUANTITY_RE.test(value)) {
      errors[col.key] = 'A whole number, like 5';
    } else if (col.key === 'price' && value && value.toUpperCase() !== 'XXXX' && !PRICE_RE.test(cleanPrice(value))) {
      // (XXXX: a saved price kept hidden -- left as it is)
      errors[col.key] = 'An amount, like 12500 or 12500.50';
    } else if (col.key === 'srl' && value && (!serialRe.test(value) || value.includes('--'))
      && !(original && value.toUpperCase() === String(original.srl ?? '').trim().toUpperCase())) {
      errors[col.key] = !serialRe.test(value)
        ? (registerKey === PERIPHERAL ? 'Letters, numbers, spaces and hyphens only' : 'Letters, numbers and hyphens only')
        : 'No two hyphens in a row';
    } else if (col.type === 'date' && value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      // (DateInput passes a typed date on as yyyy-mm-dd only when it is dd-mm-yyyy.)
      errors[col.key] = typedDateProblem(value) || `Enter the date as ${DATE_FORMAT_HINT}`;
    } else if (col.digits && value && !new RegExp(`^\\d{${col.digits}}$`).test(value)
      && !(original && value === String(original[col.key] ?? '').trim())) {
      errors[col.key] = `Exactly ${col.digits} digits`;
    }
  });

  // A serial identifies one device -- but a software's Serial Number may repeat.
  if (register && !software && !errors.srl) {
    const owner = findSerialOwner(register, values.srl, selfId);
    if (owner) errors.srl = serialTakenMessage(owner);
  }

  // Software: Usage is In Use or In Stock (a record keeping an older value may
  // still be saved), and the Start Date is not after the Renewal Date.
  if (software) {
    const usage = String(values.status ?? '').trim();
    if (!errors.status && usage && !isInUse(usage) && !isInStock(usage)
      && usage.toLowerCase() !== String(original?.status ?? '').trim().toLowerCase()) {
      errors.status = 'In Use or In Stock';
    }
    const start = String(values.startDate ?? '').trim();
    const renews = String(values.warrantyEnd ?? '').trim();
    if (!errors.startDate && start && renews && start > renews) {
      errors.startDate = 'Cannot be after the Renewal Date';
    }
  }

  // Assigned Date: only set while In Use. Keeping the date a record already
  // has is fine (a sold record keeps the date it was handed over).
  const assigned = String(values.assignedDate ?? '').trim();
  if (!software && !errors.assignedDate && assigned && !isInUse(values.status)
    && assigned !== String(original?.assignedDate ?? '').trim()) {
    errors.assignedDate = 'Only while the status is In Use';
  }
  return errors;
}

export function emptyAsset(registerKey = ASSET) {
  const out = {};
  columnsFor(registerKey).forEach((col) => { out[col.key] = ''; });
  return out;
}

// A clone (Report Clone, Verification Clone, Submit & Clone) copies EVERY
// field of the original, and every field of the cloned form stays editable.
// Only its linked peripherals are left out -- linking them to the clone would
// take them off the original. (A serial / SAP ID copied as it is is refused
// on save as a duplicate, so it has to be changed.)
export const CLONE_BLANK_KEYS = ['linkedPeripheralsText'];

const CLONE_BLANK = new Set(CLONE_BLANK_KEYS);

export function isCloneBlank(key) {
  return CLONE_BLANK.has(key);
}

export function cloneAsset(record, registerKey = ASSET) {
  const out = {};
  columnsFor(registerKey)
    .forEach((col) => {
    const blanked = isCloneBlank(col.key) || col.generated;
    out[col.key] = blanked ? '' : (record?.[col.key] ?? '');
  });
  return out;
}
