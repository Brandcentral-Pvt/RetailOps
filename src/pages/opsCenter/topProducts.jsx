import React, { useMemo, useState, useCallback, useEffect } from 'react';
import {Button, Drawer, Input, Pagination, Select, App} from 'antd';
import {SearchOutlined, DownloadOutlined, RightOutlined, CopyOutlined} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import {
    Panel, MiniState, Delta, Segmented, SortHeader, ShareBar, Tip,
    fmtINR, fmtINRFull, fmtNum, fmtNumFull, fmtPct, OPS_COLOR,
} from './primitives';
import { Sparkline, Bars } from './charts';

/**
 * Top products — ranked by the ASIN's GMS (ordered revenue from the GMS
 * daily performance feed), NOT by advertising data. Ads figures appear only
 * as context columns (ad share of GMS, TACoS).
 *
 * Interactions: sortable columns, search, top-N switch, row drill-down
 * (bucketed GMS bars + full stat sheet), CSV export of the visible set.
 */

const COLUMNS = [
    { key: 'rank', label: '#', numeric: true, width: 44 },
    { key: 'title', label: 'Product', numeric: false },
    { key: 'gmsRevenue', label: 'GMS', numeric: true, tip: 'Ordered revenue of the ASIN in the selected period (GMS feed)' },
    { key: 'deltaPct', label: 'Δ prev', numeric: true, tip: 'GMS change vs the preceding period of the same length' },
    { key: 'gmsUnits', label: 'Units', numeric: true, tip: 'Ordered units (GMS feed)' },
    { key: 'asp', label: 'ASP', numeric: true, tip: 'Average selling price = GMS ÷ units' },
    { key: 'adShare', label: 'Ad share', numeric: true, tip: 'Ad-attributed sales as a share of reported total sales' },
    { key: 'tacos', label: 'TACoS', numeric: true, tip: 'TACoS = ad spend ÷ reported total sales (lower is better)' },
    { key: 'trend', label: 'Trend', numeric: false, sortable: false },
];

const LIMITS = [
    { value: 10, label: 'Top 10' },
    { value: 25, label: 'Top 25' },
    { value: 50, label: '50 per page' },
];

const cmp = (a, b, key, dir) => {
    const av = a[key];
    const bv = b[key];
    const an = av === null || av === undefined;
    const bn = bv === null || bv === undefined;
    if (an && bn) return 0;
    if (an) return 1;                // nulls always last
    if (bn) return -1;
    let r;
    if (typeof av === 'string' || typeof bv === 'string') r = String(av).localeCompare(String(bv));
    else r = (Number(av) || 0) - (Number(bv) || 0);
    return dir === 'asc' ? r : -r;
};

const csvEscape = (v) => {
    const raw=v==null?'':String(v);
    // Only textual cells need formula-injection protection. Numeric cells stay numeric.
    const s=typeof v==='string'&&/^[\s\uFEFF]*[=+\-@\t\r\n]/.test(raw)?"'"+raw:raw;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const downloadCsv = (rows, filename) => {
    const header = ['rank', 'asin', 'sku', 'title', 'seller', 'category', 'marketplace', 'gms_revenue', 'gms_units', 'asp',
        'prev_gms_revenue', 'delta_pct', 'share_pct', 'ad_sales', 'ad_spend', 'ad_share_pct', 'tacos_pct', 'acos_pct', 'returns', 'return_rate_pct', 'active_days'];
    const lines = rows.map((r) => [
        r.rank, r.asin, r.sku, r.title, r.sellerName, r.category, r.marketplace, r.gmsRevenue, r.gmsUnits, r.asp,
        r.prevGmsRevenue, r.deltaPct, r.share, r.adSales, r.adSpend, r.adShare, r.tacos, r.acosPct, r.returns, r.returnRate, r.activeDays,
    ].map(csvEscape).join(','));
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
};

const Stat = ({ label, value, sub, tone }) => (
    <div className="ops-detail__stat">
        <span className="ops-detail__label">{label}</span>
        <span className={`ops-detail__value ops-num ${tone ? `ops-detail__value--${tone}` : ''}`}>{value}</span>
        {sub && <span className="ops-detail__sub ops-num">{sub}</span>}
    </div>
);

const ProductDetail = ({ row, labels, granularity, links, periodDays }) => {
    const hasTrend = Array.isArray(row.trend) && row.trend.length > 0;
    const isAmazon = String(row.marketplace || '').toLowerCase().includes('amazon');
    const {message}=App.useApp();
    const copy=useCallback(async()=>{
        try{await navigator.clipboard.writeText(row.asin);message.success('ASIN copied');}
        catch{message.error('Clipboard unavailable. Select and copy the ASIN manually.');}
    },[row.asin,message]);

    return (
        <div className="ops-detail">
            <div className="ops-detail__chart">
                <div className="ops-detail__charthead">
                    <span className="ops-panel__kicker">GMS by {granularity === 'week' ? 'week' : 'day'}</span>
                    <span className="ops-panel__meta">
                        {row.activeDays} selling day{row.activeDays === 1 ? '' : 's'} of {periodDays}
                    </span>
                </div>
                {hasTrend ? (
                    <Bars
                        labels={labels}
                        data={row.trend}
                        color={OPS_COLOR.accent}
                        height={128}
                        secondary={row.unitsTrend ? [{ name: 'Units', data: row.unitsTrend, unit: 'num', color: OPS_COLOR.slate }] : []}
                    />
                ) : (
                    <MiniState tone="empty" title="Trend not loaded" note="Per-ASIN trends are fetched for the top 25 products only." />
                )}
            </div>
            <div className="ops-detail__grid">
                <Stat label="GMS" value={fmtINRFull(row.gmsRevenue)} sub={`${fmtPct(row.share)} of period GMS`} />
                <Stat label="Previous period" value={row.prevGmsRevenue > 0 ? fmtINRFull(row.prevGmsRevenue) : '—'} sub={row.prevGmsRevenue > 0 ? <Delta value={row.deltaPct} /> : 'no prior data'} />
                <Stat label="Units · ASP" value={`${fmtNumFull(row.gmsUnits)} · ${fmtINRFull(row.asp)}`} sub={row.prevGmsUnits > 0 ? <Delta value={row.unitsDeltaPct} label="units" /> : null} />
                <Stat label="Shipped revenue" value={fmtINRFull(row.shippedRevenue)} sub={row.gmsRevenue > 0&&row.shippedRevenue!=null ? `${fmtPct((row.shippedRevenue / row.gmsRevenue) * 100, 0)} of ordered` : null} />
                <Stat label="Returns" value={fmtNumFull(row.returns)} sub={`${fmtPct(row.returnRate)} of units`} tone={row.returnRate > 10 ? 'neg' : undefined} />
                <Stat label="Ad sales" value={row.adSales==null?'N/A':fmtINRFull(row.adSales)} sub={`${row.adShare==null?'N/A':fmtPct(row.adShare)} of reported sales · ${row.adOrders==null?'N/A':fmtNumFull(row.adOrders)} ad orders`} />
                <Stat label="Ad spend" value={row.adSpend==null?'N/A':fmtINRFull(row.adSpend)} sub={`TACoS ${row.tacos==null?'N/A':fmtPct(row.tacos)} · ACoS ${row.acos}`} tone={row.tacos > 20 ? 'neg' : undefined} />
                <Stat label="Listing" value={row.currentPrice > 0 ? fmtINRFull(row.currentPrice) : '—'} sub={[row.status, row.availability].filter(Boolean).join(' · ') || 'no listing status'} />
            </div>
            <div className="ops-detail__foot">
                <span className="ops-detail__meta ops-num">
                    {row.sellerName || '—'} · {row.category}{row.brand ? ` · ${row.brand}` : ''}{row.parentAsin ? ` · parent ${row.parentAsin}` : ''} · SKU {row.sku}
                </span>
                <span className="ops-detail__actions">
                    <Button size="small" icon={<CopyOutlined/>} onClick={copy}>Copy ASIN</Button>
                    {isAmazon && (
                        <a className="ops-retry" href={`https://www.amazon.in/dp/${encodeURIComponent(row.asin)}`} target="_blank" rel="noreferrer">Amazon ↗</a>
                    )}
                    {links?.gmsTracker && <Link className="ops-retry" to={links.gmsTracker}>GMS tracker</Link>}
                    {links?.skuReport && <Link className="ops-retry" to={links.skuReport}>SKU report</Link>}
                </span>
            </div>
        </div>
    );
};

export const TopProductsPanel = ({
    products = [], status, onRetry, labels = [], granularity = 'day', periodDays = 0, periodTotal = null, startDate,endDate,links,
}) => {
    const [sortKey, setSortKey] = useState('gmsRevenue');
    const [sortDir, setSortDir] = useState('desc');
    const [query, setQuery] = useState('');
    const [limit, setLimit] = useState(10);
    const [selectedKey,setSelectedKey]=useState(null);
    const [page,setPage]=useState(1);

    const onSort = useCallback((key) => {
        if (key === sortKey) {
            setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
        } else {
            setSortKey(key);
            setSortDir(key === 'title' || key === 'rank' ? 'asc' : 'desc');
        }
    }, [sortKey]);

    // Normalise once: older payloads only carry revenue/units/acos; the
    // GMS-first backend adds the full block. Never invent a prior value.
    const numeric=v=>v==null?null:Number(v);
    const normalized = useMemo(() => products.map((p, i) => ({
        ...p,
        rank: p.rank ?? i + 1,
        gmsRevenue: numeric(p.gmsRevenue ?? p.revenue),
        gmsUnits: numeric(p.gmsUnits ?? p.units),
        prevGmsRevenue: numeric(p.prevGmsRevenue),
        deltaPct: p.deltaPct === null || p.deltaPct === undefined ? null : Number(p.deltaPct),
        asp: numeric(p.asp),
        share: numeric(p.share),
        adSales: p.adSales==null?null:Number(p.adSales),
        adSpend: p.adSpend==null?null:Number(p.adSpend),
        adShare: p.adShare==null?null:Number(p.adShare),
        tacos: p.tacos==null?null:Number(p.tacos),
        returns: numeric(p.returns),
        returnRate: numeric(p.returnRate),
        shippedRevenue: numeric(p.shippedRevenue),
        activeDays: Number(p.activeDays) || 0,
        acos: p.acos ?? '—',
    })), [products]);

    const filteredRows = useMemo(() => {
        const q = query.trim().toLowerCase();
        let list = normalized;
        if (q) {
            list = list.filter((r) => [r.asin, r.sku, r.title, r.sellerName, r.category, r.brand]
                .some((f) => String(f || '').toLowerCase().includes(q)));
        }
        const sorted = [...list].sort((a, b) => cmp(a, b, sortKey, sortDir) || cmp(a, b, 'rank', 'asc'));
        return sorted;
    }, [normalized, query, sortKey, sortDir]);
    const pageCount=Math.max(1,Math.ceil(filteredRows.length/limit));
    const currentPage=Math.min(page,pageCount);
    const rows=useMemo(()=>filteredRows.slice((currentPage-1)*limit,currentPage*limit),[filteredRows,currentPage,limit]);
    const selectedRow=selectedKey?normalized.find(r=>JSON.stringify([r.sellerId,r.asin])===selectedKey):null;
    useEffect(()=>{setPage(1);},[query,sortKey,sortDir,limit]);
    useEffect(()=>{if(selectedKey&&!selectedRow)setSelectedKey(null);},[selectedKey,selectedRow]);

    const totals = useMemo(() => {
        const sum=(key,scale=1)=>rows.length&&rows.every(r=>r[key]!=null)?rows.reduce((s,r)=>s+Math.round(r[key]*scale),0)/scale:null;
        const gms=sum('gmsRevenue',100),units=sum('gmsUnits');
        const adSales=rows.length&&rows.every(r=>r.adSales!=null&&r.adsCoverage?.AdSales?.status==='complete')?rows.reduce((s,r)=>s+r.adSales,0):null;
        const adSpend=rows.length&&rows.every(r=>r.adSpend!=null&&r.adsCoverage?.AdSpend?.status==='complete')?rows.reduce((s,r)=>s+r.adSpend,0):null;
        const reportedTotal=rows.length&&rows.every(r=>r.adTotalSales!=null&&r.adsCoverage?.TotalSales?.status==='complete')?rows.reduce((s,r)=>s+Number(r.adTotalSales),0):null;
        const prev=sum('prevGmsRevenue',100);
        const base=periodTotal;
        return {
            gms, units, adSales, adSpend, prev,
            share: base>0&&gms!=null?gms/base*100:null,
            asp: units>0&&gms!=null?gms/units:null,
            adShare:reportedTotal>0&&adSales!=null?adSales/reportedTotal*100:null,
            tacos:reportedTotal>0&&adSpend!=null?adSpend/reportedTotal*100:null,
            deltaPct: prev>0&&gms!=null&&rows.every(r=>r.deltaPct!=null)?(gms-prev)/prev*100:null,
        };
    }, [rows, normalized, periodTotal]);

    const maxShare = useMemo(() => Math.max(...rows.map((r) => Number(r.share) || 0), 1), [rows]);

    const exportCsv = useCallback(() => {
        downloadCsv(rows, `dashboard-products-${startDate||'period'}_${endDate||'period'}-page-${currentPage}.csv`);
    }, [rows,startDate,endDate,currentPage]);

    const meta = products.length > 0
        ? `${fmtNum(products.length)} returned seller-ASIN rows · up to 200 ranked products`
        : 'ranked by ordered revenue';

    return (
        <Panel
            id="ops-top-products"
            span={12}
            kicker="Top products · GMS"
            meta={meta}
            linkTo={links?.gmsTracker || links?.skuReport}
            linkLabel={links?.gmsTracker ? 'GMS tracker' : links?.skuReport ? 'SKU report' : undefined}

        >
            {status==='ready'&&products.length>0&&<div className="ops-product-toolbar"><Input allowClear prefix={<SearchOutlined/>} aria-label="Search top products" placeholder="Search ASIN, SKU, product or seller" value={query} onChange={e=>setQuery(e.target.value)}/><div className="ops-product-tools"><Select aria-label="Rows per page" value={limit} onChange={setLimit} options={LIMITS.map(o=>({value:o.value,label:o.value+' per page'}))}/><Button icon={<DownloadOutlined/>} onClick={exportCsv} disabled={!rows.length}>Export page CSV</Button></div><small>{filteredRows.length} matching returned rows. Search, sort and export cover this ranked sample only.</small></div>}
            {status==='loading'?<MiniState tone="loading" title="Loading product analytics" note="Key metrics are available independently while product rankings are calculated." />:status === 'error' ? (
                <MiniState tone="error" title="Top products unavailable" note="Product GMS could not be loaded." onRetry={onRetry} />
            ) : products.length === 0 ? (
                <MiniState tone="empty" title="No product GMS" note="No ASIN recorded ordered revenue for this selection and period. Upload GMS data in the GMS tracker to populate this table." />
            ) : rows.length === 0 ? (
                <MiniState tone="empty" title="No matches" note={`No product matches “${query}”.`} />
            ) : (
                <><div className="ops-table__wrap" tabIndex={0} role="region" aria-label="Scrollable product performance table" data-testid="dashboard-product-table">
                    <table className="ops-table ops-table--dense" aria-label="Ranked product performance">
                        <thead>
                            <tr>
                                {COLUMNS.map((c) => (
                                    c.sortable === false ? (
                                        <th key={c.key} className={c.numeric ? 'ops-table__num' : ''} style={c.width ? { width: c.width } : undefined}>{c.label}</th>
                                    ) : (
                                        <SortHeader
                                            key={c.key}
                                            label={c.label}
                                            sortKey={c.key}
                                            activeKey={sortKey}
                                            dir={sortDir}
                                            onSort={onSort}
                                            numeric={c.numeric}
                                            tip={c.tip}
                                            width={c.width}
                                            pinned={c.key==='rank'||c.key==='title'}
                                        />
                                    )
                                ))}
                                <th style={{ width: 28 }} aria-label="expand" />
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r) => {
                                const rowKey=JSON.stringify([r.sellerId,r.asin]);
                                return (
                                        <tr className="ops-table__row" key={rowKey}>
                                            <td className="ops-table__num ops-num ops-table__rank ops-table__pin">{r.rank}</td>
                                            <td className="ops-table__product ops-table__pin" data-testid="dashboard-product-pin">
                                                <button type="button" className="ops-product-open" aria-label={'Inspect '+r.asin+' for '+(r.sellerName||'seller')} onClick={()=>setSelectedKey(rowKey)}>
                                                    <span className="ops-product-identity">
                                                        <span className="ops-table__code ops-num">{r.asin}</span>
                                                        <span className="ops-table__title-cell" title={r.title}>{r.title}</span>
                                                        <span className="ops-table__subline">{r.sellerName||'N/A'}{r.category?' · '+r.category:''}{r.sku&&r.sku!==r.asin?' · '+r.sku:''}</span>
                                                    </span>
                                                </button>
                                            </td>
                                            <td className="ops-table__num ops-num ops-table__gms">
                                                <b>{fmtINR(r.gmsRevenue)}</b>
                                                <div className="ops-table__share">
                                                    <ShareBar pct={r.share} max={maxShare} />
                                                    <span>{fmtPct(r.share)}</span>
                                                </div>
                                            </td>
                                            <td className="ops-table__num"><Delta value={r.deltaPct} compact /></td>
                                            <td className="ops-table__num ops-num">{fmtNumFull(r.gmsUnits)}</td>
                                            <td className="ops-table__num ops-num">{fmtINRFull(r.asp)}</td>
                                            <td className="ops-table__num ops-num">
                                                {r.adShare!=null ? fmtPct(r.adShare,0) : <span className="ops-muted">N/A</span>}
                                            </td>
                                            <td className="ops-table__num ops-num">
                                                {r.tacos!=null
                                                    ? <span>{fmtPct(r.tacos)}</span>
                                                    : <span className="ops-muted">—</span>}
                                            </td>
                                            <td className="ops-table__spark">
                                                {Array.isArray(r.trend) && r.trend.length > 1
                                                    ? <Sparkline data={r.trend} width={120} height={22} color={OPS_COLOR.accent} />
                                                    : <span className="ops-muted">—</span>}
                                            </td>
                                            <td className="ops-table__chev"><button type="button" className="ops-product-chevron" aria-label={'View details for '+r.asin} onClick={()=>setSelectedKey(rowKey)}><RightOutlined/></button></td>
                                        </tr>
                                );
                            })}
                        </tbody>
                        <tfoot>
                            <tr>
                                <td className="ops-table__pin"/>
                                <td className="ops-table__foot-label ops-table__pin">
                                    {rows.length} shown{query ? ' (filtered)' : ''} · <Tip text="Share of the period's total GMS held by the rows shown">{fmtPct(totals.share, 0)} of period GMS</Tip>
                                </td>
                                <td className="ops-table__num ops-num"><b>{fmtINR(totals.gms)}</b></td>
                                <td className="ops-table__num"><Delta value={totals.deltaPct} compact /></td>
                                <td className="ops-table__num ops-num">{fmtNumFull(totals.units)}</td>
                                <td className="ops-table__num ops-num">{fmtINRFull(totals.asp)}</td>
                                <td className="ops-table__num ops-num">{totals.adShare!=null ? fmtPct(totals.adShare, 0) : '—'}</td>
                                <td className="ops-table__num ops-num">{totals.tacos!=null ? fmtPct(totals.tacos) : '—'}</td>
                                <td colSpan={2} />
                            </tr>
                        </tfoot>
                    </table>
                </div><div className="ops-product-pagination"><span className="ops-muted">{(currentPage-1)*limit+1}–{Math.min(currentPage*limit,filteredRows.length)} of {filteredRows.length} returned rows</span><Pagination size="small" current={currentPage} pageSize={limit} total={filteredRows.length} showSizeChanger={false} onChange={setPage}/></div></>
            )}
            <Drawer open={Boolean(selectedRow)&&status==='ready'} onClose={()=>setSelectedKey(null)} title={selectedRow?'Product details · '+selectedRow.asin:'Product details'} width="min(760px, 100vw)" rootClassName="ops-product-drawer" destroyOnHidden>
                {selectedRow&&<><div className="ops-drawer-heading"><strong>{selectedRow.title}</strong><span>{selectedRow.sellerName||'N/A'} · {startDate||'N/A'} to {endDate||'N/A'}</span></div><ProductDetail row={selectedRow} labels={labels} granularity={granularity} links={links} periodDays={periodDays}/></>}
            </Drawer>
        </Panel>
    );
};
