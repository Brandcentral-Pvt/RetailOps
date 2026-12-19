import React from 'react';
import { AlertTriangle, Star, TrendingDown } from 'lucide-react';

const TRIAGE_FILTERS = [
  {
    key: 'priceDispute',
    value: 'true',
    label: 'Price disputes',
    activeLabel: 'Price disputes active',
    icon: AlertTriangle
  },
  {
    key: 'bsrTrend',
    value: 'Down',
    label: 'Falling BSR',
    activeLabel: 'Falling BSR active',
    icon: TrendingDown
  },
  {
    key: 'ratingTrend',
    value: 'Down',
    label: 'Falling rating',
    activeLabel: 'Falling rating active',
    icon: Star
  }
];

export default function AsinTriageBar({ appliedFilters, onToggle }) {
  return (
    <section className="asin-triage-bar" aria-label="Triage views">
      <div className="asin-triage-bar__heading">
        <span className="asin-triage-bar__eyebrow">TRIAGE VIEWS</span>
        <span className="asin-triage-bar__description">Jump to common catalog issues</span>
      </div>
      <div className="asin-triage-bar__options">
        {TRIAGE_FILTERS.map(({ key, value, label, activeLabel, icon: Icon }) => {
          const active = appliedFilters?.[key] === value;
          return (
            <button
              key={key}
              type="button"
              className={`asin-triage-chip${active ? ' asin-triage-chip--active' : ''}`}
              aria-pressed={active}
              onClick={() => onToggle(key, value)}
            >
              <Icon size={13} aria-hidden="true" />
              <span>{active ? activeLabel : label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
