import React from 'react';

const SKELETON_CELLS = Array.from({ length: 8 });
const SKELETON_ROWS = Array.from({ length: 7 });

export default function AsinManagerSkeleton() {
  return (
    <div className="asin-manager-skeleton" role="status" aria-label="Loading ASIN Manager">
      <div className="asin-manager-skeleton__header">
        <div className="asin-skeleton-block asin-skeleton-block--eyebrow" />
        <div className="asin-skeleton-block asin-skeleton-block--title" />
        <div className="asin-skeleton-block asin-skeleton-block--description" />
        <div className="asin-manager-skeleton__scope">
          {Array.from({ length: 5 }).map((_, index) => (
            <div key={index} className="asin-skeleton-block asin-skeleton-block--scope" />
          ))}
        </div>
      </div>
      <div className="asin-manager-skeleton__summary">
        {Array.from({ length: 6 }).map((_, index) => (
          <div key={index} className="asin-skeleton-card">
            <div className="asin-skeleton-block asin-skeleton-block--label" />
            <div className="asin-skeleton-block asin-skeleton-block--value" />
            <div className="asin-skeleton-block asin-skeleton-block--sub" />
          </div>
        ))}
      </div>
      <div className="asin-manager-skeleton__table">
        <div className="asin-manager-skeleton__toolbar">
          <div className="asin-skeleton-block asin-skeleton-block--toolbar-wide" />
          <div className="asin-skeleton-block asin-skeleton-block--toolbar" />
          <div className="asin-skeleton-block asin-skeleton-block--toolbar" />
          <div className="asin-skeleton-block asin-skeleton-block--toolbar" />
        </div>
        <div className="asin-manager-skeleton__row asin-manager-skeleton__row--head">
          {SKELETON_CELLS.map((_, index) => <div key={index} className="asin-skeleton-block asin-skeleton-block--cell" />)}
        </div>
        {SKELETON_ROWS.map((_, row) => (
          <div key={row} className="asin-manager-skeleton__row">
            {SKELETON_CELLS.map((__, cell) => (
              <div key={cell} className="asin-skeleton-block asin-skeleton-block--cell" />
            ))}
          </div>
        ))}
      </div>
      <span className="visually-hidden">Loading catalog records and table controls.</span>
    </div>
  );
}
