import React from 'react';
import { ChevronDown, ChevronUp, LineChart, Sparkles } from 'lucide-react';

function SummaryCard({ kpi, index }) {
  const className = `asin-summary-card asin-summary-card--${index}`;
  const content = (
    <>
      <span className="asin-summary-card__top">
        <span className="asin-summary-card__label">{kpi.label}</span>
        <span className="asin-summary-card__icon" aria-hidden="true">
          {kpi.icon || <LineChart size={14} />}
        </span>
      </span>
      <strong className="asin-summary-card__value">{kpi.value}</strong>
      {kpi.sub && <span className="asin-summary-card__sub">{kpi.sub}</span>}
      {kpi.onClick && <span className="asin-summary-card__action"><Sparkles size={11} aria-hidden="true" /> Open details</span>}
    </>
  );

  if (!kpi.onClick) {
    return (
      <div className={className} style={{ '--asin-kpi-accent': kpi.color }}>
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      className={`${className} asin-summary-card--interactive`}
      style={{ '--asin-kpi-accent': kpi.color }}
      onClick={kpi.onClick}
      aria-label={`${kpi.label}: ${kpi.value}. Open details.`}
    >
      {content}
    </button>
  );
}

export default function AsinSummary({ kpis, open, onToggle }) {
  return (
    <section className={`asin-summary${open ? ' asin-summary--open' : ' asin-summary--collapsed'}`} aria-label="Catalog summary">
      <div className="asin-summary__header">
        <div>
          <span className="asin-summary__eyebrow">CATALOG SUMMARY</span>
          <span className="asin-summary__description">Signals for the current seller and marketplace scope</span>
        </div>
        <button
          type="button"
          className="asin-summary__toggle"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls="asin-summary-grid"
        >
          {open ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          <span>{open ? 'Collapse' : 'Expand'} summary</span>
        </button>
      </div>
      {open && (
        <div id="asin-summary-grid" className="asin-summary__grid">
          {kpis.map((kpi, index) => <SummaryCard key={`${kpi.label}-${index}`} kpi={kpi} index={index} />)}
        </div>
      )}
    </section>
  );
}
