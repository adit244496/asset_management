import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Printer, QrCode, X } from 'lucide-react';
import api, { errorMessage } from '../api';
import { useAssets } from '../context/AssetsContext';
import { pathOf, registerOf } from '../lib/registers';
import './QrCodesModal.css';

// One page of the sticker roll: width x height, holding LABELS_PER_PAGE
// labels one under the other (QrCodesModal.css sizes them to match).
const LABEL_PAGE = '29mm 90.3mm';
const LABELS_PER_PAGE = 3;

const pagesOf = (list) => {
  const pages = [];
  for (let i = 0; i < list.length; i += LABELS_PER_PAGE) pages.push(list.slice(i, i + LABELS_PER_PAGE));
  return pages;
};

const QrLabelText = ({ item }) => (
  <div className="qr-label-text">
    <span className="qr-label-id">{item.assetId || ''}</span>
    <span className="qr-label-srl">{item.srl || ' '}</span>
  </div>
);

const QrCodesModal = ({ ids, onClose, register = null }) => {
  const { assetQrCodes, meta: shownMeta } = useAssets();
  const meta = register ? registerOf(register) : shownMeta;
  const [items, setItems] = useState(null);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState('');
  const [notFound, setNotFound] = useState(0);

  const fetchCodes = useCallback((list) => (register
    ? api.post(`/${pathOf(register)}/qr`, { ids: list }).then((res) => res.data)
    : assetQrCodes(list)), [register, assetQrCodes]);

  useEffect(() => {
    let live = true;
    fetchCodes(ids)
      .then((res) => {
        if (!live) return;
        setItems(res.items || []);
        setNotFound(res.notFound || 0);
      })
      .catch((err) => {
        if (live) setError(errorMessage(err, 'Could not build the QR codes.'));
      });
    return () => { live = false; };
  }, [ids, fetchCodes]);

  const total = items?.length || 0;
  const current = items?.[index] || null;

  // Printed three labels to a page of the sticker roll (29 x 90.3 mm), one
  // under the other. `toPrint`: all of them, or just one.
  const [toPrint, setToPrint] = useState(null);
  const printLabels = async (list) => {
    setToPrint(list);
    await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
    // The label page size only while these print -- added last, so it wins
    // over the other printouts' page rules, and taken away after.
    const pageSize = document.createElement('style');
    pageSize.textContent = `@page { size: ${LABEL_PAGE}; margin: 0; }`;
    document.head.appendChild(pageSize);
    const done = () => {
      document.body.classList.remove('qr-printing');
      pageSize.remove();
      setToPrint(null);
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    document.body.classList.add('qr-printing');
    window.print();
  };

  const step = useCallback((delta) => {
    setIndex((i) => Math.min(Math.max(i + delta, 0), Math.max(total - 1, 0)));
  }, [total]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') step(1);
      if (e.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, step]);

  return (
    <div className="modal-overlay qr-overlay">
      <div className="modal qr-modal">
        <div className="modal-head">
          <h2><QrCode size={16} /> {meta.label.replace(/s$/, '')} QR labels</h2>
          <button type="button" className="modal-close" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          {error && <div className="banner banner-error">{error}</div>}
          {notFound > 0 && (
            <div className="banner banner-warning">
              {notFound} selected {meta.one}(s) are no longer in the register and have no label.
            </div>
          )}

          {!items && !error && <div className="qr-loading">Building codes&hellip;</div>}

          {current && (
            <>
              <div className="qr-counter">
                Label <strong>{index + 1}</strong> of {total}
              </div>

              <div className="qr-label qr-label-preview">
                <img className="qr-image" src={current.svg} alt={`QR code for ${current.assetId}`} />
                <QrLabelText item={current} />
              </div>

              <div className="qr-caption">
                <span className="qr-caption-name">{current.model || current.assetTag}</span>
                {current.serviceTag && <span className="qr-caption-line">Tag {current.serviceTag}</span>}
              </div>

              <details className="qr-payload">
                <summary>What this code says when scanned</summary>
                <pre>{current.payload}</pre>
              </details>
            </>
          )}
        </div>

        <div className="modal-foot qr-foot">
          <button type="button" className="btn-secondary" onClick={() => step(-1)}
            disabled={index <= 0}>
            <ChevronLeft size={14} /> Previous
          </button>
          <button type="button" className="btn-secondary" onClick={() => step(1)}
            disabled={index >= total - 1}>
            Next <ChevronRight size={14} />
          </button>
          {total > 1 && (
            <button type="button" className="btn-secondary qr-print" onClick={() => printLabels([current])}
              disabled={!current || Boolean(toPrint)} title="Print only the label shown">
              <Printer size={14} /> Print this label
            </button>
          )}
          <button type="button" className={`btn-primary${total > 1 ? '' : ' qr-print'}`}
            onClick={() => printLabels(items)} disabled={!total || Boolean(toPrint)}
            title="One label per page">
            <Printer size={14} /> {total > 1 ? `Print all ${total}` : 'Print'}
          </button>
        </div>
      </div>

      {toPrint && createPortal(
        <div className="qr-print-sheet" aria-hidden="true">
          {pagesOf(toPrint).map((page) => (
            <div className="qr-print-page" key={page[0].assetPk}>
              {page.map((it) => (
                <div className="qr-label" key={it.assetPk}>
                  <img className="qr-image" src={it.svg} alt="" />
                  <QrLabelText item={it} />
                </div>
              ))}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
};

export default QrCodesModal;
