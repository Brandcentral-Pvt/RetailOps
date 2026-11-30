import React from 'react';
import { Skeleton, Button } from 'antd';
import { ExclamationCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import styles from './SellerWorkspaceChrome.module.css';

const MARKETPLACES = {
  'amazon.in': { label: 'Amazon.in', color: '#1976D2' },
  ajio: { label: 'Ajio', color: '#7C3AED' },
  myntra: { label: 'Myntra', color: '#D97706' },
};
const count = value => Number(value || 0).toLocaleString('en-IN');

// Presentation only: every population and freshness count comes from SQL.
export default function SellerLandscape({ data, loading, error, onRetry }) {
  if (error) {
    return (
      <section data-testid="seller-landscape" role="alert" className={styles.insightsError}>
        <ExclamationCircleOutlined aria-hidden="true" />
        <div><strong>Seller statistics could not be loaded.</strong><p>Retry to reload marketplace and sync statistics.</p></div>
        <Button aria-label="Retry statistics" icon={<ReloadOutlined aria-hidden="true" />} onClick={onRetry}>Retry statistics</Button>
      </section>
    );
  }
  if (!data) {
    return (
      <section data-testid="seller-landscape" aria-busy={loading} aria-label="Seller overview" className={styles.insightsPlaceholder}>
        {loading ? <Skeleton active paragraph={{ rows: 2 }} title={{ width: '25%' }} /> : <p>Seller statistics are unavailable.</p>}
      </section>
    );
  }
  if (data.totalStores === 0) {
    return (
      <section data-testid="seller-landscape" aria-busy={loading} className={styles.insightsEmpty}>
        <strong>No storefronts match your current filters.</strong>
        <p>Adjust the filters to see seller distribution and sync activity.</p>
      </section>
    );
  }

  const freshness = [
    { label: 'Last 24h', value: data.freshness.within24Hours, color: '#2E7D32' },
    { label: '24h to 7d', value: data.freshness.oneToSevenDays, color: '#D97706' },
    { label: 'Older than 7d', value: data.freshness.olderThanSevenDays, color: '#64748B' },
    { label: 'Never synced', value: data.freshness.neverSynced, color: '#94A3B8' },
    { label: 'Future dated', value: data.freshness.futureDated, color: '#B45309' },
  ];

  return (
    <section data-testid="seller-landscape" aria-label="Seller overview" aria-busy={loading} className={styles.insights}>
      <div className={styles.insightsHeader}>
        <div className={styles.insightsHeading}>
          <h2>Seller overview</h2>
          <span>{count(data.totalStores)} storefront{data.totalStores === 1 ? '' : 's'}</span>
        </div>
        {loading
          ? <span className={styles.asOf} role="status">Updating statistics...</span>
          : data.asOf && <span className={styles.asOf} title="Freshness uses the database business clock">As of {data.asOf.replace('T', ' ').slice(0, 16)} business time</span>}
      </div>
      <div className={styles.insightGrid}>
        <div className={styles.insightPanel}>
          <h3>Marketplace mix</h3>
          <div className={styles.marketDistribution} aria-hidden="true">
            {data.marketplaceBreakdown.map(marketplace => (
              <span key={marketplace.marketplace} style={{ width: `${marketplace.stores / data.totalStores * 100}%`, background: MARKETPLACES[marketplace.marketplace]?.color || '#94A3B8' }} />
            ))}
          </div>
          <ul className={styles.marketList}>
            {data.marketplaceBreakdown.map(marketplace => (
              <li key={marketplace.marketplace}>
                <span className={styles.marketLabel}>
                  <span className={styles.marketDot} style={{ background: MARKETPLACES[marketplace.marketplace]?.color || '#94A3B8' }} aria-hidden="true" />
                  {MARKETPLACES[marketplace.marketplace]?.label || (marketplace.marketplace === 'unknown' ? 'Unspecified' : marketplace.marketplace)}
                </span>
                <span className={styles.marketCount}><strong>{count(marketplace.stores)}</strong><span>{Math.round(marketplace.stores / data.totalStores * 100)}%</span></span>
              </li>
            ))}
          </ul>
        </div>
        <div className={styles.insightPanel}>
          <h3>Catalog size</h3>
          <strong className={styles.catalogCount}>{count(data.totalAsins)}</strong>
          <span className={styles.catalogCaption}>ASIN records across these sellers</span>
          <dl className={styles.catalogMetrics}>
            <div><dt>Active ASINs</dt><dd>{count(data.activeAsins)}</dd></div>
            <div><dt>Average per seller</dt><dd>{count(Math.round(data.totalAsins / data.totalStores))}</dd></div>
          </dl>
        </div>
        <div className={`${styles.insightPanel} ${styles.freshnessPanel}`}>
          <h3>Last recorded sync</h3>
          <ul className={styles.freshnessList}>
            {freshness.map(item => (
              <li key={item.label}>
                <span>{item.label}</span>
                <span className={styles.freshnessTrack} aria-hidden="true"><span style={{ width: `${item.value / data.totalStores * 100}%`, background: item.color }} /></span>
                <strong>{count(item.value)}</strong>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
