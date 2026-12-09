import { formatIfDate } from '../lib/dates';
import { columnsFor, groupsFor } from '../lib/schema';
import { useAssets } from '../context/AssetsContext';
import { NOT_RECORDED, isNotRecorded } from '../lib/notRecorded';
import { WARRANTY_LABELS, daysUntilExpiry, licenceExpired, warrantyState } from '../lib/warranty';
import { usePriceAccess } from '../lib/serialAccess';
import SecretSerial from './SecretSerial';
import StatusBadge from './StatusBadge';
import './AssetDetail.css';

function warrantyNote(asset) {
  const state = warrantyState(asset);
  const days = daysUntilExpiry(asset);
  if (state === 'unknown') return { tone: 'muted', text: WARRANTY_LABELS.unknown };
  if (days < 0) {
    return { tone: 'bad', text: `Out of warranty — ended ${Math.abs(days)} day(s) ago` };
  }
  if (state === 'soon') return { tone: 'warn', text: `Warranty ends in ${days} day(s)` };
  return { tone: 'good', text: `In warranty — ${days} day(s) left` };
}

function renewalNote(asset) {
  const days = daysUntilExpiry(asset);
  if (days === null || days === undefined || Number.isNaN(days)) {
    return { tone: 'muted', text: 'No renewal date recorded' };
  }
  if (days < 0) return { tone: 'bad', text: `Renewal overdue — ${Math.abs(days)} day(s) ago` };
  if (days === 0) return { tone: 'warn', text: 'Renews today' };
  return { tone: days <= 30 ? 'warn' : 'good', text: `Renews in ${days} day(s)` };
}

const RUPEES = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
function showValue(asset, key) {
  if ((key === 'price' || key === 'totalPrice') && asset[key] !== '' && Number.isFinite(Number(asset[key]))) {
    return `₹ ${RUPEES.format(Number(asset[key]))}`;
  }
  return formatIfDate(asset[key]);
}

const AssetDetail = ({ asset, omit = [] }) => {
  const { register } = useAssets();
  // An asset's Price is shown only to the users given access (columnsFor
  // leaves it out for everyone else); this re-draws once that is known.
  usePriceAccess();
  if (!asset) return null;
  const reg = asset.register || register;
  const software = reg === 'software';
  const warranty = software ? renewalNote(asset) : warrantyNote(asset);
  const hidden = new Set(omit);
  // A software is Active until its Renewal Date has passed, then Expired (and
  // it can no longer be edited -- see warranty.editLockedAsExpired).
  const expired = software && licenceExpired(asset);

  return (
    <div className={`asset-detail${expired ? ' is-expired' : ''}`}>
      <div className="asset-detail-head">
        <div className="asset-detail-identity">
          <div className="asset-detail-id">{asset.assetId}</div>
          <h2>{asset.assetTag || asset.model}</h2>
        </div>
        <div className="asset-detail-badges">
          {software ? (
            <span className={`licence-state ${expired ? 'is-expired' : 'is-active'}`}
              title={expired ? 'Its Renewal Date has passed' : 'Its Renewal Date has not passed'}>
              <span className="licence-state-dot" />
              {expired ? 'EXPIRED' : 'ACTIVE'}
            </span>
          ) : (
            <StatusBadge status={asset.status} />
          )}
          {asset.isDeleted && <span className="pill pill-bad">Deleted</span>}
          <span className={`pill pill-${warranty.tone}`}>{warranty.text}</span>
        </div>
      </div>

      {groupsFor(reg).map((group) => {
        const cols = columnsFor(reg)
          .filter((c) => c.group === group.key && !hidden.has(c.key));
        if (!cols.length) return null;
        return (
          <div className="asset-detail-group" key={group.key}>
            <h3>{group.label}</h3>
            <dl className="asset-detail-grid">
              {cols.map((col) => (
                <div className="asset-detail-field" key={col.key}>
                  <dt>{col.label}</dt>
                  <dd>
                    {col.key === 'status'
                      ? <StatusBadge status={asset.status} record={asset} register={reg} />
                      : (isNotRecorded(asset[col.key])
                        ? <span className="asset-detail-empty">{NOT_RECORDED}</span>
                        : (col.key === 'srl' || col.key === 'windowsKey' || (col.key === 'price' && col.secretFor?.includes(reg))
                          ? <SecretSerial record={{ ...asset, register: reg }} className="" field={col.key} />
                          : showValue(asset, col.key)))}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}

      <div className="asset-detail-group">
        <h3>Record</h3>
        <dl className="asset-detail-grid">
          {!software && (
            <div className="asset-detail-field">
              <dt>Service tag</dt>
              <dd>{asset.serviceTag || <span className="asset-detail-empty">&mdash;</span>}</dd>
            </div>
          )}
          <div className="asset-detail-field">
            <dt>Added by</dt>
            <dd>{asset.createdBy || <span className="asset-detail-empty">&mdash;</span>}</dd>
          </div>
          <div className="asset-detail-field">
            <dt>Last changed by</dt>
            <dd>{asset.updatedBy || <span className="asset-detail-empty">&mdash;</span>}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
};

export default AssetDetail;
