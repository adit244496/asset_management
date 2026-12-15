import { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize, Maximize2, X } from 'lucide-react';
import { Chart } from '../lib/charts';
import './ChartCard.css';

const ROW_HEIGHT = 21;
const AXIS_BAND = 34;
const MIN_PLOT = 160;

function useChart(ref, config) {
  useEffect(() => {
    if (!ref.current || !config) return undefined;
    const chart = new Chart(ref.current, config);
    return () => chart.destroy();
  }, [ref, config]);
}

const BreakdownModal = ({ title, breakdown, onClose }) => {
  const canvasRef = useRef(null);
  const config = useMemo(() => breakdown.buildConfig(), [breakdown]);
  useChart(canvasRef, config);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const height = Math.max(MIN_PLOT, breakdown.total * ROW_HEIGHT) + AXIS_BAND;

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal chart-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            <div className="chart-modal-sub">
              All {breakdown.total.toLocaleString('en-IN')} {breakdown.noun}
              {breakdown.hidden > 0 && (
                <>
                  {' — '}
                  {breakdown.hidden.toLocaleString('en-IN')} of them were grouped as
                  {' '}<strong>Other</strong> ({breakdown.hiddenTotal.toLocaleString('en-IN')}
                  {' '}between them)
                </>
              )}
            </div>
          </div>
          <button type="button" className="modal-close" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="chart-modal-plot" style={{ height: `${height}px` }}>
            <canvas ref={canvasRef} />
          </div>
        </div>
      </div>
    </div>
  );
};

// Chart.js writes into the config it is given, so a second chart of the same
// config (the full-screen view) gets its own copy: plain objects and arrays
// copied, functions and everything else shared.
function copyConfig(value) {
  if (Array.isArray(value)) return value.map(copyConfig);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copyConfig(v)]));
  }
  return value;
}

const ChartLegend = ({ legend }) => (
  <ul className="chart-legend">
    {legend.map((item) => (
      <li key={item.label}>
        <span
          className={`chart-legend-swatch${item.shape === 'box' ? ' is-box' : ''}`}
          style={{ background: item.color }}
          aria-hidden="true"
        />
        {item.label}
      </li>
    ))}
  </ul>
);

const ChartHeadline = ({ headline }) => (
  <div className="chart-headline">
    <span className="chart-headline-value">{headline.value}</span>
    <span className="chart-headline-label">{headline.label}</span>
  </div>
);

// The chart filling the screen (Escape or the cross closes it).
const FullscreenModal = ({
  title, config, headline, note, legend, onClose,
}) => {
  const canvasRef = useRef(null);
  const copy = useMemo(() => copyConfig(config), [config]);
  useChart(canvasRef, copy);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-overlay chart-fullscreen-overlay" onMouseDown={onClose}>
      <div className="modal chart-fullscreen" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head chart-fullscreen-head">
          <div>
            <h2>{title}</h2>
            {note && <div className="chart-modal-sub">{note}</div>}
          </div>
          <div className="chart-fullscreen-tools">
            {legend && <ChartLegend legend={legend} />}
            {headline && <ChartHeadline headline={headline} />}
            <button type="button" className="modal-close" onClick={onClose} title="Close (Esc)">
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="chart-fullscreen-plot">
          <canvas ref={canvasRef} />
        </div>
      </div>
    </div>
  );
};

// `actions`: controls on the note's line (e.g. a toggle); `empty`: a message
// shown instead of the chart (nothing to plot).
const ChartCard = ({
  title, config, breakdown, headline, note, legend, actions, empty, className = '',
}) => {
  const canvasRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  useChart(canvasRef, config);

  const canExpand = Boolean(breakdown?.hidden);
  const canFullscreen = Boolean(config) && !empty;

  return (
    <div className={`chart-card ${className}`.trim()}>
      <div className="chart-card-head">
        <h2>{title}</h2>
        {legend && <ChartLegend legend={legend} />}
        {headline && <ChartHeadline headline={headline} />}
        {canExpand && (
          <button
            type="button"
            className="chart-expand"
            onClick={() => setOpen(true)}
            title={`Show all ${breakdown.total} ${breakdown.noun} — `
              + `${breakdown.hidden} are grouped as Other`}
          >
            <Maximize2 size={13} />
            <span>+{breakdown.hidden} in Other</span>
          </button>
        )}
        {canFullscreen && (
          <button
            type="button"
            className="chart-fullscreen-btn"
            onClick={() => setFullscreen(true)}
            title="View full screen"
            aria-label={`View ${title} full screen`}
          >
            <Maximize size={13} />
          </button>
        )}
      </div>
      {actions ? (
        <div className="chart-sub">
          <div className="chart-note">{note}</div>
          {actions}
        </div>
      ) : (note && <div className="chart-note">{note}</div>)}

      <div className="chart-canvas-wrap">
        {empty ? <div className="chart-empty">{empty}</div> : <canvas ref={canvasRef} />}
      </div>

      {open && (
        <BreakdownModal title={title} breakdown={breakdown} onClose={() => setOpen(false)} />
      )}
      {fullscreen && (
        <FullscreenModal
          title={title}
          config={config}
          headline={headline}
          note={note}
          legend={legend}
          onClose={() => setFullscreen(false)}
        />
      )}
    </div>
  );
};

export default ChartCard;
