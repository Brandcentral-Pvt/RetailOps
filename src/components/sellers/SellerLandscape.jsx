import React from 'react';
import { Typography, Skeleton, Button } from 'antd';

const { Text } = Typography;

const MP_COLORS = {
  'amazon.in': 'var(--text-brand, #1976D2)',
  'ajio': '#9C27B0',
  'myntra': '#E65100',
};

// The statistics endpoint computes all counts across the authorized population.
// This component only calculates display proportions; it never fetches a sample.
const SellerLandscape = ({ data, loading, error, onRetry }) => {
  if (error) {
    return (
      <div data-testid="seller-landscape" role="alert" style={{ padding: 16, borderRadius: 'var(--radius-lg)', background: '#fff7f5' }}>
        <Text>Seller statistics could not be loaded.</Text>
        <Button type="link" onClick={onRetry}>Retry statistics</Button>
      </div>
    );
  }
  if (!data) {
    return (
      <div data-testid="seller-landscape" aria-busy={loading} style={{ background: '#fff', border: '1px solid var(--border-light, #d9e6e9)', borderRadius: 'var(--radius-lg)', padding: 16 }}>
        {loading ? <Skeleton active paragraph={{ rows: 1 }} title={{ width: '25%' }} /> : <Text type="secondary">Seller statistics are unavailable.</Text>}
      </div>
    );
  }
  const stats = {
    total: data.totalStores,
    totalAsins: data.totalAsins,
    status: { Active: data.activeStores, Paused: data.pausedStores },
    marketplaces: data.marketplaceBreakdown.map(mp => ({
      ...mp, asins: mp.totalAsins, share: data.totalStores ? mp.stores / data.totalStores : 0,
    })),
    avgAsins: data.totalStores ? Math.round(data.totalAsins / data.totalStores) : 0,
    freshness: data.freshness,
  };

  if (stats.total === 0) {
    return (
      <div data-testid="seller-landscape" aria-busy={loading} style={{ background: '#fff', border: '1px solid var(--border-light, #d9e6e9)', borderRadius: 'var(--radius-lg)', padding: 16, textAlign: 'center' }}>
        <Text style={{ color: 'var(--text-muted, #94a3b8)', fontSize: 'var(--font-size-sm)', fontWeight: 600 }}>
          No storefronts match your current filters.
        </Text>
      </div>
    );
  }

  return (
    <div data-testid="seller-landscape" aria-busy={loading} title={data.asOf ? `Counts as of ${data.asOf.replace('T', ' ')} (business time)` : undefined} style={{ background: '#fff', border: '1px solid var(--border-light, #d9e6e9)', borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
      <div style={{ padding: '12px 16px 8px', borderBottom: '1px solid var(--border-light, #d9e6e9)' }}>
        <Text style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--text-secondary, #64748b)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
          Seller Landscape
        </Text>
        <Text style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted, #94a3b8)', marginLeft: 8 }}>
          {stats.total.toLocaleString('en-IN')} storefront{stats.total !== 1 ? 's' : ''}
        </Text>
        {loading && <Text role="status" type="secondary" style={{ marginLeft: 8 }}>Updating statistics...</Text>}
      </div>

      <div style={{ display: 'flex' }}>
        <div style={{ flex: 2, padding: '14px 16px', borderRight: '1px solid var(--border-light, #d9e6e9)' }}>
          <Text style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--text-secondary, #64748b)', letterSpacing: '0.05em', textTransform: 'uppercase', display: 'block', marginBottom: 8 }}>
            Marketplace Mix
          </Text>
          <div style={{ height: 6, borderRadius: 3, overflow: 'hidden', display: 'flex', background: '#ECEFF1', marginBottom: 10 }}>
            {stats.marketplaces.map(mp => (
              <div key={mp.marketplace} title={`${mp.marketplace}: ${mp.stores} stores, ${mp.asins.toLocaleString()} ASINs`}
                style={{ width: `${mp.share * 100}%`, background: MP_COLORS[mp.marketplace] || '#94A3B8', minWidth: mp.stores > 0 ? 2 : 0 }} />
            ))}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {stats.marketplaces.map(mp => (
              <div key={mp.marketplace} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: MP_COLORS[mp.marketplace] || '#94A3B8', flexShrink: 0 }} />
                  <Text style={{ fontSize: 'var(--font-size-xs)', fontWeight: 600, color: 'var(--text-primary, #0f172a)', textTransform: 'uppercase' }}>{mp.marketplace}</Text>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <Text strong style={{ fontSize: 'var(--font-size-xs)' }}>{mp.stores}</Text>
                  <Text style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted, #94a3b8)', marginLeft: 4 }}>
                    {Math.round(mp.share * 100)}%
                  </Text>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div style={{ flex: 1, padding: '14px 16px', borderRight: '1px solid var(--border-light, #d9e6e9)' }}>
          <Text style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--text-secondary, #64748b)', letterSpacing: '0.05em', textTransform: 'uppercase', display: 'block', marginBottom: 8 }}>
            Catalog Size
          </Text>
          <div style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 'var(--font-size-2xl)', fontWeight: 700, color: 'var(--text-primary, #0f172a)', lineHeight: 1 }}>
              {stats.totalAsins.toLocaleString()}
            </div>
            <Text style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted, #94a3b8)' }}>Total ASINs</Text>
          </div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <div style={{ flex: 1, background: 'var(--bg-secondary, #f8fafc)', borderRadius: 'var(--radius-md, 8px)', padding: '6px 8px', border: '1px solid var(--border-light, #d9e6e9)' }}>
              <div style={{ fontSize: 'var(--font-size-sm)', fontWeight: 700, color: 'var(--text-success, #2E7D32)' }}>{stats.status.Active}</div>
              <Text style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted, #94a3b8)' }}>Active</Text>
            </div>
            <div style={{ flex: 1, background: 'var(--bg-secondary, #f8fafc)', borderRadius: 'var(--radius-md, 8px)', padding: '6px 8px', border: '1px solid var(--border-light, #d9e6e9)' }}>
              <div style={{ fontSize: 'var(--font-size-sm)', fontWeight: 700, color: 'var(--text-secondary, #64748b)' }}>{stats.status.Paused}</div>
              <Text style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted, #94a3b8)' }}>Paused</Text>
            </div>
          </div>
          <Text style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted, #94a3b8)' }}>
            Avg. {stats.avgAsins.toLocaleString()} ASINs / store
          </Text>
        </div>

        <div style={{ flex: 1.2, padding: '14px 16px' }}>
          <Text style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700, color: 'var(--text-secondary, #64748b)', letterSpacing: '0.05em', textTransform: 'uppercase', display: 'block', marginBottom: 8 }}>
            Sync Activity
          </Text>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[
              { label: 'Last 24h', count: stats.freshness.within24Hours, color: '#2E7D32' },
              { label: '24h to 7d', count: stats.freshness.oneToSevenDays, color: '#E65100' },
              { label: 'Older than 7d', count: stats.freshness.olderThanSevenDays, color: '#64748b' },
              { label: 'Never synced', count: stats.freshness.neverSynced, color: '#94a3b8' },
              { label: 'Future dated', count: stats.freshness.futureDated, color: '#B45309' },
            ].map((item) => (
              <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: item.color, flexShrink: 0 }} />
                <div style={{ flex: 1, height: 6, borderRadius: 3, background: '#ECEFF1', overflow: 'hidden' }}>
                  <div style={{ width: `${stats.total ? (item.count / stats.total) * 100 : 0}%`, height: '100%', background: item.color, borderRadius: 3 }} />
                </div>
                <Text strong style={{ fontSize: 'var(--font-size-xs)', minWidth: 26, textAlign: 'right' }}>{item.count.toLocaleString('en-IN')}</Text>
                <Text style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted, #94a3b8)', width: 83 }}>{item.label}</Text>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SellerLandscape;
