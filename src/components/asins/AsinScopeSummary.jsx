import React from 'react';
import { CheckCircle2, Filter, Globe2, Layers3, Search, Store } from 'lucide-react';
import AppliedFilterBadges from './AppliedFilterBadges';

export default function AsinScopeSummary({
  marketplaceLabel,
  sellerLabel,
  viewLabel,
  resultCount,
  appliedFilters,
  appliedSearchQuery,
  selectedSeller,
  sellerName,
  selectedCount = 0,
  stagedFilterCount = 0,
  hasStagedSearch = false,
  onClearFilter,
  onClearTag,
  onClearSearch,
  onClearSeller,
  onClearAll,
  onOpenFilters
}) {
  const hasAppliedScope = Boolean(
    selectedSeller || appliedSearchQuery || Object.values(appliedFilters || {}).some(value =>
      value !== '' && (!Array.isArray(value) || value.length > 0)
    )
  );
  const hasStagedChanges = stagedFilterCount > 0 || hasStagedSearch;

  return (
    <section className="asin-scope-summary" aria-label="Applied ASIN scope">
      <div className="asin-scope-summary__heading">
        <div className="asin-scope-summary__title-group">
          <span className="asin-scope-summary__eyebrow">RESULTS IN SCOPE</span>
          <span className="asin-scope-summary__description">
            {viewLabel} matching the applied marketplace, seller, search and filter scope
          </span>
        </div>
        <div className="asin-scope-summary__totals" aria-live="polite">
          <strong>{Number(resultCount || 0).toLocaleString()}</strong>
          <span>matching records</span>
        </div>
      </div>

      <div className="asin-scope-summary__context">
        <span className="asin-scope-summary__context-item">
          <Globe2 size={13} aria-hidden="true" />
          <span>Marketplace</span>
          <strong>{marketplaceLabel}</strong>
        </span>
        <span className="asin-scope-summary__context-item">
          <Layers3 size={13} aria-hidden="true" />
          <span>View</span>
          <strong>{viewLabel}</strong>
        </span>
        <span className="asin-scope-summary__context-item">
          <Store size={13} aria-hidden="true" />
          <span>Seller</span>
          <strong title={sellerLabel}>{sellerLabel}</strong>
        </span>
        <span className="asin-scope-summary__context-item">
          <Filter size={13} aria-hidden="true" />
          <span>Filters</span>
          <strong>{hasAppliedScope ? 'Applied' : 'None'}</strong>
        </span>
        {appliedSearchQuery && (
          <span className="asin-scope-summary__context-item asin-scope-summary__context-item--active">
            <Search size={13} aria-hidden="true" />
            <span>Search</span>
            <strong title={appliedSearchQuery}>“{appliedSearchQuery}”</strong>
          </span>
        )}
        {selectedCount > 0 && (
          <span className="asin-scope-summary__context-item asin-scope-summary__context-item--selected">
            <CheckCircle2 size={13} aria-hidden="true" />
            <span>{selectedCount} selected on this page</span>
          </span>
        )}
      </div>

      <div className="asin-scope-summary__applied">
        <div className="asin-scope-summary__applied-label">
          <span>Applied scope</span>
          {hasStagedChanges && (
            <span className="asin-scope-summary__staged" role="status">
              {stagedFilterCount + (hasStagedSearch ? 1 : 0)} staged change{stagedFilterCount + (hasStagedSearch ? 1 : 0) === 1 ? '' : 's'} · apply to update results
            </span>
          )}
        </div>
        {hasAppliedScope ? (
          <AppliedFilterBadges
            appliedFilters={appliedFilters}
            appliedSearchQuery={appliedSearchQuery}
            selectedSeller={selectedSeller}
            sellerName={sellerName}
            onClearFilter={onClearFilter}
            onClearTag={onClearTag}
            onClearSearch={onClearSearch}
            onClearSeller={onClearSeller}
          />
        ) : (
          <span className="asin-scope-summary__none">No field filters or search applied.</span>
        )}
        <div className="asin-scope-summary__actions">
          <button type="button" className="asin-scope-summary__filter-button" onClick={onOpenFilters}>
            <Filter size={13} aria-hidden="true" />
            {hasStagedChanges ? 'Review filters' : 'Open filters'}
          </button>
          {hasAppliedScope && (
            <button type="button" className="asin-scope-summary__clear" onClick={onClearAll}>
              Clear filters
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
