import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api';
import ChartCard from '../components/ChartCard';
import KpiRow from '../components/KpiRow';
import RegisterToggle from '../components/RegisterToggle';
import { useAssets } from '../context/AssetsContext';
import { useTheme } from '../context/ThemeContext';
import { byKeyFor, softwareTotalPrice } from '../lib/schema';
import {
  AGE_BANDS, AGE_BANDS_COMBINED, COMBINE_FROM_YEARS, ageingSummary, bandDateRange, formatYears,
} from '../lib/ageing';
import { fiscalYearOf } from '../lib/fiscal';
import { NEW, REPLACED, inFleet, lifecycleOf, trendByYear } from '../lib/lifecycle';
import {
  buildAgeingBar, buildAmountBar, buildBreakdownBar, buildCatBar, buildLifecycleTrend, buildSeqBar, buildTrend,
  countBy, lifecycleLegend, otherBucket, shortRupees,
} from '../lib/charts';
import { usePriceAccess } from '../lib/serialAccess';
import { UNSPECIFIED_LABEL, matchesOption, optionLabel, sortFilterOptions } from '../lib/dashboardFilters';
import {
  EXPIRING_SOON_DAYS, WARRANTY_EXPIRED, WARRANTY_SOON, WARRANTY_UNKNOWN, warrantyState, warrantySummary,
} from '../lib/warranty';
import { isInStock, isInUse, isScrapped, isSoldOrDisposed } from '../lib/statusClass';
import { todayIST } from '../lib/dates';
import { ASSET, SOFTWARE } from '../lib/registers';
import { isExpiredSoftware, shownUsage } from '../lib/softwareUsage';
import './DashboardPage.css';

const RENEWAL_SOON_DAYS = 30;
const COMBINE_KEY = 'am.ageCombineOld';
const todayIso = () => todayIST();
const yearOf = (value) => /^(\d{4})-\d{2}-\d{2}$/.exec(String(value || '').trim())?.[1] || null;

/* Clicking a chart's bar / point or a KPI tile opens the Report with exactly
   the records it counts (the Dashboard's filters included). `scope`: those
   filters, said in the Report's banner. */
function useOpenReport(scope) {
  const navigate = useNavigate();
  return useCallback((title, list) => {
    if (!list?.length) return;
    navigate('/report', {
      state: { dashboardReport: { ids: list.map((r) => r.id), title: scope ? `${title} (${scope})` : title } },
    });
  }, [navigate, scope]);
}

// A "by field" chart's bar: the records with that value ("Other": every value
// not shown on its own).
const recordsWith = (rows, key, label, shown) => rows.filter((r) => {
  const value = optionLabel(r[key]);
  return label === 'Other' ? !shown.includes(value) : value === label;
});

// KPI tiles: each tile's `match` picks the records it counts; one with any
// opens them in the Report.
const withOpen = (tiles, rows, noun, openReport) => tiles.map((t) => (
  t.match && rows.some(t.match)
    ? { ...t, onOpen: () => openReport(`${noun}: ${t.label}`, rows.filter(t.match)) }
    : t));
const addDaysIso = (iso, days) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const rupees = (n) => `₹ ${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

// Total Amount (by Financial Year): amounts added up by the financial year of
// a date. `amountOf(row)`: its amount, or null when it has none. Returns
// { years: [{ fy, total, count, rows }], undated: { total, count }, grand }.
function amountsByFiscalYear(rows, dateKey, amountOf) {
  const byYear = {};
  const undated = { total: 0, count: 0 };
  rows.forEach((r) => {
    const amount = amountOf(r);
    if (amount === null) return;
    const fy = fiscalYearOf(r[dateKey]);
    if (!fy) { undated.total += amount; undated.count += 1; return; }
    const y = byYear[fy] || (byYear[fy] = { fy, total: 0, count: 0, rows: [] });
    y.total += amount;
    y.count += 1;
    y.rows.push(r);
  });
  const years = Object.values(byYear).sort((a, b) => a.fy.localeCompare(b.fy));
  return { years, undated, grand: years.reduce((s, y) => s + y.total, 0) };
}

// A software's amount: its price per licence × its quantity (a blank quantity: 1).
// (The same rule as the Report's Total Price column -- lib/schema.)
const softwareAmount = (r) => {
  const total = softwareTotalPrice(r);
  return total === '' ? null : Number(total);
};

const amountNote = (base, undated, noun) => [
  base,
  undated.count ? `${fmt(undated.count)} ${noun} with an amount but no date left out (${rupees(undated.total)})` : null,
].filter(Boolean).join(' · ');

// Assets' prices are hidden: added up by the server, for the users given
// access only (and the ids behind each year, for a click). Null otherwise.
function useAssetAmounts(rows, enabled) {
  const [data, setData] = useState(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    api.post('/assets/price-totals', { ids: rows.map((r) => r.id) })
      .then((res) => { if (current) setData(res.data); })
      .catch(() => { if (current) setData(null); });
    return () => { current = false; };
  }, [rows, enabled]);
  return enabled ? data : null;
}

function computeSoftwareTiles(rows) {
  const total = rows.length;
  const seats = rows.reduce((s, r) => s + (Number.parseInt(r.quantity, 10) || 0), 0);
  // Expired software has no Usage: it counts as neither In Use nor In Stock.
  const active = rows.filter((r) => isInUse(shownUsage(r, SOFTWARE))).length;
  const inStock = rows.filter((r) => isInStock(shownUsage(r, SOFTWARE))).length;
  const today = todayIso();
  const soon = addDaysIso(today, RENEWAL_SOON_DAYS);
  const dated = rows.filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.warrantyEnd || ''));
  const overdue = dated.filter((r) => r.warrantyEnd < today).length;
  const dueSoon = dated.filter((r) => r.warrantyEnd >= today && r.warrantyEnd <= soon).length;
  // Licence Value: this financial year's -- the softwares whose Start Date
  // falls in it (as the Total Amount chart), price per licence × quantity.
  const thisFy = fiscalYearOf(todayIST());
  const inThisFy = (r) => softwareAmount(r) !== null && fiscalYearOf(r.startDate) === thisFy;
  const priced = rows.filter(inThisFy);
  const value = priced.reduce((s, r) => s + softwareAmount(r), 0);
  const vendors = new Set(rows.map((r) => (r.vendor || '').trim().toLowerCase()).filter(Boolean)).size;
  const pct = (n) => (total ? `${Math.round((n / total) * 100)}% of softwares` : '—');
  return [
    { key: 'total', label: 'Total Softwares', value: fmt(total), sub: seats ? `${fmt(seats)} seats` : undefined,
      match: () => true },
    { key: 'active', label: 'In Use', value: fmt(active), sub: pct(active), tone: 'good',
      match: (r) => isInUse(shownUsage(r, SOFTWARE)) },
    { key: 'stock', label: 'In Stock', value: fmt(inStock), sub: pct(inStock),
      match: (r) => isInStock(shownUsage(r, SOFTWARE)) },
    dated.length === 0
      ? { key: 'renewal', label: 'Expired', value: '—', sub: 'No renewal dates recorded' }
      : {
        key: 'renewal',
        label: 'Expired',
        value: fmt(overdue),
        sub: dueSoon ? `${fmt(dueSoon)} due in ${RENEWAL_SOON_DAYS} days` : `of ${fmt(dated.length)} with a date`,
        tone: overdue ? 'critical' : 'good',
        match: (r) => /^\d{4}-\d{2}-\d{2}$/.test(r.warrantyEnd || '') && r.warrantyEnd < today,
      },
    {
      key: 'value',
      label: `Licence Value ${thisFy}`,
      value: priced.length ? rupees(value) : '—',
      sub: priced.length ? `${fmt(priced.length)} started this financial year`
        : 'None with a price started this financial year',
      match: inThisFy,
    },
    { key: 'vendors', label: 'Vendors', value: fmt(vendors), match: (r) => Boolean((r.vendor || '').trim()) },
  ];
}

const SOFTWARE_FIELDS = { status: 'Usage', vendor: 'Vendor', assetTag: 'Software' };
const HARDWARE_FIELDS = { status: 'Status', site: 'Site / Location', department: 'Department', company: 'Company' };

const SoftwareDashboard = ({ live }) => {
  const { isDark } = useTheme();
  const [vendorFilter, setVendorFilter] = useState('');
  const vendorOptions = useMemo(
    () => sortFilterOptions(countBy(live, 'vendor').map((d) => d.label)),
    [live],
  );
  const rows = useMemo(() => live.filter((r) => matchesOption(r.vendor, vendorFilter)), [live, vendorFilter]);
  const openReport = useOpenReport(vendorFilter ? `vendor ${vendorFilter}` : '');
  const tiles = useMemo(
    () => withOpen(computeSoftwareTiles(rows), rows, 'Softwares', openReport),
    [rows, openReport],
  );
  // Usage chart: an expired software is counted as "Expired", not by its Usage.
  const usageRows = useMemo(
    () => rows.map((r) => (isExpiredSoftware(r, SOFTWARE) ? { ...r, status: 'Expired' } : r)),
    [rows],
  );
  const sourceFor = useCallback((key) => (key === 'status' ? usageRows : rows), [rows, usageRows]);
  const onBar = useCallback((key) => (label, shown) => openReport(
    `Softwares by ${SOFTWARE_FIELDS[key]}: ${label}`, recordsWith(sourceFor(key), key, label, shown),
  ), [openReport, sourceFor]);
  const statusConfig = useMemo(() => buildCatBar(usageRows, 'status', isDark, onBar('status')), [usageRows, isDark, onBar]);
  const vendorConfig = useMemo(() => buildSeqBar(rows, 'vendor', 8, isDark, onBar('vendor')), [rows, isDark, onBar]);
  const nameConfig = useMemo(() => buildSeqBar(rows, 'assetTag', 8, isDark, onBar('assetTag')), [rows, isDark, onBar]);
  const renewalConfig = useMemo(() => buildTrend(rows, 'warrantyEnd', isDark, (year) => openReport(
    `Softwares renewing in ${year}`, rows.filter((r) => yearOf(r.warrantyEnd) === year),
  )), [rows, isDark, openReport]);
  // Procurement and Total Amount: by financial year of the Start Date (a
  // software has no purchase date).
  const trendConfig = useMemo(() => buildTrend(rows, 'startDate', isDark, (fy) => openReport(
    `Softwares started in ${fy}`, rows.filter((r) => fiscalYearOf(r.startDate) === fy),
  ), { fiscal: true }), [rows, isDark, openReport]);
  const amounts = useMemo(() => amountsByFiscalYear(rows, 'startDate', softwareAmount), [rows]);
  const amountConfig = useMemo(() => buildAmountBar(amounts.years, isDark, (fy) => openReport(
    `Softwares started in ${fy}, with a price`, amounts.years.find((y) => y.fy === fy)?.rows || [],
  ), { noun: 'softwares' }), [amounts, isDark, openReport]);
  const breakdown = useCallback((key, limit, noun) => {
    const source = sourceFor(key);
    const bucket = otherBucket(source, key, limit);
    if (!bucket.hidden) return undefined;
    return { ...bucket, noun, buildConfig: () => buildBreakdownBar(source, key, isDark, onBar(key)) };
  }, [sourceFor, isDark, onBar]);

  return (
    <>
      <div className="filters-bar">
        <label htmlFor="filterVendor">Vendor Name</label>
        <select id="filterVendor" className="dash-select" value={vendorFilter}
          onChange={(e) => setVendorFilter(e.target.value)}>
          <option value="">All vendors</option>
          {vendorOptions.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
        <button type="button" className="btn-ghost" onClick={() => setVendorFilter('')}>
          Reset filters
        </button>
      </div>
      <KpiRow tiles={tiles} />
      <div className="dashboard-grid">
        <div className="dashboard-row dashboard-row-bottom">
          <ChartCard title="Softwares by Usage" config={statusConfig} breakdown={breakdown('status', 8, 'statuses')} />
          <ChartCard title="Softwares by Vendor" config={vendorConfig} breakdown={breakdown('vendor', 8, 'vendors')} />
          <ChartCard title="Records by Software" config={nameConfig} breakdown={breakdown('assetTag', 8, 'softwares')} />
        </div>
        <div className="dashboard-row dashboard-row-bottom">
          <ChartCard title="Renewals (by Year)" config={renewalConfig}
            note="How many licences come up for renewal each year, from the Renewal Date." />
          <ChartCard
            title="Procurement Trend (by Financial Year)"
            config={trendConfig}
            note="Financial year of the Start Date: 1 April – 31 March."
          />
          <ChartCard
            title="Total Amount (by Financial Year)"
            config={amountConfig}
            headline={amounts.years.length ? { value: shortRupees(amounts.grand), label: 'in all' } : undefined}
            empty={amounts.years.length ? undefined : 'No prices with a Start Date yet.'}
            note={amountNote('Price per licence × quantity, by financial year of the Start Date.', amounts.undated, 'softwares')}
          />
        </div>
      </div>
    </>
  );
};

const fmt = (n) => n.toLocaleString('en-IN');

const REFRESH_AFTER_YEARS = 5;

function computeKpiTiles(rows, noun = 'Assets') {
  const total = rows.length;
  const active = rows.filter((r) => isInUse(r.status)).length;
  const inStock = rows.filter((r) => isInStock(r.status)).length;
  const disposed = rows.filter((r) => isSoldOrDisposed(r.status, r.site)).length;
  const sites = new Set(rows.filter((r) => r.site).map((r) => r.site)).size;
  const pct = (n) => (total
    ? `${((n / total) * 100).toLocaleString('en-IN', {
      minimumFractionDigits: 3,
      maximumFractionDigits: 3,
    })}% of fleet`
    : '—');

  const warranty = warrantySummary(rows, { refreshAfterYears: REFRESH_AFTER_YEARS });
  const recorded = warranty.counted - warranty[WARRANTY_UNKNOWN];

  return [
    {
      key: 'total',
      label: `Total ${noun}`,
      value: fmt(total),
      sub: warranty.overAge
        ? `${fmt(warranty.overAge)} over ${REFRESH_AFTER_YEARS} years old`
        : undefined,
      match: () => true,
    },
    { key: 'active', label: 'In Use', value: fmt(active), sub: pct(active), tone: 'good',
      match: (r) => isInUse(r.status) },
    { key: 'stock', label: 'In Stock', value: fmt(inStock), sub: pct(inStock), match: (r) => isInStock(r.status) },
    { key: 'disposed', label: 'Sold / Disposed', value: fmt(disposed), sub: pct(disposed), tone: 'critical',
      match: (r) => isSoldOrDisposed(r.status, r.site) },
    recorded === 0
      ? {
        key: 'warranty',
        label: 'Out of Warranty',
        value: '—',
        sub: 'No warranty dates recorded',
      }
      : {
        key: 'warranty',
        label: 'Out of Warranty',
        value: fmt(warranty[WARRANTY_EXPIRED]),
        sub: warranty[WARRANTY_SOON]
          ? `${fmt(warranty[WARRANTY_SOON])} expiring in ${EXPIRING_SOON_DAYS} days`
          : `of ${fmt(recorded)} with a date`,
        tone: warranty[WARRANTY_EXPIRED] ? 'critical' : 'good',
        match: (r) => !r.isDeleted && r.status !== 'SCRAP' && warrantyState(r) === WARRANTY_EXPIRED,
      },
    { key: 'sites', label: 'Sites Covered', value: fmt(sites), match: (r) => Boolean(r.site) },
  ];
}

const DashboardPage = () => {
  const { assets, loading, register, meta } = useAssets();
  const { isDark } = useTheme();
  const navigate = useNavigate();

  const typeLabel = byKeyFor('type', register)?.label || 'Type';
  const [typeFilter, setTypeFilter] = useState('');
  const [siteFilter, setSiteFilter] = useState('');

  const live = useMemo(() => assets.filter((r) => !isScrapped(r.status)), [assets]);

  const typeOptions = useMemo(
    () => sortFilterOptions(countBy(live, 'type').map((d) => d.label)),
    [live],
  );
  const siteOptions = useMemo(
    () => sortFilterOptions(countBy(live, 'site').map((d) => d.label)),
    [live],
  );

  const rows = useMemo(() => live.filter(
    (r) => matchesOption(r.type, typeFilter) && matchesOption(r.site, siteFilter),
  ), [live, typeFilter, siteFilter]);

  const scope = [typeFilter, siteFilter].filter(Boolean).join(', ');
  const openReport = useOpenReport(scope);
  const tiles = useMemo(
    () => withOpen(computeKpiTiles(rows, meta.label), rows, meta.label, openReport),
    [rows, meta.label, openReport],
  );

  const onBar = useCallback((key) => (label, shown) => openReport(
    `${meta.label} by ${key === 'type' ? typeLabel : HARDWARE_FIELDS[key]}: ${label}`,
    recordsWith(rows, key, label, shown),
  ), [openReport, rows, meta.label, typeLabel]);
  const statusConfig = useMemo(() => buildCatBar(rows, 'status', isDark, onBar('status')), [rows, isDark, onBar]);
  const siteConfig = useMemo(() => buildSeqBar(rows, 'site', 8, isDark, onBar('site')), [rows, isDark, onBar]);
  const deptConfig = useMemo(() => buildSeqBar(rows, 'department', 8, isDark, onBar('department')), [rows, isDark, onBar]);
  const companyConfig = useMemo(() => buildSeqBar(rows, 'company', 8, isDark, onBar('company')), [rows, isDark, onBar]);
  const typeConfig = useMemo(() => buildCatBar(rows, 'type', isDark, onBar('type')), [rows, isDark, onBar]);
  // Procurement and New vs Replaced: by financial year (April to March).
  const trendConfig = useMemo(() => buildTrend(rows, 'dop', isDark, (fy) => openReport(
    `${meta.label} bought in ${fy}`, rows.filter((r) => fiscalYearOf(r.dop) === fy),
  ), { fiscal: true }), [rows, isDark, openReport, meta.label]);
  const lifecycleConfig = useMemo(
    () => buildLifecycleTrend(trendByYear(rows, { fiscal: true }), isDark, (fy, kind) => openReport(
      `${kind === REPLACED ? 'Replaced' : kind === NEW ? 'New' : 'New and replaced'} ${meta.label.toLowerCase()} bought in ${fy}`,
      inFleet(rows).filter((r) => fiscalYearOf(r.dop) === fy && (!kind || lifecycleOf(r) === kind)),
    )),
    [rows, isDark, openReport, meta.label],
  );

  // Total Amount (by Financial Year): assets only (peripherals have no price),
  // and only for the users given access to asset prices.
  const canSeePrice = usePriceAccess();
  const showAmount = register === ASSET && canSeePrice;
  const assetAmounts = useAssetAmounts(rows, showAmount);
  const assetAmountConfig = useMemo(() => (assetAmounts ? buildAmountBar(assetAmounts.years, isDark, (fy) => openReport(
    `${meta.label} bought in ${fy}, with a price`,
    (assetAmounts.years.find((y) => y.fy === fy)?.ids || []).map((id) => ({ id })),
  ), { noun: 'assets' }) : null), [assetAmounts, isDark, openReport, meta.label]);
  const assetGrand = (assetAmounts?.years || []).reduce((s, y) => s + y.total, 0);

  // The "by Age" toggle: everything 3 years old or more in a single bar
  // (remembered on this browser).
  const [combineOld, setCombineOld] = useState(() => {
    try { return localStorage.getItem(COMBINE_KEY) === '1'; } catch { return false; }
  });
  const toggleCombineOld = () => setCombineOld((on) => {
    try { localStorage.setItem(COMBINE_KEY, on ? '0' : '1'); } catch { /* private mode */ }
    return !on;
  });
  const bandList = combineOld ? AGE_BANDS_COMBINED : AGE_BANDS;
  const ageing = useMemo(() => ageingSummary(rows, new Date(), bandList), [rows, bandList]);

  const openAgeBand = useCallback((index) => {
    const asValues = (v) => (!v ? [] : v === UNSPECIFIED_LABEL ? ['', UNSPECIFIED_LABEL] : [v]);
    navigate('/report', {
      state: {
        ageBand: { ...bandDateRange(index, new Date(), bandList), label: bandList[index].label },
        columnFilters: { type: asValues(typeFilter), site: asValues(siteFilter) },
      },
    });
  }, [navigate, typeFilter, siteFilter, bandList]);

  const ageingConfig = useMemo(
    () => buildAgeingBar(ageing, isDark, formatYears, openAgeBand),
    [ageing, isDark, openAgeBand],
  );
  const ageingNote = [
    `${fmt(ageing.dated)} of ${fmt(ageing.total)} with a purchase date`,
    ageing.future ? `${fmt(ageing.future)} dated in the future left out` : null,
  ].filter(Boolean).join(' · ');

  const breakdown = useCallback((key, limit, noun) => {
    const bucket = otherBucket(rows, key, limit);
    if (!bucket.hidden) return undefined;
    return {
      ...bucket,
      noun,
      buildConfig: () => buildBreakdownBar(rows, key, isDark, onBar(key)),
    };
  }, [rows, isDark, onBar]);

  const isEmpty = live.length === 0;

  return (
    <div className="page-fixed dashboard-page">
      <div className="dash-header">
        <div className="dash-title">
          <div>
            <h1>{meta.label.replace(/s$/, '')} Overview</h1>
          </div>
          <RegisterToggle size="sm" />
        </div>

        {register !== SOFTWARE && (
        <div className="filters-bar">
          <label htmlFor="filterType">{typeLabel}</label>
          <select
            id="filterType"
            className="dash-select"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
          >
            <option value="">All {typeLabel}s</option>
            {typeOptions.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>

          <label htmlFor="filterSite">Location</label>
          <select
            id="filterSite"
            className="dash-select"
            value={siteFilter}
            onChange={(e) => setSiteFilter(e.target.value)}
          >
            <option value="">All Locations</option>
            {siteOptions.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>

          <button
            type="button"
            className="btn-ghost"
            onClick={() => { setTypeFilter(''); setSiteFilter(''); }}
          >
            Reset filters
          </button>
        </div>
        )}
      </div>

      {isEmpty ? (
        <div className="dashboard-empty">
          {loading ? (
            <p>Loading the {meta.one} register&hellip;</p>
          ) : (
            <>
              <h2>No {meta.one} data yet</h2>
              <p>
                Add records with the Data&nbsp;Entry form, or bulk-upload your existing
                Excel/CSV {meta.one} register to populate this dashboard.
              </p>
              <button type="button" className="btn-primary" onClick={() => navigate('/data-entry')}>
                Go to Data Entry
              </button>
            </>
          )}
        </div>
      ) : register === SOFTWARE ? (
        <SoftwareDashboard live={live} />
      ) : (
        <>
          <KpiRow tiles={tiles} />

          <div className="dashboard-grid">
            <div className="dashboard-row dashboard-row-top">
              <ChartCard
                title={`${meta.label} by Type`}
                config={typeConfig}
                breakdown={breakdown('type', 8, `${meta.one} types`)}
              />
              <ChartCard
                title={`${meta.label} by Status`}
                config={statusConfig}
                breakdown={breakdown('status', 8, 'statuses')}
              />
              <ChartCard
                title={`${meta.label} by Site / Location`}
                config={siteConfig}
                breakdown={breakdown('site', 8, 'sites')}
              />
              <ChartCard
                title={`${meta.label} by Department`}
                config={deptConfig}
                breakdown={breakdown('department', 8, 'departments')}
              />
              <ChartCard
                title={`${meta.label} by Company`}
                config={companyConfig}
                breakdown={breakdown('company', 8, 'companies')}
              />
            </div>

            <div className={`dashboard-row dashboard-row-bottom${showAmount ? ' dashboard-row-4' : ''}`}>
              <ChartCard
                title={`${meta.label} by Age`}
                config={ageingConfig}
                headline={ageing.averageYears === null ? undefined : {
                  value: formatYears(ageing.averageYears),
                  label: 'average age',
                }}
                note={ageingNote}
                actions={(
                  <button
                    type="button"
                    role="switch"
                    aria-checked={combineOld}
                    className="chart-switch"
                    onClick={toggleCombineOld}
                    title={combineOld ? `Show ${COMBINE_FROM_YEARS}–4, 4–5 and 5+ years separately`
                      : `Add up everything ${COMBINE_FROM_YEARS} years old or more into one bar`}
                  >
                    <span className="chart-switch-track" aria-hidden="true" />
                    {COMBINE_FROM_YEARS}+ yrs as one
                  </button>
                )}
              />
              <ChartCard
                title="New vs Replaced"
                config={lifecycleConfig}
                legend={lifecycleLegend(isDark)}
                note="By financial year of purchase (1 April – 31 March)."
              />
              <ChartCard
                title="Procurement Trend (by Financial Year)"
                config={trendConfig}
                note="Financial year of purchase: 1 April – 31 March."
              />
              {showAmount && (
                <ChartCard
                  title="Total Amount (by Financial Year)"
                  config={assetAmountConfig}
                  headline={assetAmounts?.years.length ? { value: shortRupees(assetGrand), label: 'in all' } : undefined}
                  empty={assetAmounts && !assetAmounts.years.length ? 'No prices with a purchase date yet.' : undefined}
                  note={assetAmounts
                    ? amountNote('Purchase prices added up by financial year of purchase. Only you and the others given access see this.',
                      assetAmounts.undated, 'assets')
                    : 'Loading…'}
                />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default DashboardPage;
