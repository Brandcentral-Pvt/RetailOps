import React from 'react';
import { AlertTriangle, RefreshCw, Tag as TagIcon, Zap } from 'lucide-react';

export default function AsinSelectionBar({
  selectedCount,
  canManage,
  onOpenTags,
  onMarkDispute,
  onResolveDispute,
  onRefreshCatalog,
  refreshing,
  onLiveSync,
  liveSyncing,
  onClear
}) {
  if (!selectedCount) return null;

  return (
    <div className="asin-selection-bar" role="status" aria-live="polite">
      <div className="asin-selection-bar__count">
        <span className="asin-selection-bar__badge">{selectedCount}</span>
        <span>ASINs selected on this page</span>
      </div>
      <div className="asin-selection-bar__actions">
        <button type="button" className="asin-selection-bar__button" onClick={onOpenTags} aria-label={`Tag ${selectedCount} selected ASINs`}>
          <TagIcon size={12} aria-hidden="true" /> Tag
        </button>
        {canManage && (
          <>
            <button type="button" className="asin-selection-bar__button asin-selection-bar__button--warning" onClick={onMarkDispute} aria-label={`Mark ${selectedCount} selected ASINs as price dispute`}>
              <AlertTriangle size={12} aria-hidden="true" /> Mark dispute
            </button>
            <button type="button" className="asin-selection-bar__button asin-selection-bar__button--success" onClick={onResolveDispute} aria-label={`Resolve price dispute for ${selectedCount} selected ASINs`}>
              <RefreshCw size={12} aria-hidden="true" /> Resolve dispute
            </button>
          </>
        )}
        <button type="button" className="asin-selection-bar__button" onClick={onRefreshCatalog} disabled={refreshing} aria-label={`Refresh catalog data for ${selectedCount} selected ASINs`}>
          {refreshing ? <span className="icon-[svg-spinners--eclipse]" aria-hidden="true" /> : <RefreshCw size={12} aria-hidden="true" />} Refresh catalog data
        </button>
        <button type="button" className="asin-selection-bar__button asin-selection-bar__button--live" onClick={onLiveSync} disabled={liveSyncing || refreshing} aria-label={`Live marketplace sync for ${selectedCount} selected ASINs`} title="Refresh price, BSR, rating and stock from the Amazon Creators API">
          {liveSyncing ? <span className="icon-[svg-spinners--eclipse]" aria-hidden="true" /> : <Zap size={12} aria-hidden="true" />} Live marketplace sync
        </button>
      </div>
      <button type="button" className="asin-selection-bar__clear" onClick={onClear}>Deselect all</button>
    </div>
  );
}
