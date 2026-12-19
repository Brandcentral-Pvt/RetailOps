import React from 'react';
import { Activity, Clock3, Package, Search, SlidersHorizontal, Store } from 'lucide-react';

function ScopeItem({ icon: Icon, label, value, tone = 'neutral' }) {
  return (
    <div className={`asin-workspace-header__scope-item asin-workspace-header__scope-item--${tone}`}>
      <Icon size={13} aria-hidden="true" />
      <span className="asin-workspace-header__scope-label">{label}</span>
      <strong className="asin-workspace-header__scope-value" title={value}>{value}</strong>
    </div>
  );
}

export default function AsinWorkspaceHeader({
  marketplaceLabel,
  sellerLabel,
  viewLabel,
  resultCount,
  appliedFilterCount,
  appliedSearchQuery,
  loading,
  operationLabel
}) {
  const filterLabel = appliedFilterCount > 0
    ? `${appliedFilterCount} filter${appliedFilterCount === 1 ? '' : 's'}`
    : 'No field filters';
  const statusLabel = operationLabel || (loading ? 'Refreshing catalog' : 'Catalog ready');
  const statusTone = operationLabel || loading ? 'working' : 'ready';

  return (
    <header className="asin-workspace-header" aria-labelledby="asin-manager-title">
      <div className="asin-workspace-header__top">
        <div className="asin-workspace-header__identity">
          <div className="asin-workspace-header__eyebrow">CATALOG / WORKSPACE</div>
          <h1 id="asin-manager-title">
            <Package size={20} aria-hidden="true" />
            ASIN Manager
          </h1>
          <p>Review catalog health, commercial signals and listing freshness in one workspace.</p>
        </div>
        <div className={`asin-workspace-header__status asin-workspace-header__status--${statusTone}`} role="status" aria-live="polite">
          <span className="asin-workspace-header__status-dot" aria-hidden="true" />
          <Activity size={14} aria-hidden="true" />
          <span>{statusLabel}</span>
        </div>
      </div>

      <div className="asin-workspace-header__scope" aria-label="Current ASIN Manager scope">
        <ScopeItem icon={Package} label="Marketplace" value={marketplaceLabel} />
        <ScopeItem icon={Store} label="Seller" value={sellerLabel} />
        <ScopeItem icon={viewLabel === 'Parent groups' ? Package : Activity} label="View" value={viewLabel} />
        <ScopeItem icon={SlidersHorizontal} label="Filters" value={filterLabel} tone={appliedFilterCount ? 'active' : 'neutral'} />
        {appliedSearchQuery && (
          <ScopeItem icon={Search} label="Search" value={`“${appliedSearchQuery}”`} tone="active" />
        )}
        <div className="asin-workspace-header__scope-total">
          <strong>{Number(resultCount || 0).toLocaleString()}</strong>
          <span>{viewLabel === 'Parent groups' ? 'matching parent groups' : 'matching ASINs'}</span>
        </div>
      </div>

      <div className="asin-workspace-header__hint">
        <Clock3 size={13} aria-hidden="true" />
        <span>Scope changes refresh the table and clear page-local selection.</span>
      </div>
    </header>
  );
}
