// pages/AmazonCreatorsTopSellers.tsx
//
// Amazon Creators — Top Sellers by Category
//
// Picks a category, queries the Amazon Creators API (proxied via the
// RetailOps backend) for the top sellers of that category, and shows each
// seller's brand name, sold-by name and seller ID. Results are persisted to
// browser IndexedDB so they survive reloads and work offline.

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Button, Input, Select, Space, Typography, Tag, message, Table,
  Divider, Tooltip
} from 'antd';
import {
  Search, RefreshCw, Database, HardDrive, Loader2, Copy, Cloud, CloudOff
} from 'lucide-react';
import { amazonCreatorsApi } from '../services/amazonCreatorsApi';
import {
  saveTopSellers,
  getTopSellers,
  listCached,
  clearTopSellers,
  clearAllTopSellers,
  type AmazonTopSeller,
  type CachedTopSellers,
} from '../lib/idb';

const { Text, Title } = Typography;
const { Option } = Select;

// ─── Common Amazon.in categories ─────────────────────────────────────────

const COMMON_CATEGORIES = [
  'Electronics',
  'Clothing & Apparel',
  'Home & Kitchen',
  'Sports & Outdoors',
  'Beauty & Personal Care',
  'Books',
  'Toys & Games',
  'Grocery & Gourmet Foods',
  'Automotive',
  'Baby Products',
  'Health & Household',
  'Industrial & Scientific',
  'Patio, Lawn & Garden',
  'Tools & Home Improvement',
  'Pet Supplies',
  'Shoes',
  'Watches',
  'Luggage & Bags',
  'Musical Instruments',
  'Office Products',
];

const MARKETPLACES = [
  { label: 'Amazon.in (India)', value: 'www.amazon.in' },
  { label: 'Amazon.com (US)', value: 'www.amazon.com' },
  { label: 'Amazon.co.uk (UK)', value: 'www.amazon.co.uk' },
];

const COUNTS = [50, 100, 200];
const CUSTOM_OPTION = '__custom__';

// ─── Helpers ─────────────────────────────────────────────────────────────

function fmtDate(iso: string | undefined): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(undefined, {
      day: 'numeric', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function copyToClipboard(text: string): Promise<void> {
  return navigator.clipboard?.writeText(text) ?? Promise.resolve();
}

// ─── Page ────────────────────────────────────────────────────────────────

export default function AmazonCreatorsTopSellers() {
  // ── Input state ──
  const [category, setCategory] = useState('');
  const [isCustom, setIsCustom] = useState(false);
  const [marketplace, setMarketplace] = useState(MARKETPLACES[0].value);
  const [count, setCount] = useState(100);

  // ── UI state ──
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<AmazonTopSeller[]>([]);
  const [source, setSource] = useState<'live' | 'demo' | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string>('');
  const [cacheStatus, setCacheStatus] = useState<'idle' | 'saved' | 'loaded' | 'error'>('idle');
  const [searchText, setSearchText] = useState('');

  // ── Cached categories (IndexedDB) ──
  const [cached, setCached] = useState<CachedTopSellers[]>([]);

  // Load cached results on mount
  useEffect(() => {
    (async () => {
      try {
        const rows = await listCached();
        setCached(rows.slice().sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt)));
      } catch (err) {
        console.warn('[AmazonCreators] failed to list cache:', err);
      }
    })();
  }, []);

  // ── Fetch top sellers ──
  const fetchSellers = useCallback(async () => {
    if (!category.trim()) {
      message.warning('Please enter a category');
      return;
    }
    setLoading(true);
    setCacheStatus('idle');
    try {
      const result = await amazonCreatorsApi.getTopSellersByCategory(
        category.trim(), marketplace, count
      );
      setData(result.sellers);
      setSource(result.source);
      setFetchedAt(result.fetchedAt);

      // Persist to IndexedDB
      try {
        await saveTopSellers(result.category, result.marketplace, result.sellers, result.source);
        const fresh = await listCached();
        setCached(fresh.slice().sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt)));
        setCacheStatus('saved');
        message.success(
          `Top ${result.count} sellers saved to IndexedDB${result.source === 'demo' ? ' (demo fallback)' : ''}`
        );
      } catch (err) {
        console.warn('[AmazonCreators] IndexedDB save failed:', err);
        setCacheStatus('error');
        message.warning('Fetched data but IndexedDB save failed');
      }
    } catch (err) {
      message.error(`Failed to load sellers: ${err instanceof Error ? err.message : err}`);
    } finally {
      setLoading(false);
    }
  }, [category, marketplace, count]);

  // ── Load a cached result ──
  const loadCached = useCallback(async (record: CachedTopSellers) => {
    setLoading(true);
    try {
      setData(record.sellers);
      setSource(record.source as 'live' | 'demo');
      setFetchedAt(record.fetchedAt);
      setCategory(record.category);
      setMarketplace(record.marketplace);
      setIsCustom(!COMMON_CATEGORIES.includes(record.category));
      setCacheStatus('loaded');
      message.info(`Loaded cached result for "${record.category}" from IndexedDB`);
    } finally {
      setLoading(false);
    }
  }, []);

  // ── Filtered data ──
  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return data;
    return data.filter(
      (s) =>
        s.brandName.toLowerCase().includes(q) ||
        s.soldByName.toLowerCase().includes(q) ||
        s.sellerId.toLowerCase().includes(q) ||
        (s.asin || '').toLowerCase().includes(q) ||
        String(s.rank).includes(q)
    );
  }, [data, searchText]);

  const columns = useMemo(() => [
    {
      title: '#',
      dataIndex: 'rank',
      key: 'rank',
      width: 60,
      align: 'center' as const,
      render: (rank: number) => (
        <span style={{ fontWeight: 700, color: '#475569' }}>{rank}</span>
      ),
    },
    {
      title: 'Seller ID',
      dataIndex: 'sellerId',
      key: 'sellerId',
      width: 160,
      render: (sellerId: string) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontWeight: 600, color: '#1e293b', fontSize: 12 }}>
            {sellerId}
          </span>
          <Tooltip title="Copy seller ID">
            <Button
              size="small"
              shape="circle"
              icon={<Copy size={12} />}
              onClick={(e) => {
                e.stopPropagation();
                copyToClipboard(sellerId).then(() => message.success('Copied seller ID'));
              }}
            />
          </Tooltip>
        </div>
      ),
    },
    {
      title: 'Brand Name',
      dataIndex: 'brandName',
      key: 'brandName',
      minWidth: 180,
      render: (brandName: string) => (
        <span style={{ fontWeight: 600, color: '#1e293b' }}>{brandName}</span>
      ),
    },
    {
      title: 'Sold By',
      dataIndex: 'soldByName',
      key: 'soldByName',
      minWidth: 170,
      render: (soldByName: string) => (
        <span style={{ color: '#475569' }}>{soldByName}</span>
      ),
    },
    {
      title: 'Sample ASIN',
      dataIndex: 'asin',
      key: 'asin',
      width: 130,
      render: (asin: string | undefined, record: AmazonTopSeller) => {
        if (!asin) return <Text style={{ color: '#94a3b8' }}>—</Text>;
        const url = `https://www.amazon.in/dp/${encodeURIComponent(asin)}`;
        return (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: '#1976D2', textDecoration: 'underline', fontSize: 12 }}
          >
            {asin}
          </a>
        );
      },
    },
  ], []);

  // ── Category option nodes ──
  const categoryOptions = useMemo(() => [
    ...COMMON_CATEGORIES.map((c) => ({ label: c, value: c })),
    { label: 'Custom category…', value: CUSTOM_OPTION },
  ], []);

  const handleCategoryChange = (value: string | null) => {
    if (!value) return;
    if (value === CUSTOM_OPTION) {
      setIsCustom(true);
      setCategory('');
    } else {
      setIsCustom(false);
      setCategory(value);
    }
  };

  // ── Actions ──
  const clearCurrent = useCallback(() => {
    setData([]);
    setSource(null);
    setFetchedAt('');
    setCacheStatus('idle');
    setSearchText('');
  }, []);

  const clearCacheAll = useCallback(async () => {
    if (!window.confirm('Clear all cached Amazon Creators results from IndexedDB?')) return;
    try {
      await clearAllTopSellers();
      setCached([]);
      setCacheStatus('idle');
      message.success('IndexedDB cache cleared');
    } catch (err) {
      message.error('Failed to clear cache');
    }
  }, []);

  const removeCached = useCallback(async (id: string) => {
    const record = cached.find((r) => r.id === id);
    if (!record) return;
    if (!window.confirm(`Remove cached result for "${record.category}"?`)) return;
    try {
      await clearTopSellers(record.category, record.marketplace);
      setCached(cached.filter((r) => r.id !== id));
      message.success('Cached result removed');
    } catch (err) {
      message.error('Failed to remove cached result');
    }
  }, [cached]);

  // ─── Render ───
  const hasData = data.length > 0;

  return (
    <div
      className="amazon-creators-container"
      style={{
        minHeight: 'calc(100vh - 60px)',
        background: '#fafbfc',
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* ── Page Header ───────────────────────────────────────────── */}
      <div style={{ background: '#fff', borderBottom: '1px solid #e2e8f0', padding: '20px 28px 16px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Title level={3} style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#0f172a' }}>
                Amazon Creators — Top Sellers
              </Title>
              <Tag color="purple" style={{ fontSize: 11, fontWeight: 600 }}>
                IndexedDB storage
              </Tag>
            </div>
            <p style={{ fontSize: 13, color: '#64748b', margin: 0, marginTop: 4, lineHeight: 1.5 }}>
              Pick a category, fetch the top sellers from the Amazon Creators API, and view each
              seller&apos;s brand name, sold-by name and seller ID. Results are saved to browser
              IndexedDB and persist across reloads.
            </p>
          </div>

          <Space size={8} wrap>
            <Tooltip title="Clear current result">
              <Button
                size="small"
                onClick={clearCurrent}
                disabled={!hasData}
                style={{ color: '#94a3b8', borderColor: '#e2e8f0' }}
              >
                Clear
              </Button>
            </Tooltip>
            <Tooltip title="Clear all IndexedDB cache">
              <Button size="small" onClick={clearCacheAll} danger>
                Clear Cache
              </Button>
            </Tooltip>
            <Tooltip title="Refresh">
              <Button
                icon={<RefreshCw size={14} />}
                onClick={fetchSellers}
                loading={loading}
                disabled={!category.trim()}
                style={{ fontWeight: 600 }}
              >
                Fetch Top Sellers
              </Button>
            </Tooltip>
          </Space>
        </div>
      </div>

      {/* ── Toolbar: category + marketplace + count ───────────────── */}
      <div style={{ background: '#fff', padding: '16px 28px', borderBottom: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <Text style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, whiteSpace: 'nowrap' }}>
            Category
          </Text>
          <Select
            showSearch
            optionFilterProp="children"
            value={isCustom ? '' : category || undefined}
            placeholder="Select or type a category"
            onChange={handleCategoryChange}
            onSearch={setCategory}
            style={{ minWidth: 260 }}
          >
            {categoryOptions.map((opt) => (
              <Option key={opt.value} value={opt.value} disabled={opt.value === CUSTOM_OPTION}>
                {opt.label}
              </Option>
            ))}
          </Select>
          {isCustom && (
            <>
              <Input
                placeholder="Type a custom category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                onPressEnter={fetchSellers}
                allowClear
                style={{ minWidth: 220, width: 260 }}
              />
              <Button
                type="primary"
                icon={<Search size={14} />}
                onClick={fetchSellers}
                loading={loading}
                disabled={loading || !category.trim()}
              >
                Fetch
              </Button>
            </>
          )}
          {!isCustom && category && (
            <Space size={8}>
              <Button type="primary" icon={<Search size={14} />} onClick={fetchSellers} loading={loading} disabled={loading}>
                Fetch Top {count} Sellers
              </Button>
              <Button size="small" onClick={() => setCategory('')}>
                Change
              </Button>
            </Space>
          )}
          {!isCustom && !category && (
            <Button type="primary" icon={<Search size={14} />} onClick={fetchSellers} loading={loading} disabled={loading || !category.trim()}>
              Fetch Top Sellers
            </Button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <Text style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, whiteSpace: 'nowrap' }}>
            Marketplace
          </Text>
          <Select
            value={marketplace}
            onChange={setMarketplace}
            options={MARKETPLACES.map((m) => ({ label: m.label, value: m.value }))}
            style={{ width: 200 }}
          />
          <Text style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, whiteSpace: 'nowrap' }}>
            Count
          </Text>
          <Select value={count} onChange={setCount} options={COUNTS.map((c) => ({ label: String(c), value: c }))} style={{ width: 100 }} />

          <Divider orientation="vertical" style={{ margin: '0 8px' }} />
          <Button ghost icon={<Database size={14} />} onClick={fetchSellers} loading={loading} disabled={loading || !category.trim()}>
            Save to IndexedDB
          </Button>
        </div>
      </div>

      {/* ── Source + cache status banner ──────────────────────────── */}
      <div style={{ padding: '10px 28px', background: '#fff', borderBottom: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        {hasData && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {source === 'live' ? (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#2E7D32', fontWeight: 600, fontSize: 12 }}>
                <Cloud size={14} /> Live (Amazon Creators API)
              </span>
            ) : (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#E65100', fontWeight: 600, fontSize: 12 }}>
                <CloudOff size={14} /> Demo fallback
              </span>
            )}
            <Tag style={{ fontSize: 11 }}> {data.length} sellers</Tag>
            <Tag style={{ fontSize: 11, background: '#e0e7ff', border: '1px solid #a5b4fc', color: '#1976D2' }}> IndexedDB: saved</Tag>
            {fetchedAt && (
              <Text style={{ fontSize: 11, color: '#64748b' }}>Fetched {fmtDate(fetchedAt)}</Text>
            )}
          </div>
        )}

        {!hasData && cached.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Text style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>
              Cached in IndexedDB:
            </Text>
            {cached.slice(0, 6).map((record) => (
              <Tag
                key={record.id}
                closable
                onClose={(e) => {
                  e.stopPropagation();
                  removeCached(record.id);
                }}
                onClick={() => loadCached(record)}
                style={{
                  cursor: 'pointer',
                  background: '#f1f5f9',
                  border: '1px solid #e2e8f0',
                  color: '#475569',
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                {record.category} ({record.marketplace.split('.')[0]})
              </Tag>
            ))}
            {cached.length > 6 && (
              <Tag style={{ fontSize: 11, background: '#e2e8f0', color: '#64748b' }}>+{cached.length - 6} more</Tag>
            )}
          </div>
        )}
      </div>

      {/* ── Data table ────────────────────────────────────────────── */}
      <div style={{ padding: '20px 28px', background: '#fff', borderBottom: '1px solid #e2e8f0', flex: 1, overflow: 'auto' }}>
        {!hasData && !loading && (
          <div style={{ padding: '80px 24px', textAlign: 'center', background: '#fff', border: '1px dashed #e2e8f0', borderRadius: 8 }}>
            <div style={{ width: 56, height: 56, borderRadius: '50%', background: '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
              <HardDrive size={24} color="#94a3b8" />
            </div>
            <div style={{ fontSize: 14, fontWeight: 600, color: '#475569', marginBottom: 4 }}>
              No seller data yet
            </div>
            <div style={{ fontSize: 12, color: '#64748b', maxWidth: 320, margin: '0 auto' }}>
              Select a category and fetch the top sellers. Results will appear here and be saved
              to IndexedDB so they persist on reload.
            </div>
          </div>
        )}

        {loading && !hasData && (
          <div style={{ padding: '60px 24px', textAlign: 'center' }}>
            <Loader2 style={{ color: '#1976D2', animation: 'spin 1s linear infinite', fontSize: 30 }} />
            <div style={{ marginTop: 12, fontSize: 13, color: '#64748b' }}>Fetching top sellers…</div>
          </div>
        )}

        {hasData && (
          <div style={{ maxHeight: '70vh', overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 6, background: '#fff' }}>
            <Input.Search
              placeholder="Search by brand, sold-by, seller ID or ASIN…"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              allowClear
              style={{ width: 300, marginBottom: 10 }}
            />
            <Table
              rowKey="sellerId"
              dataSource={filtered}
              columns={columns}
              pagination={{
                pageSize: 25,
                pageSizeOptions: [25, 50, 100],
                showSizeChanger: true,
                showTotal: (n: number) => `${n} sellers`,
              }}
              scroll={{ x: 'max-content' }}
              size="small"
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: '#f8fafc', borderTop: '1px solid #e2e8f0', fontSize: 12, color: '#64748b' }}>
              <Text>Showing {filtered.length} of {data.length} sellers</Text>
              <Text>Source: {source === 'live' ? 'Live (Amazon Creators API)' : 'Demo fallback'} · Stored in IndexedDB</Text>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
