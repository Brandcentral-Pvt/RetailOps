import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export default function AsinErrorState({
  message,
  onRetry,
  scopeLabel = 'the current catalog scope',
  hasStaleData = false,
  compact = false
}) {
  return (
    <section className={`asin-error-state${compact ? ' asin-error-state--compact' : ''}`} role="alert">
      <div className="asin-error-state__icon" aria-hidden="true">
        <AlertTriangle size={compact ? 15 : 20} />
      </div>
      <div className="asin-error-state__body">
        <strong>{hasStaleData ? 'Showing last known catalog data' : 'Catalog data could not be loaded'}</strong>
        <p>{message || `We could not refresh ${scopeLabel}.`}</p>
        {hasStaleData && <span className="asin-error-state__stale">The rows may be stale. Retry to request the latest data.</span>}
      </div>
      {onRetry && (
        <button type="button" className="asin-error-state__retry" onClick={onRetry}>
          <RefreshCw size={14} aria-hidden="true" />
          Retry
        </button>
      )}
    </section>
  );
}
