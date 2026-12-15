import Chart from 'chart.js/auto';
import { optionLabel } from './dashboardFilters';
import { fiscalLabel, fiscalStartYear } from './fiscal';

export const PALETTE = {
  categorical: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#4a3aa7', '#e34948'],
  categoricalDark: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'],
  sequential: ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b'],
  ageing: ['#22c55e', '#84cc16', '#eab308', '#f97316', '#dc2626', '#7f1d1d'],
  ageingDark: ['#4ade80', '#a3e635', '#facc15', '#fb923c', '#f87171', '#b91c1c'],
  ageingHover: ['#16a34a', '#65a30d', '#ca8a04', '#ea580c', '#b91c1c', '#450a0a'],
  ageingDarkHover: ['#86efac', '#bef264', '#fde047', '#fdba74', '#fca5a5', '#dc2626'],
  ink: { primary: '#101828', secondary: '#5b6478', muted: '#98a2b3', grid: '#eceef2', baseline: '#e3e6eb' },
  inkDark: { primary: '#f4f5f7', secondary: '#a4acbb', muted: '#79818f', grid: '#23262d', baseline: '#2b2e35' },
};

Chart.defaults.font.family = "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";

const ink = (isDark) => (isDark ? PALETTE.inkDark : PALETTE.ink);
const categorical = (isDark) => (isDark ? PALETTE.categoricalDark : PALETTE.categorical);

function mergeScale(base, override = {}) {
  const merged = { ...base, ...override };
  merged.ticks = { ...(base.ticks || {}), ...(override.ticks || {}) };
  return merged;
}

function baseScales(isDark, opts = {}) {
  const I = ink(isDark);
  return {
    x: mergeScale({
      grid: { color: I.grid, drawTicks: false },
      ticks: { color: I.muted, font: { size: 10 } },
      border: { color: I.baseline },
    }, opts.x),
    y: mergeScale({
      grid: { display: false },
      ticks: { color: I.secondary, font: { size: 10.5 } },
      border: { display: false },
    }, opts.y),
  };
}

const tooltipStyle = (isDark) => ({
  backgroundColor: isDark ? '#2b2e35' : '#101828',
  padding: 9,
  cornerRadius: 9,
  titleFont: { size: 11 },
  bodyFont: { size: 11 },
});

export function countBy(rows, key, limit) {
  const counts = {};
  rows.forEach((r) => {
    const v = optionLabel(r[key]);
    counts[v] = (counts[v] || 0) + 1;
  });
  const arr = Object.keys(counts).map((k) => ({ label: k, value: counts[k] }));
  arr.sort((a, b) => b.value - a.value);
  if (limit && arr.length > limit) {
    const head = arr.slice(0, limit - 1);
    const restTotal = arr.slice(limit - 1).reduce((s, x) => s + x.value, 0);
    head.push({ label: 'Other', value: restTotal });
    return head;
  }
  return arr;
}

export function otherBucket(rows, key, limit) {
  const all = countBy(rows, key);
  if (!limit || all.length <= limit) {
    return { total: all.length, hidden: 0, hiddenTotal: 0 };
  }
  const tail = all.slice(limit - 1);
  return {
    total: all.length,
    hidden: tail.length,
    hiddenTotal: tail.reduce((s, x) => s + x.value, 0),
  };
}

// Numbers written upright above bars (reading bottom to top): the font, the
// gap between bar and number, and the room a chart needs above its tallest
// bar for that bar's number.
const UPRIGHT_LABEL_FONT = "600 10px 'Inter', system-ui, sans-serif";
const UPRIGHT_LABEL_GAP = 4;

let measureCtx;
function textWidth(text, font) {
  if (typeof document === 'undefined') return text.length * 6;
  measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * 6;
  measureCtx.font = font;
  return Math.ceil(measureCtx.measureText(text).width);
}

const uprightRoom = (text) => textWidth(text, UPRIGHT_LABEL_FONT) + UPRIGHT_LABEL_GAP + 4;

function drawUpright(ctx, text, x, y) {
  ctx.save();
  ctx.translate(x, y - UPRIGHT_LABEL_GAP);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function barEndLabelPlugin(I) {
  return {
    id: 'barEndLabel',
    afterDatasetsDraw(chart) {
      const { ctx } = chart;
      ctx.save();
      ctx.font = "600 10.5px 'Inter', system-ui, sans-serif";
      ctx.fillStyle = I.primary;
      ctx.textBaseline = 'middle';
      chart.getDatasetMeta(0).data.forEach((bar, i) => {
        ctx.fillText(chart.data.datasets[0].data[i], bar.x + 6, bar.y);
      });
      ctx.restore();
    },
  };
}

function barTopLabelPlugin(I) {
  return {
    id: 'barTopLabel',
    afterDatasetsDraw(chart) {
      const { ctx } = chart;
      ctx.save();
      ctx.font = "600 10.5px 'Inter', system-ui, sans-serif";
      ctx.fillStyle = I.primary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      chart.getDatasetMeta(0).data.forEach((bar, i) => {
        ctx.fillText(chart.data.datasets[0].data[i], bar.x, bar.y - 4);
      });
      ctx.restore();
    },
  };
}

export const CLICK_HINT = 'Click to see them in the Report';

/* Makes a chart's bars / points open the records behind them. `onPoint`
   gets (index, datasetIndex or null); `canClick(index)` says whether there is
   anything behind a point (a zero bar is not clickable). */
function clickable(config, onPoint, canClick = () => true, { perDataset = false } = {}) {
  if (!onPoint) return config;
  const pick = (event, elements, chart) => {
    if (perDataset && chart) {
      const exact = chart.getElementsAtEventForMode(event, 'point', { intersect: true }, false)[0];
      if (exact) return { index: exact.index, dataset: exact.datasetIndex };
    }
    const hit = elements[0];
    return hit ? { index: hit.index, dataset: perDataset ? null : hit.datasetIndex } : null;
  };
  const options = config.options;
  options.onClick = (event, elements, chart) => {
    const hit = pick(event, elements, chart);
    if (hit && canClick(hit.index)) onPoint(hit.index, hit.dataset);
  };
  options.onHover = (event, elements) => {
    const target = event?.native?.target;
    if (target) target.style.cursor = elements[0] && canClick(elements[0].index) ? 'pointer' : 'default';
  };
  const tooltip = options.plugins.tooltip || {};
  const ownFooter = tooltip.callbacks?.footer;
  options.plugins.tooltip = {
    ...tooltip,
    callbacks: {
      ...(tooltip.callbacks || {}),
      footer: (items) => [
        ...(ownFooter ? [].concat(ownFooter(items) || []) : []),
        ...(items[0] && canClick(items[0].dataIndex) ? [CLICK_HINT] : []),
      ],
    },
  };
  return config;
}

// A bar of a "by field" chart was clicked: onSelect(label, shownLabels) --
// "Other" stands for every value not shown on its own.
function clickableBars(config, data, onSelect) {
  const shown = data.map((d) => d.label).filter((l) => l !== 'Other');
  return clickable(config, onSelect && ((i) => onSelect(data[i].label, shown)), (i) => data[i]?.value > 0);
}

export function buildSeqBar(rows, key, limit, isDark, onSelect) {
  const data = countBy(rows, key, limit || 6);
  return clickableBars(seqBarConfig(data, isDark, COMPACT_LABEL_CHARS), data, onSelect);
}

const COMPACT_LABEL_CHARS = 15;

function shortLabel(label, max) {
  const text = String(label ?? '');
  return max && text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export function buildBreakdownBar(rows, key, isDark, onSelect) {
  const data = countBy(rows, key);
  return clickableBars(seqBarConfig(data, isDark), data, onSelect);
}

function seqBarConfig(data, isDark, maxLabel) {
  const I = ink(isDark);
  const seq = PALETTE.sequential;
  const hue = seq[seq.length - 2];

  return {
    type: 'bar',
    data: {
      labels: data.map((d) => d.label),
      datasets: [{
        data: data.map((d) => d.value),
        backgroundColor: hue,
        borderRadius: 4,
        barPercentage: 0.72,
        categoryPercentage: 0.82,
      }],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 180 },
      layout: { padding: { right: 30 } },
      plugins: {
        legend: { display: false },
        tooltip: tooltipStyle(isDark),
      },
      scales: baseScales(isDark, {
        x: { beginAtZero: true, ticks: { precision: 0, font: { size: 9.5 } } },
        y: {
          ticks: {
            autoSkip: false,
            font: { size: 10.5 },
            callback(value) { return shortLabel(this.getLabelForValue(value), maxLabel); },
          },
        },
      }),
    },
    plugins: [barEndLabelPlugin(I)],
  };
}

export function buildCatBar(rows, key, isDark, onSelect) {
  const data = countBy(rows, key, 8);
  const colors = categorical(isDark);
  const I = ink(isDark);

  return clickableBars({
    type: 'bar',
    data: {
      labels: data.map((d) => d.label),
      datasets: [{
        data: data.map((d) => d.value),
        backgroundColor: data.map((_, i) => colors[i % colors.length]),
        borderRadius: 4,
        maxBarThickness: 46,
        minBarLength: 3,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 180 },
      layout: { padding: { top: 18 } },
      plugins: {
        legend: { display: false },
        tooltip: tooltipStyle(isDark),
      },
      scales: baseScales(isDark, {
        y: { beginAtZero: true, grid: { color: I.grid, drawTicks: false }, ticks: { precision: 0, font: { size: 9.5 } } },
        x: { ticks: { font: { size: 10 } } },
      }),
    },
    plugins: [barTopLabelPlugin(I)],
  }, data, onSelect);
}

export function buildAgeingBar(summary, isDark, formatYears, onBandClick) {
  const I = ink(isDark);
  const bands = summary.bands;
  const colors = isDark ? PALETTE.ageingDark : PALETTE.ageing;
  const hoverColors = isDark ? PALETTE.ageingDarkHover : PALETTE.ageingHover;
  const bgColors = bands.map((_, i) => colors[i % colors.length]);
  const hoverBgColors = bands.map((_, i) => hoverColors[i % hoverColors.length]);

  return {
    type: 'bar',
    data: {
      labels: bands.map((b) => b.label),
      datasets: [{
        data: bands.map((b) => b.count),
        backgroundColor: bgColors,
        hoverBackgroundColor: hoverBgColors,
        borderRadius: 4,
        maxBarThickness: 56,
        minBarLength: 3,
        categoryPercentage: 0.82,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 180 },
      layout: { padding: { top: 18 } },
      interaction: { mode: 'index', intersect: false },
      onClick: onBandClick ? (_event, elements) => {
        const hit = elements[0];
        if (hit && bands[hit.index]?.count) onBandClick(hit.index);
      } : undefined,
      onHover: onBandClick ? (event, elements) => {
        const target = event?.native?.target;
        if (target) target.style.cursor = elements[0] && bands[elements[0].index]?.count ? 'pointer' : 'default';
      } : undefined,
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipStyle(isDark),
          callbacks: {
            title: (items) => bands[items[0].dataIndex].label,
            footer: (items) => (onBandClick && bands[items[0].dataIndex]?.count
              ? 'Click to see them in the Report' : ''),
            label: (item) => {
              const b = bands[item.dataIndex];
              const pct = (b.share * 100).toLocaleString('en-IN', { maximumFractionDigits: 1 });
              return `${b.count.toLocaleString('en-IN')} items (${pct}% of those with a purchase date)`;
            },
            afterLabel: (item) => {
              const b = bands[item.dataIndex];
              if (!b.count) return '';
              const lines = [`Average age ${formatYears(b.averageYears)}`];
              if (b.poCount) lines.push(`From ${b.poCount.toLocaleString('en-IN')} purchase order${b.poCount === 1 ? '' : 's'}`);
              return lines;
            },
          },
        },
      },
      scales: baseScales(isDark, {
        y: { beginAtZero: true, grid: { color: I.grid, drawTicks: false }, ticks: { precision: 0, font: { size: 9.5 } } },
        x: { ticks: { font: { size: 10 } } },
      }),
    },
    plugins: [barTopLabelPlugin(I)],
  };
}

function stackTotalPlugin(I) {
  return {
    id: 'stackTotal',
    afterDatasetsDraw(chart) {
      const { ctx } = chart;
      const top = chart.getDatasetMeta(chart.data.datasets.length - 1).data;
      ctx.save();
      ctx.font = UPRIGHT_LABEL_FONT;
      ctx.fillStyle = I.primary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      chart.data.labels.forEach((_, i) => {
        const total = chart.data.datasets.reduce((s, ds) => s + (ds.data[i] || 0), 0);
        if (!total || !top[i]) return;
        const y = Math.min(...chart.data.datasets.map((_, d) => chart.getDatasetMeta(d).data[i].y));
        drawUpright(ctx, total.toLocaleString('en-IN'), top[i].x, y);
      });
      ctx.restore();
    },
  };
}

// onSelect(year, 'new' | 'replaced' | null): the segment clicked (null: the
// year's column, outside a segment).
export function buildLifecycleTrend(trend, isDark, onSelect) {
  const I = ink(isDark);
  const [newHue, replacedHue] = categorical(isDark);
  const surface = isDark ? '#121826' : '#ffffff';
  const topRadius = { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 };
  const kinds = ['new', 'replaced'];
  // Room above the tallest column for its upright total.
  const tallest = trend.years.reduce((m, _, i) => Math.max(m, (trend.new[i] || 0) + (trend.replaced[i] || 0)), 0);

  return clickable({
    type: 'bar',
    data: {
      labels: trend.years,
      datasets: [
        {
          label: 'New',
          data: trend.new,
          backgroundColor: newHue,
          maxBarThickness: 34,
          borderRadius: (c) => (trend.replaced[c.dataIndex] ? 0 : topRadius),
          borderSkipped: false,
        },
        {
          label: 'Replaced',
          data: trend.replaced,
          backgroundColor: replacedHue,
          maxBarThickness: 34,
          borderRadius: topRadius,
          borderColor: surface,
          borderWidth: { bottom: 2, top: 0, left: 0, right: 0 },
          borderSkipped: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 180 },
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { top: uprightRoom(tallest.toLocaleString('en-IN')) } },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipStyle(isDark),
          callbacks: {
            title: (items) => `Bought in ${items[0].label}`,
            label: (item) => ` ${item.dataset.label}: ${item.raw.toLocaleString('en-IN')}`,
            footer: (items) => `Total: ${items.reduce((s, it) => s + (it.raw || 0), 0).toLocaleString('en-IN')}`,
          },
        },
      },
      scales: baseScales(isDark, {
        y: { stacked: true, beginAtZero: true, grid: { color: I.grid, drawTicks: false }, ticks: { precision: 0, font: { size: 9.5 } } },
        x: { stacked: true, ticks: { font: { size: 10 } } },
      }),
    },
    plugins: [stackTotalPlugin(I)],
  }, onSelect && ((i, ds) => onSelect(trend.years[i], ds === null || ds === undefined ? null : kinds[ds])),
  (i) => (trend.new[i] || 0) + (trend.replaced[i] || 0) > 0, { perDataset: true });
}

export function lifecycleLegend(isDark) {
  const [newHue, replacedHue] = categorical(isDark);
  return [
    { label: 'New', color: newHue, shape: 'box' },
    { label: 'Replaced', color: replacedHue, shape: 'box' },
  ];
}

function hexToRgba(hex, a) {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${a})`;
}

// onSelect(year): the records whose date falls in that year. `fiscal`: by
// financial year (April to March), labelled "FY 2023-24".
export function buildTrend(rows, dateKey, isDark, onSelect, { fiscal = false } = {}) {
  const counts = {};
  rows.forEach((r) => {
    const d = r[dateKey];
    if (!d) return;
    const start = fiscal ? fiscalStartYear(d) : Number(/^(\d{4})/.exec(String(d))?.[1]) || null;
    if (start === null) return;
    counts[start] = (counts[start] || 0) + 1;
  });
  const starts = Object.keys(counts).map(Number).sort((a, b) => a - b);
  const years = starts.map((y) => (fiscal ? fiscalLabel(y) : String(y)));
  starts.forEach((y, i) => { counts[years[i]] = counts[y]; });
  const I = ink(isDark);
  const lineColor = isDark ? PALETTE.categoricalDark[0] : PALETTE.categorical[0];

  return clickable({
    type: 'line',
    data: {
      labels: years,
      datasets: [{
        data: years.map((y) => counts[y]),
        borderColor: lineColor,
        backgroundColor: hexToRgba(lineColor, 0.14),
        fill: true,
        tension: 0.3,
        pointRadius: 3,
        pointBackgroundColor: lineColor,
        pointBorderColor: isDark ? '#1a1a19' : '#fcfcfb',
        pointBorderWidth: 1.5,
        borderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 180 },
      // A click anywhere in a year's column picks that year (not only on the dot).
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: tooltipStyle(isDark),
      },
      scales: baseScales(isDark, {
        y: { beginAtZero: true, grid: { color: I.grid, drawTicks: false }, ticks: { precision: 0, font: { size: 9.5 } } },
        x: { ticks: { font: { size: 10 } } },
      }),
    },
  }, onSelect && ((i) => onSelect(years[i])), (i) => (counts[years[i]] || 0) > 0);
}

// An amount in rupees, short for an axis or a bar's label: ₹ 1.25 Cr,
// ₹ 4.5 L, ₹ 12 K, ₹ 950.
export function shortRupees(n) {
  const v = Number(n) || 0;
  const trim = (x) => x.toLocaleString('en-IN', { maximumFractionDigits: x < 10 ? 2 : 1 });
  if (Math.abs(v) >= 1e7) return `₹ ${trim(v / 1e7)} Cr`;
  if (Math.abs(v) >= 1e5) return `₹ ${trim(v / 1e5)} L`;
  if (Math.abs(v) >= 1e3) return `₹ ${trim(v / 1e3)} K`;
  return `₹ ${v.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

const fullRupees = (n) => `₹ ${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// Total amount by financial year: `years` = [{ fy, total, count }], in order.
// onSelect(fy): the records whose amount makes up that year's bar. `noun`:
// what is counted, for the tooltip ("assets", "softwares").
export function buildAmountBar(years, isDark, onSelect, { noun = 'records' } = {}) {
  const I = ink(isDark);
  const hue = isDark ? PALETTE.categoricalDark[2] : PALETTE.categorical[2];
  // The amounts are written upright above the bars: room above the tallest
  // bar for its label.
  const tallest = years.reduce((m, y) => Math.max(m, y.total), 0);
  const topRoom = uprightRoom(shortRupees(tallest));
  return clickable({
    type: 'bar',
    data: {
      labels: years.map((y) => y.fy),
      datasets: [{
        data: years.map((y) => y.total),
        backgroundColor: hue,
        borderRadius: { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 },
        borderSkipped: false,
        maxBarThickness: 38,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 180 },
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { top: topRoom } },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...tooltipStyle(isDark),
          callbacks: {
            title: (items) => items[0].label,
            label: (item) => ` ${fullRupees(item.raw)}`,
            afterLabel: (item) => {
              const n = years[item.dataIndex]?.count || 0;
              return ` ${n.toLocaleString('en-IN')} ${n === 1 ? noun.replace(/s$/, '') : noun}`;
            },
          },
        },
      },
      scales: baseScales(isDark, {
        y: {
          beginAtZero: true,
          grid: { color: I.grid, drawTicks: false },
          ticks: { font: { size: 9.5 }, precision: 0, callback: (v) => shortRupees(v) },
        },
        x: { ticks: { font: { size: 10 } } },
      }),
    },
    plugins: [{
      id: 'amountTopLabel',
      afterDatasetsDraw(chart) {
        const { ctx } = chart;
        ctx.save();
        ctx.font = UPRIGHT_LABEL_FONT;
        ctx.fillStyle = I.primary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        chart.getDatasetMeta(0).data.forEach((bar, i) => {
          drawUpright(ctx, shortRupees(chart.data.datasets[0].data[i]), bar.x, bar.y);
        });
        ctx.restore();
      },
    }],
  }, onSelect && ((i) => onSelect(years[i].fy)), (i) => (years[i]?.count || 0) > 0);
}

export function statusColor(status, statusOptions, isDark) {
  const palette = categorical(isDark);
  const idx = statusOptions.indexOf(status);
  return palette[(idx >= 0 ? idx : 0) % palette.length];
}

export { Chart };
