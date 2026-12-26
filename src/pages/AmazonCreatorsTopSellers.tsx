// Live Amazon Creators & Keepa Category Rankings — Top Sellers.
// Zero demo fallback: every browse node, ranking, and offer row comes straight
// from /api/amazon-creators/* (Keepa best-sellers + Creators API GetItems).

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Button, Input, Select, Space, Table, Tag, Tooltip, Typography, message,
} from 'antd';
import { Copy, ExternalLink, RefreshCw, Search } from 'lucide-react';
import AmazonRankingExport from '../components/AmazonRankingExport';
import {
  catalogUrl,
  loadOfferPage,
  offerPageSize,
  offerPageUrl,
  readCatalog,
  type BrowseNode,
  type NodePage,
  type Offer,
  type RankedProduct,
  type Ranking,
} from '../services/amazonCreatorsApi';

const { Text, Title } = Typography;

const MARKETPLACES = [
  { label: 'Amazon.in (India)', value: 'www.amazon.in' },
  { label: 'Amazon.com (US)', value: 'www.amazon.com' },
  { label: 'Amazon.co.uk (UK)', value: 'www.amazon.co.uk' },
];

const COUNTS = [25, 50, 100];

type PickerLevel = {
  parentId: string | null;
  nodes: BrowseNode[];
  nextOffset: number | null;
  selectedId: string | null;
  loading: boolean;
  error: string;
};

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function marketplaceProductUrl(marketplace: string, asin: string): string {
  const host = MARKETPLACES.some(m => m.value === marketplace) ? marketplace : 'www.amazon.in';
  return `https://${host}/dp/${encodeURIComponent(asin)}`;
}

function levelLabel(index: number): string {
  return index === 0 ? 'Department' : (index === 1 ? 'Subcategory' : `Subcategory ${index}`);
}

export default function AmazonCreatorsTopSellers() {
  const [marketplace, setMarketplace] = useState<string>(MARKETPLACES[0].value);
  const [count, setCount] = useState<number>(100);
  const [levels, setLevels] = useState<PickerLevel[]>([]);
  const [directNodeId, setDirectNodeId] = useState<string>('');

  const [snapshot, setSnapshot] = useState<Ranking | null>(null);
  const [rankingLoading, setRankingLoading] = useState(false);
  const [rankingError, setRankingError] = useState('');
  const [page, setPage] = useState(1);
  const [searchText, setSearchText] = useState('');

  const [offerPages, setOfferPages] = useState<Map<string, Offer[]>>(() => new Map());
  const [pageOffersLoading, setPageOffersLoading] = useState(false);
  const [pageOffersError, setPageOffersError] = useState('');

  const offersCacheRef = useRef<Map<string, Offer[]>>(new Map());
  const nodeAbortRef = useRef<AbortController | null>(null);
  const rankAbortRef = useRef<AbortController | null>(null);
  const offerAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    nodeAbortRef.current?.abort();
    rankAbortRef.current?.abort();
    offerAbortRef.current?.abort();
  }, []);

  const fetchLevel = useCallback(async (
    market: string,
    parentId: string | null,
    offset: number,
    replaceFromIndex: number,
    append = false,
  ) => {
    nodeAbortRef.current?.abort();
    const controller = new AbortController();
    nodeAbortRef.current = controller;

    setLevels(prev => {
      const next = prev.slice(0, replaceFromIndex + 1);
      const current = next[replaceFromIndex];
      next[replaceFromIndex] = append && current
        ? { ...current, loading: true, error: '' }
        : { parentId, nodes: [], nextOffset: null, selectedId: null, loading: true, error: '' };
      return next;
    });

    try {
      const params: Record<string, string> = { marketplace: market, offset: String(offset) };
      if (parentId) params.parentId = parentId;
      const result = await readCatalog<NodePage>(catalogUrl('browse-nodes', params), controller.signal);
      if (controller.signal.aborted) return;

      setLevels(prev => {
        const next = [...prev];
        if (!next[replaceFromIndex]) return prev;
        const merged = append ? [...next[replaceFromIndex].nodes, ...result.nodes] : result.nodes;
        next[replaceFromIndex] = {
          ...next[replaceFromIndex],
          nodes: merged,
          nextOffset: result.nextOffset,
          loading: false,
          error: '',
        };
        return next;
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : 'Unable to load categories.';
      setLevels(prev => {
        const next = [...prev];
        if (!next[replaceFromIndex]) return prev;
        next[replaceFromIndex] = { ...next[replaceFromIndex], loading: false, error: msg };
        return next;
      });
    }
  }, []);

  // Load root departments whenever marketplace changes.
  useEffect(() => {
    setSnapshot(null);
    setRankingError('');
    setDirectNodeId('');
    setSearchText('');
    setPage(1);
    offersCacheRef.current = new Map();
    setOfferPages(new Map());
    void fetchLevel(marketplace, null, 0, 0, false);
  }, [marketplace, fetchLevel]);

  const handleSelectNode = (levelIndex: number, nodeId: string | undefined) => {
    setDirectNodeId('');
    if (!nodeId) {
      setLevels(prev => {
        const next = prev.slice(0, levelIndex + 1);
        next[levelIndex] = { ...next[levelIndex], selectedId: null };
        return next;
      });
      return;
    }

    const level = levels[levelIndex];
    const picked = level?.nodes.find(n => n.id === nodeId);
    setLevels(prev => {
      const next = prev.slice(0, levelIndex + 1);
      next[levelIndex] = { ...next[levelIndex], selectedId: nodeId };
      return next;
    });

    if (picked && picked.hasChildren !== false) {
      void fetchLevel(marketplace, nodeId, 0, levelIndex + 1, false);
    }
  };

  const selectedChain = useMemo(() => {
    const chain: BrowseNode[] = [];
    for (const lvl of levels) {
      if (!lvl.selectedId) break;
      const found = lvl.nodes.find(n => n.id === lvl.selectedId);
      if (found) chain.push(found);
    }
    return chain;
  }, [levels]);

  const trimmedDirectId = directNodeId.trim();
  const validDirectId = /^[1-9]\d{0,15}$/.test(trimmedDirectId) ? trimmedDirectId : '';
  const selectedLeaf = selectedChain.length > 0 ? selectedChain[selectedChain.length - 1] : null;
  const activeNodeId = validDirectId || selectedLeaf?.id || '';
  const finalSubcategory = validDirectId ? `Node ${validDirectId}` : (selectedLeaf?.name || '');
  const categoryPath = validDirectId
    ? `Browse Node ${validDirectId}`
    : selectedChain.map(n => n.name).join(' > ');

  const fetchTopSellers = useCallback(async () => {
    if (!activeNodeId) {
      message.warning('Select a category or enter a numeric Amazon browse node ID.');
      return;
    }
    rankAbortRef.current?.abort();
    offerAbortRef.current?.abort();
    const controller = new AbortController();
    rankAbortRef.current = controller;

    setRankingLoading(true);
    setRankingError('');
    setSnapshot(null);
    setPage(1);
    setSearchText('');
    setPageOffersError('');
    offersCacheRef.current = new Map();
    setOfferPages(new Map());

    try {
      const result = await readCatalog<Ranking>(
        catalogUrl('top-sellers', {
          marketplace,
          nodeId: activeNodeId,
          count: String(count),
        }),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setSnapshot(result);
    } catch (err) {
      if (controller.signal.aborted) return;
      setRankingError(err instanceof Error ? err.message : 'Unable to load top sellers.');
    } finally {
      if (!controller.signal.aborted) setRankingLoading(false);
    }
  }, [activeNodeId, marketplace, count]);

  const products: RankedProduct[] = useMemo(
    () => (snapshot ? snapshot.rows.map(row => ({ ...row, finalSubcategory })) : []),
    [snapshot, finalSubcategory],
  );

  // Enrich the currently visible 10-row page via /api/amazon-creators/offer-details.
  const currentPageRows = useMemo(() => {
    if (!snapshot) return [];
    const start = (page - 1) * offerPageSize;
    return snapshot.rows.slice(start, start + offerPageSize);
  }, [snapshot, page]);

  useEffect(() => {
    if (!snapshot || currentPageRows.length === 0) return;
    const url = offerPageUrl(snapshot.marketplace, currentPageRows);
    if (offersCacheRef.current.has(url)) return;

    offerAbortRef.current?.abort();
    const controller = new AbortController();
    offerAbortRef.current = controller;

    setPageOffersLoading(true);
    setPageOffersError('');
    loadOfferPage(url, offersCacheRef.current, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) {
          setOfferPages(new Map(offersCacheRef.current));
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setPageOffersError(err instanceof Error ? err.message : 'Listing details are unavailable.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setPageOffersLoading(false);
      });
  }, [snapshot, currentPageRows]);

  // Flatten all loaded offer pages for instant table lookup & search.
  const offersByAsin = useMemo(() => {
    const map = new Map<string, Offer>();
    for (const items of offerPages.values()) {
      for (const item of items) map.set(item.asin, item);
    }
    return map;
  }, [offerPages]);

  const tableRows = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const enriched = products.map(row => {
      const offer = offersByAsin.get(row.asin);
      return {
        ...row,
        title: offer?.title ?? null,
        brand: offer?.brand ?? null,
        soldBy: offer?.soldBy ?? null,
        sellerId: offer?.sellerId ?? null,
      };
    });
    if (!q) return enriched;
    return enriched.filter(r =>
      r.asin.toLowerCase().includes(q) ||
      String(r.rank).includes(q) ||
      (r.title || '').toLowerCase().includes(q) ||
      (r.brand || '').toLowerCase().includes(q) ||
      (r.soldBy || '').toLowerCase().includes(q) ||
      (r.sellerId || '').toLowerCase().includes(q),
    );
  }, [products, offersByAsin, searchText]);

  const columns = useMemo(() => [
    {
      title: '#',
      dataIndex: 'rank',
      key: 'rank',
      width: 64,
      align: 'center' as const,
      render: (rank: number) => <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{rank}</span>,
    },
    {
      title: 'Final subcategory',
      dataIndex: 'finalSubcategory',
      key: 'finalSubcategory',
      width: 190,
      ellipsis: true,
    },
    {
      title: 'ASIN',
      dataIndex: 'asin',
      key: 'asin',
      width: 140,
      render: (asin: string) => (
        <a
          href={marketplaceProductUrl(snapshot?.marketplace || marketplace, asin)}
          target="_blank"
          rel="noopener noreferrer"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontFamily: 'monospace', fontSize: 12 }}
        >
          {asin}
          <ExternalLink size={11} />
        </a>
      ),
    },
    {
      title: 'Product',
      dataIndex: 'title',
      key: 'title',
      ellipsis: true,
      width: 300,
      render: (val: string | null) => val || <Text type="secondary">{pageOffersLoading ? 'Loading…' : '—'}</Text>,
    },
    {
      title: 'Brand',
      dataIndex: 'brand',
      key: 'brand',
      width: 160,
      render: (val: string | null) => val || <Text type="secondary">—</Text>,
    },
    {
      title: 'Sold by',
      dataIndex: 'soldBy',
      key: 'soldBy',
      width: 180,
      render: (val: string | null) => val || <Text type="secondary">—</Text>,
    },
    {
      title: 'Seller ID',
      dataIndex: 'sellerId',
      key: 'sellerId',
      width: 170,
      render: (sellerId: string | null) => {
        if (!sellerId) return <Text type="secondary">—</Text>;
        return (
          <Space size={6}>
            <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{sellerId}</span>
            <Tooltip title="Copy seller ID">
              <Button
                type="text"
                size="small"
                aria-label="Copy seller ID"
                icon={<Copy size={12} />}
                onClick={() => {
                  navigator.clipboard?.writeText(sellerId).then(() => message.success('Copied seller ID'));
                }}
              />
            </Tooltip>
          </Space>
        );
      },
    },
  ], [snapshot?.marketplace, marketplace, pageOffersLoading]);

  const pickerError = levels.find(l => l.error)?.error || '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 24 }}>
      <div style={{
        background: 'var(--bg-secondary, #fff)',
        border: '1px solid var(--border-light, #e2e8f0)',
        borderRadius: 'var(--radius-lg, 10px)',
        padding: '16px 20px',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
          <div>
            <Space size={8} align="center">
              <Title level={4} style={{ margin: 0 }}>Amazon Creators — Top Sellers</Title>
              <Tag color="green" style={{ margin: 0 }}>Live only</Tag>
            </Space>
            <Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 13 }}>
              Browse an Amazon category node to load live best-seller rankings (Keepa) enriched with brand and Buy Box seller details (Amazon Creators API).
            </Text>
          </div>
          <Button
            type="primary"
            icon={<Search size={14} />}
            loading={rankingLoading}
            disabled={!activeNodeId || rankingLoading}
            onClick={fetchTopSellers}
          >
            Fetch top {count}
          </Button>
        </div>

        <Space wrap size={[12, 10]} align="end">
          <div>
            <Text style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted, #64748b)', marginBottom: 4 }}>
              Marketplace
            </Text>
            <Select
              value={marketplace}
              onChange={setMarketplace}
              options={MARKETPLACES}
              style={{ width: 190 }}
            />
          </div>

          {levels.map((level, index) => {
            if (index > 0 && level.nodes.length === 0 && !level.loading && !level.error) return null;
            const label = levelLabel(index);
            return (
              <div key={`${level.parentId || 'root'}-${index}`}>
                <label
                  htmlFor={`browse-level-${index}`}
                  style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted, #64748b)', marginBottom: 4 }}
                >
                  {label}
                </label>
                <Space size={4}>
                  <Select
                    id={`browse-level-${index}`}
                    aria-label={label}
                    showSearch
                    allowClear
                    loading={level.loading}
                    optionFilterProp="label"
                    placeholder={`Select ${label.toLowerCase()}`}
                    value={level.selectedId || undefined}
                    onChange={value => handleSelectNode(index, value)}
                    style={{ width: 220 }}
                    options={level.nodes.map(n => ({ value: n.id, label: n.name }))}
                  />
                  {level.nextOffset !== null && (
                    <Button
                      size="small"
                      loading={level.loading}
                      onClick={() => fetchLevel(marketplace, level.parentId, level.nextOffset!, index, true)}
                    >
                      More
                    </Button>
                  )}
                </Space>
              </div>
            );
          })}

          <div>
            <Text style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted, #64748b)', marginBottom: 4 }}>
              Browse node ID (optional)
            </Text>
            <Input
              allowClear
              placeholder="e.g. 1968255031"
              value={directNodeId}
              onChange={e => setDirectNodeId(e.target.value.replace(/[^\d]/g, ''))}
              onPressEnter={fetchTopSellers}
              style={{ width: 160 }}
            />
          </div>

          <div>
            <Text style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted, #64748b)', marginBottom: 4 }}>
              Count
            </Text>
            <Select
              value={count}
              onChange={setCount}
              options={COUNTS.map(c => ({ value: c, label: String(c) }))}
              style={{ width: 90 }}
            />
          </div>
        </Space>

        {categoryPath && (
          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text-muted, #64748b)' }}>
            Selected: <Text strong>{categoryPath}</Text> ({activeNodeId})
          </div>
        )}
      </div>

      {pickerError && (
        <Alert
          type="error"
          showIcon
          title="Could not load Amazon browse nodes"
          description={pickerError}
          action={
            <Button size="small" onClick={() => fetchLevel(marketplace, null, 0, 0, false)}>
              Retry
            </Button>
          }
        />
      )}

      {rankingError && (
        <Alert
          type="error"
          showIcon
          title="Could not load live rankings"
          description={rankingError}
          action={
            <Button size="small" icon={<RefreshCw size={12} />} onClick={fetchTopSellers}>
              Retry
            </Button>
          }
        />
      )}

      {pageOffersError && snapshot && (
        <Alert
          type="warning"
          showIcon
          title="Live ranking loaded, but listing details on this page could not be fetched"
          description={pageOffersError}
        />
      )}

      {snapshot && (
        <div style={{
          background: 'var(--bg-secondary, #fff)',
          border: '1px solid var(--border-light, #e2e8f0)',
          borderRadius: 'var(--radius-lg, 10px)',
          padding: '16px 20px',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
            <div>
              <Title level={5} style={{ margin: 0 }}>
                {snapshot.rows.length} ranked products
              </Title>
              <Text type="secondary" style={{ fontSize: 12 }}>
                Node {snapshot.nodeId} · Ranked at {fmtDate(snapshot.rankedAt)} · Fetched {fmtDate(snapshot.fetchedAt)}
              </Text>
            </div>
            <Space wrap>
              <Input.Search
                allowClear
                placeholder="Filter by ASIN, title, brand, seller..."
                value={searchText}
                onChange={e => setSearchText(e.target.value)}
                style={{ width: 260 }}
              />
              <AmazonRankingExport
                snapshot={snapshot}
                products={products}
                categoryPath={categoryPath}
                pages={offersCacheRef.current}
                waiting={rankingLoading}
              />
            </Space>
          </div>

          <Table
            rowKey="asin"
            size="small"
            columns={columns}
            dataSource={tableRows}
            loading={pageOffersLoading && offersByAsin.size === 0}
            scroll={{ x: 'max-content' }}
            pagination={{
              current: page,
              pageSize: offerPageSize,
              showSizeChanger: false,
              onChange: nextPage => setPage(nextPage),
              showTotal: n => `${n} products`,
            }}
          />
        </div>
      )}
    </div>
  );
}
