import React from 'react';
import { CheckCircle2, CircleAlert, RefreshCw, XCircle } from 'lucide-react';

const STATUS_COPY = {
  queued: 'Queued',
  running: 'Running',
  partial: 'Partially complete',
  succeeded: 'Complete',
  failed: 'Failed',
  cancelled: 'Cancelled'
};

const KIND_COPY = {
  scrape: 'Catalog refresh',
  liveSync: 'Live marketplace sync',
  repair: 'Data repair'
};

export default function AsinOperationStatus({
  kind = 'scrape',
  status = 'running',
  processed = 0,
  total = 0,
  percentage,
  message,
  compact = false,
  onRetry
}) {
  const safeTotal = Number(total) || 0;
  const safeProcessed = Number(processed) || 0;
  const calculatedPercentage = safeTotal > 0 ? Math.min(100, Math.round((safeProcessed / safeTotal) * 100)) : 0;
  const progress = Number.isFinite(Number(percentage)) ? Number(percentage) : calculatedPercentage;
  const failed = status === 'failed';
  const complete = status === 'succeeded';
  const Icon = failed ? CircleAlert : complete ? CheckCircle2 : status === 'cancelled' ? XCircle : RefreshCw;
  const label = `${KIND_COPY[kind] || 'Catalog operation'} · ${STATUS_COPY[status] || status}`;

  return (
    <div
      className={`asin-operation-status${compact ? ' asin-operation-status--compact' : ''} asin-operation-status--${status}`}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <Icon className="asin-operation-status__icon" size={compact ? 13 : 15} aria-hidden="true" />
      <span className="asin-operation-status__label">{message || KIND_COPY[kind] || 'Catalog operation'}</span>
      {!compact && <span className="asin-operation-status__state">{STATUS_COPY[status] || status}</span>}
      {safeTotal > 0 && (
        <>
          <div className="asin-operation-status__track" aria-hidden="true">
            <div className="asin-operation-status__progress" style={{ width: `${progress}%` }} />
          </div>
          <span className="asin-operation-status__count">{safeProcessed}/{safeTotal}</span>
        </>
      )}
      {onRetry && (failed || status === 'cancelled') && (
        <button type="button" className="asin-operation-status__retry" onClick={onRetry}>Retry</button>
      )}
    </div>
  );
}
