import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Empty, Input, Select, Spin, Table, Tabs, Tag } from 'antd';
import { ArrowLeft, History, RefreshCw, Upload } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { dailyInventoryApi } from '../services/dailyInventoryApi';
import PortfolioItemSearch from './PortfolioItemSearch';
import './InventoryPage.css';

const reasons = {
  MATCHED: ['Quantities match', 'green'],
  QUANTITY_DIFF: ['Quantities differ', 'orange'],
  BRAND_ONLY: ['Brand Central only', 'blue'],
  VC_ONLY: ['VC only', 'purple'],
  IDENTITY_CONFLICT: ['SKU / ASIN conflict', 'red'],
};
const integer = new Intl.NumberFormat('en-IN');
const decimal = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const dateLabel = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const dayValue = value => typeof value === 'string' ? value.slice(0, 10) : '';
const count = value => value == null ? 'N/A' : integer.format(value);
const rate = value => value == null ? 'N/A' : decimal.format(value);
function reportLabel(value) {
  const day = dayValue(value);
  const date = new Date(day + 'T00:00:00Z');
  return day && Number.isFinite(date.getTime()) ? dateLabel.format(date) : 'N/A';
}
function todayInIndia() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date()).map(part => [part.type, part.value]));
  return [parts.year, parts.month, parts.day].join('-');
}
const revoked = error => error.status === 401 || error.status === 403;

function useInventoryRead(load, onDenied, version = 0) {
  const [state, setState] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ load, version, data });
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (revoked(error)) onDenied(error);
      else setState({ load, version, error: error.message });
    });
    return () => controller.abort();
  }, [load, onDenied, version]);
  return state?.load === load && state.version === version ? state : { loading: true };
}

function UploadReports({ sellerId, onPreview, onPublished, onDenied, preview, today }) {
  const [reportDate, setReportDate] = useState(today);
  const [files, setFiles] = useState({ brandCentral: null, vendorCentral: null });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);
  function resetPreview() {
    setError('');
    onPreview(null);
  }
  const chooseFile = (key, file) => {
    resetPreview();
    setFiles(previous => ({ ...previous, [key]: file || null }));
    if (file?.size > 10 * 1024 * 1024) setError('Each report must be 10 MiB or smaller.');
  };
  async function submit(event) {
    event.preventDefault();
    if (pending.current || !reportDate || !files.brandCentral || !files.vendorCentral) return;
    if (reportDate > today || Object.values(files).some(file => file.size > 10 * 1024 * 1024)) {
      setError('Choose a report date up to today and reports of 10 MiB or less each.');
      return;
    }
    const action = preview ? 'publish' : 'preview';
    const controller = new AbortController();
    pending.current = controller;
    setBusy(action);
    setError('');
    try {
      const values = { sellerId, reportDate, ...files };
      if (preview) Object.assign(values, { previewHash: preview.previewHash, expectedRevision: preview.expectedRevision });
      const result = await dailyInventoryApi[action](values, controller.signal);
      if (controller.signal.aborted) return;
      if (action === 'publish') {
        const { snapshot, replayed } = result;
        if (snapshot?.sellerId !== sellerId || snapshot.reportDate !== reportDate ||
            !Number.isInteger(snapshot.revision) || snapshot.revision < 1 || typeof replayed !== 'boolean' ||
            (!replayed && snapshot.revision !== preview.expectedRevision + 1)) {
          throw new Error('The publication could not be confirmed for this seller, report date and revision. Check publication history.');
        }
        onPublished(snapshot, replayed);
      } else if (Array.isArray(result.rows) && result.summary && result.previewHash && Number.isInteger(result.expectedRevision)) {
        onPreview({ ...result, reportDate });
      } else throw new Error('The server returned an incomplete inventory preview.');
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (revoked(failure)) onDenied(failure);
      else {
        if (failure.status === 409) onPreview(null);
        setError(failure.message);
      }
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy('');
    }
  }
  return <form className="di-panel" onSubmit={submit}>
    <h2>Upload daily reports</h2>
    <p className="di-muted">Choose both reports for the same seller and date (IST). Use CSV, XLS or XLSX with the data on the first worksheet. Brand Central uses the recorded quantity in <code>old_quantity</code>. VC uses available units at its warehouses.</p>
    <div className="di-upload-grid">
      <label>Report date (IST)<input type="date" value={reportDate} max={today} required disabled={!!busy}
        onChange={event => { resetPreview(); setReportDate(event.target.value); }}/></label>
      {[['brandCentral', 'Brand Central report file'], ['vendorCentral', 'Vendor Central report file']].map(([key, title]) =>
        <label key={key}>{title}<input type="file" accept=".csv,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required disabled={!!busy}
          onChange={event => chooseFile(key, event.target.files?.[0])}/></label>)}
    </div>
    {error && <Alert type="error" showIcon message={error}/>}
    <div className="di-toolbar">
      <Button htmlType="submit" type="primary" loading={!!busy} disabled={!reportDate || !files.brandCentral || !files.vendorCentral}>
        {preview ? 'Publish daily inventory' : 'Preview reports'}
      </Button>
      {preview && <span>New files create revision {preview.expectedRevision + 1} for {reportLabel(reportDate)}. Repeating the same publication opens its saved revision.</span>}
    </div>
  </form>;
}

const matchTag = status => {
  const [label, color] = reasons[status] || [status || 'Unknown', 'default'];
  return <Tag color={color}>{label}</Tag>;
};
function unitDifference(row) {
  return row.brandQuantity == null || row.vcQuantity == null || row.matchStatus === 'IDENTITY_CONFLICT'
    ? null : row.vcQuantity - row.brandQuantity;
}
function compareNumbers(a, b) {
  if (a == null) return b == null ? 0 : 1;
  return b == null ? -1 : a - b;
}
const quantityColumns = [
  { title: 'Brand Central units', dataIndex: 'brandQuantity', align: 'right', width: 130, render: count },
  { title: 'VC available units', dataIndex: 'vcQuantity', align: 'right', width: 130, render: count },
];
const itemColumns = [
  { title: 'Product / ASIN', key: 'product', width: 270, render: (_, row) => <div className="di-product">
    {row.title && <span title={row.title}>{row.title}</span>}<strong>{row.asin || 'ASIN unavailable'}</strong></div> },
  { title: 'Seller SKU', dataIndex: 'sku', width: 160 },
];
const stockColumns = [...itemColumns, ...quantityColumns,
  { title: 'VC minus Brand Central', key: 'variance', align: 'right', width: 150,
    render: (_, row) => count(unitDifference(row)), sorter: (a, b) => compareNumbers(unitDifference(a), unitDifference(b)) },
  { title: 'Reconciliation', dataIndex: 'matchStatus', width: 175, render: matchTag },
  { title: 'VC warehouses', dataIndex: 'warehouses', width: 200, render: warehouses =>
    warehouses?.length ? warehouses.map(wh => <div key={wh.code}><b>{wh.code}</b> · {count(wh.quantity)} units{wh.name && ' · ' + wh.name}{wh.status && ' · ' + wh.status}</div>) : 'N/A' },
];

function Summary({ summary }) {
  const metrics = [
    ['Brand Central units', summary.brandUnits, count(summary.brandRows) + ' source rows' + (summary.brandZeroItems == null ? '' : ' · ' + count(summary.brandZeroItems) + ' zero-stock items')],
    ['VC available units', summary.vcUnits, count(summary.vcRows) + ' source rows' + (summary.vcZeroItems == null ? '' : ' · ' + count(summary.vcZeroItems) + ' zero-stock items')],
    ['Quantity differences', summary.differentPairs, count(summary.matchedPairs) + ' matched SKU / ASIN pairs'],
    ['SKU / ASIN conflicts', summary.conflictingSkus, 'Review conflicting identifiers'],
  ];
  return <dl className="di-metrics">{metrics.map(([label, value, detail]) => <div key={label}>
    <dt>{label}</dt><dd>{count(value)}</dd><small>{detail}</small>
  </div>)}</dl>;
}

const forecastStatuses = {
  READY: 'Forecast available', NO_DEMAND: 'No recorded demand', INSUFFICIENT_HISTORY: 'Incomplete sales history',
  IDENTITY_CONFLICT: 'Resolve SKU / ASIN conflict', AMBIGUOUS_ITEM: 'Ambiguous sales item',
  SALES_ACCESS_REQUIRED: 'Sales permission required',
};
function forecastLabel(value) {
  return forecastStatuses[value] || 'Unavailable';
}
const forecastColumns = [...itemColumns,
  { title: 'Forecast', width: 180, render: (_, row) => <div>{forecastLabel(row.forecast?.status)}
    {row.forecast?.daysObserved != null && <small className="di-context">{row.forecast.daysObserved} / {row.forecast.historyDays} sales days</small>}</div> },
  { title: 'Projected 7-day demand', align: 'right', width: 120, render: (_, row) => rate(row.forecast?.demand7d) },
  { title: 'Units / day', align: 'right', width: 115, render: (_, row) => rate(row.forecast?.unitsPerDay) },
  { title: 'Brand Central days of cover', align: 'right', width: 145, sorter: (a,b) => compareNumbers(a.forecast?.brandDaysCover,b.forecast?.brandDaysCover), render: (_, row) => rate(row.forecast?.brandDaysCover) },
  { title: 'VC days of cover', align: 'right', width: 130, sorter: (a,b) => compareNumbers(a.forecast?.vcDaysCover,b.forecast?.vcDaysCover), render: (_, row) => rate(row.forecast?.vcDaysCover) },
  { title: 'Brand Central estimated stockout', width: 175, render: (_, row) => reportLabel(row.forecast?.brandStockoutDate) },
  { title: 'VC estimated stockout', width: 155, render: (_, row) => reportLabel(row.forecast?.vcStockoutDate) },
];

function InventoryRows({ rows, preview, initialSearch }) {
  const [tab, setTab] = useState('stock');
  const [search, setSearch] = useState(initialSearch);
  const [status, setStatus] = useState('');
  const [stock, setStock] = useState('');
  const [forecastStatus, setForecastStatus] = useState('');
  const [weekCover, setWeekCover] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter(row => (!status || row.matchStatus === status)
      && (!stock || row[stock] === 0)
      && (tab !== 'forecast' || !forecastStatus || row.forecast?.status === forecastStatus)
      && (tab !== 'forecast' || !weekCover || [row.forecast?.brandDaysCover, row.forecast?.vcDaysCover]
        .some(days => days != null && days <= 7))
      && (!term || [row.asin, row.sku, row.title].some(value => value?.toLowerCase().includes(term))));
  }, [rows, search, status, stock, forecastStatus, weekCover, tab]);
  const forecast = tab === 'forecast';
  const comparisonColumns = useMemo(() => rows.some(row => row.proposedBrandQuantity != null)
    ? [...stockColumns, { title: 'Brand Central proposed units', dataIndex: 'proposedBrandQuantity', width: 145, align: 'right', render: count }]
    : stockColumns, [rows]);
  return <section className="di-panel" aria-label="Inventory report rows">
    <Tabs activeKey={tab} onChange={key => { setTab(key); setPage(1); }} items={[
      { key: 'stock', label: 'Stock comparison' }, { key: 'forecast', label: 'Demand forecast' },
    ]}/>
    {forecast && <p className="di-muted">{preview ? 'Demand forecasts are calculated after publication.' :
      'Demand uses ordered units from the 28 complete days before the report date. Days of cover and estimated stockout dates are calculated separately for each stock report.'}</p>}
    <div className="di-toolbar">
      <Input allowClear type="search" aria-label="Search inventory" placeholder="Search ASIN, SKU or product"
        value={search} onChange={event => { setSearch(event.target.value); setPage(1); }}/>
      <Select aria-label="Filter reconciliation" value={status} onChange={value => { setStatus(value); setPage(1); }}
        options={[{ value: '', label: 'All reconciliation results' }, ...Object.entries(reasons).map(([value, [label]]) => ({ value, label }))]}/>
      <Select aria-label="Filter stock" value={stock} onChange={value => { setStock(value); setPage(1); }} options={[
        { value: '', label: 'All stock quantities' }, { value: 'brandQuantity', label: 'Brand Central zero stock' },
        { value: 'vcQuantity', label: 'VC zero stock' },
      ]}/>
      {forecast && !preview && <Select aria-label="Filter forecasts" value={forecastStatus}
        onChange={value => { setForecastStatus(value); setPage(1); }}
        options={[{ value: '', label: 'All forecasts' }, ...Object.entries(forecastStatuses).map(([value, label]) => ({ value, label }))]}/>}
      {forecast && !preview && <label><span><input type="checkbox" checked={weekCover}
        onChange={event => { setWeekCover(event.target.checked); setPage(1); }}/> 7 days of cover or less in either source</span></label>}
      <span className="di-muted">{count(filtered.length)} matching rows</span>
    </div>
    <Table size="small" columns={forecast ? forecastColumns : comparisonColumns} dataSource={filtered}
      rowKey={row => JSON.stringify([row.sku, row.asin])} scroll={{ x: forecast ? 1450 : 1080 }}
      pagination={{ current: page, pageSize, total: filtered.length, showSizeChanger: true, pageSizeOptions: [25, 50, 100],
        onChange: (next, size) => { setPage(size === pageSize ? next : 1); setPageSize(size); } }}
      locale={{ emptyText: 'No rows match these filters.' }}/>
  </section>;
}

function SellerInventory({ seller, canUpload, today, onDenied, initialDate, initialRevision, initialSearch }) {
  const [itemSearch, setItemSearch] = useState(initialSearch);
  const [asOf, setAsOf] = useState(initialDate);
  const [revision, setRevision] = useState(initialRevision);
  const [refresh, setRefresh] = useState(0);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [preview, setPreview] = useState(null);
  const [notice, setNotice] = useState('');
  const fetchLatest = useCallback(signal => dailyInventoryApi.latest(seller.id, asOf, revision, signal), [seller.id, asOf, revision]);
  const fetchHistory = useCallback(signal => dailyInventoryApi.history(seller.id, signal), [seller.id]);
  const current = useInventoryRead(fetchLatest, onDenied, refresh);
  const history = useInventoryRead(fetchHistory, onDenied, refresh);
  const snap = current.data?.snapshot;
  const report = preview || (snap ? current.data : null);
  const reportDate = preview?.reportDate || snap?.reportDate;
  function view(date, selectedRevision = null) {
    setItemSearch('');
    setPreview(null);
    setUploadOpen(false);
    setNotice('');
    setAsOf(date);
    setRevision(selectedRevision);
  }
  function published(snapshot, replayed) {
    view(snapshot.reportDate, snapshot.revision);
    const date = reportLabel(snapshot.reportDate);
    setNotice(replayed
      ? 'These files were already published as revision ' + snapshot.revision + ' for ' + date + '.'
      : 'Daily inventory published for ' + date + ' as revision ' + snapshot.revision + '.');
    setRefresh(value => value + 1);
  }
  const historyColumns = [
    { title: 'Report date (IST)', dataIndex: 'reportDate', render: reportLabel },
    { title: 'Revision', dataIndex: 'revision' },
    { title: 'Brand Central units', render: (_, row) => count(row.summary?.brandUnits) },
    { title: 'VC available units', render: (_, row) => count(row.summary?.vcUnits) },
    { title: 'Quantity differences', render: (_, row) => count(row.summary?.differentPairs) },
    { title: 'Published (IST)', dataIndex: 'publishedAt', render: value => {
      const date = new Date(value);
      return value && Number.isFinite(date.getTime()) ? date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'N/A';
    } },
    { title: '', key: 'open', render: (_, row) =>
      <Button type="link" aria-label={'View report ' + dayValue(row.reportDate) + ' revision ' + row.revision}
        onClick={() => view(dayValue(row.reportDate), row.revision)}>View report</Button> },
  ];
  return <>
    <div className="di-toolbar di-toolbar-end">
      {canUpload && <Button type={uploadOpen ? 'default' : 'primary'} icon={<Upload size={16}/>}
        onClick={() => { setItemSearch(''); setPreview(null); setUploadOpen(open => !open); setNotice(''); }}>
        {uploadOpen ? 'Close upload' : 'Upload daily reports'}
      </Button>}
      <Button icon={<RefreshCw size={16}/>} onClick={() => setRefresh(value => value + 1)}>Refresh reports</Button>
    </div>
    {notice && <Alert type="success" showIcon message={notice}/>}
    {uploadOpen && <UploadReports sellerId={seller.id} today={today} preview={preview}
      onPreview={setPreview} onPublished={published} onDenied={onDenied}/>}
    <section className="di-panel">
      <div className="di-heading-row">
        <div>
          <h2>{preview ? 'Upload preview' : revision != null ? 'Saved revision' : asOf ? 'Inventory as of ' + reportLabel(asOf) : 'Latest published inventory'}</h2>
          {reportDate && <p className="di-muted">{seller.name} · Report dated {reportLabel(reportDate)}
            {preview ? ' · Awaiting publication' : ' · Revision ' + snap.revision}</p>}
        </div>
        {!preview && <div className="di-toolbar">
          <label>View as of (IST)<input type="date" aria-label="View as of (IST)" value={asOf} max={today}
            onChange={event => view(event.target.value)}/></label>
          {asOf && <Button onClick={() => view('')}>Show latest</Button>}
        </div>}
      </div>
      {!preview && current.error && <Alert type="error" showIcon message={current.error}/>}
      {!preview && current.loading && <Spin aria-label="Loading inventory"/>}
      {preview && <div>
        <p>Confirm that these files belong to {seller.name} for {reportLabel(reportDate)}.</p>
        {!!preview.summary.brandNames?.length && <p>Brand Central brands · {preview.summary.brandNames.slice(0,8).join(', ')}{preview.summary.brandNames.length > 8 ? '…' : ''}</p>}
        {!!preview.summary.vcWarehouseNames?.length && <p>VC warehouses · {preview.summary.vcWarehouseNames.slice(0,8).join(', ')}{preview.summary.vcWarehouseNames.length > 8 ? '…' : ''}</p>}
        {preview.summary.matchedPairs === 0 && <Alert type="warning" showIcon message="No unambiguous SKU and ASIN pair appears in both reports. Check the selected seller and files before publishing."/>}
      </div>}
      {report?.summary && <>
        <Summary summary={report.summary}/>
        <div className="di-toolbar di-muted">
          <span>{count(report.summary.equalPairs)} equal pairs</span>
          <span>{count(report.summary.brandOnly)} Brand Central only</span>
          <span>{count(report.summary.vcOnly)} VC only</span>
        </div>
      </>}
      {!preview && current.data && !snap && <Empty description={asOf ? 'No published inventory on or before this date.' : 'No inventory has been published for this seller.'}/>}
    </section>
    {report && <InventoryRows key={JSON.stringify([preview?.previewHash || snap.id, itemSearch])}
      rows={report.rows || []} preview={!!preview} initialSearch={preview ? '' : itemSearch}/>}
    <section className="di-panel">
      <h2><History size={18}/> Publication history</h2>
      {history.error ? <Alert type="error" showIcon message={history.error}/> :
        <Table aria-label="Publication history" size="small" rowKey="id" columns={historyColumns} dataSource={history.data?.history || []}
          loading={!!history.loading} pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
          scroll={{ x: 900 }} locale={{ emptyText: 'No saved revisions.' }}/>}
    </section>
  </>;
}

const reportStatuses = {
  current: { label: 'On selected date', color: 'green' },
  earlier: { label: 'Earlier report', color: 'gold' },
  missing: { label: 'No report', color: 'default' },
};

function reportStatus(seller, asOfDate) {
  if (!seller.reportDate) return 'missing';
  return seller.reportDate === asOfDate ? 'current' : 'earlier';
}

const portfolioMetrics = [
  ['brandUnits', 'Brand Central units'],
  ['vcUnits', 'VC available units'],
  ['differentPairs', 'Quantity differences'],
  ['conflictingSkus', 'SKU / ASIN conflicts'],
];

function portfolioSummary(sellers, asOfDate) {
  const coverage = { current: 0, earlier: 0, missing: 0 };
  const metrics = Object.fromEntries(portfolioMetrics.map(([key]) => [key, { sum: 0n, available: 0 }]));
  let firstDate, lastDate;
  for (const seller of sellers) {
    coverage[reportStatus(seller, asOfDate)]++;
    if (!seller.reportDate) continue;
    if (!firstDate || seller.reportDate < firstDate) firstDate = seller.reportDate;
    if (!lastDate || seller.reportDate > lastDate) lastDate = seller.reportDate;
    for (const [key] of portfolioMetrics) {
      if (Number.isSafeInteger(seller[key]) && seller[key] >= 0) {
        metrics[key].sum += BigInt(seller[key]);
        metrics[key].available++;
      }
    }
  }
  return { coverage, metrics, firstDate, lastDate, reported: sellers.length - coverage.missing };
}

function PortfolioOverview({ overview, today, onDate, onRefresh, onOpen, onDenied, filters, setFilters }) {
  const { asOfDate, sellers } = overview;
  const summary = useMemo(() => portfolioSummary(sellers, asOfDate), [sellers, asOfDate]);
  const filtered = useMemo(() => {
    const term = filters.search.trim().toLowerCase();
    return sellers.filter(seller => (!filters.status || reportStatus(seller, asOfDate) === filters.status)
      && (!term || String(seller.name || seller.id).toLowerCase().includes(term)));
  }, [sellers, asOfDate, filters.status, filters.search]);
  function filterBy(change) {
    setFilters(previous => ({ ...previous, ...change, page: 1 }));
  }
  const columns = [
    { title: 'Seller', dataIndex: 'name', fixed: 'left', width: 155, render: (_, row) =>
      <Button className="di-seller-link" type="link" aria-label={'Open inventory for ' + row.name}
        onClick={() => onOpen(row.id, row.reportDate || asOfDate, row.revision)}>{row.name}</Button> },
    { title: 'Report status', key: 'status', width: 145, render: (_, row) => {
      const status = reportStatuses[reportStatus(row, asOfDate)];
      return <Tag color={status.color}>{status.label}</Tag>;
    } },
    { title: 'Report date', dataIndex: 'reportDate', width: 135, render: (date, row) => date
      ? <><span>{reportLabel(date)}</span><small className="di-context">Revision {row.revision}</small></> : 'N/A' },
    ...portfolioMetrics.map(([key, label]) => ({ title: label, dataIndex: key, align: 'right', width: 150,
      render: count, sorter: (a, b) => compareNumbers(a[key], b[key]) })),
    { title: 'Brand Central zero-stock items', dataIndex: 'brandZeroItems', align: 'right', width: 160, render: count },
    { title: 'VC zero-stock items', dataIndex: 'vcZeroItems', align: 'right', width: 145, render: count },
  ];
  return <>
    <section className="di-panel di-overview" aria-label="Inventory overview">
      <div className="di-heading-row">
        <h2>All assigned sellers</h2>
        <div className="di-toolbar">
          <label>Overview as of (IST)<input type="date" min="0001-01-01" max={today} value={asOfDate}
            onChange={event => {
              if (event.target.validity.valid) onDate(event.target.value);
              else event.target.reportValidity();
            }}/></label>
          <Button icon={<RefreshCw size={16}/>} onClick={onRefresh}>Refresh overview</Button>
        </div>
      </div>
      <p className="di-date-coverage">{summary.reported ? <>
        Latest published reports for <strong>{count(summary.reported)} of {count(sellers.length)} sellers</strong>
        {summary.firstDate === summary.lastDate ? ' · Report date ' + reportLabel(summary.firstDate)
          : ' · Report dates from ' + reportLabel(summary.firstDate) + ' to ' + reportLabel(summary.lastDate)}
      </> : 'No seller has a published report on or before ' + reportLabel(asOfDate) + '.'}</p>
      <dl className="di-metrics di-overview-metrics">{portfolioMetrics.map(([key, label]) => {
        const { available, sum } = summary.metrics[key];
        return <div key={key}><dt>{label}</dt><dd>{available ? count(sum) : 'N/A'}</dd>
          <small>{available === summary.reported ? 'Reported by ' + count(available) + (available === 1 ? ' seller' : ' sellers')
            : 'Available for ' + count(available) + ' of ' + count(summary.reported) + ' reporting sellers'}</small>
        </div>;
      })}</dl>
    </section>
    <PortfolioItemSearch key={JSON.stringify([asOfDate, sellers.map(seller => seller.id)])} asOfDate={asOfDate} onOpen={onOpen} onDenied={onDenied}/>
    <section className="di-panel" aria-label="Seller reports">
      <div className="di-heading-row"><h2>Seller reports</h2>
        <Input type="search" allowClear className="di-seller-search" aria-label="Search sellers" placeholder="Search sellers"
          value={filters.search} onChange={event => filterBy({ search: event.target.value })}/>
      </div>
      <div className="di-coverage-controls" role="group" aria-label="Filter sellers by report status">
        {[['', 'All statuses', sellers.length], ...Object.entries(reportStatuses).map(([key, value]) =>
          [key, value.label, summary.coverage[key]])].map(([key, label, total]) =>
          <button key={key} type="button" aria-label={label} aria-pressed={key === filters.status}
            onClick={() => filterBy({ status: key })}><span>{label}</span><strong>{count(total)}</strong></button>)}
      </div>
      <Table size="small" rowKey="id" dataSource={filtered} columns={columns} scroll={{ x: 1350 }}
        locale={{ emptyText: 'No sellers match these filters.' }}
        pagination={{ current: Math.min(filters.page, Math.max(1, Math.ceil(filtered.length / 15))), pageSize: 15,
          hideOnSinglePage: true, showSizeChanger: false,
          onChange: page => setFilters(previous => ({ ...previous, page })) }}/>
    </section>
  </>;
}

function InventoryDirectory() {
  const [generation, setGeneration] = useState(0);
  const [denied, setDenied] = useState('');
  const [selection, setSelection] = useState(null);
  const [asOf, setAsOf] = useState('');
  const [filters, setFilters] = useState({ status: '', search: '', page: 1 });
  const onDenied = useCallback(error => { setSelection(null); setDenied(error.message); }, []);
  const fetchOverview = useCallback(signal => dailyInventoryApi.overview(asOf, signal), [asOf]);
  const directory = useInventoryRead(fetchOverview, onDenied, generation);
  const overview = directory.data;
  const sellers = overview?.sellers || [];
  const selected = selection ? sellers.find(seller => seller.id === selection.sellerId)
    : sellers.length === 1 ? sellers[0] : null;
  const today = todayInIndia();
  const reload = () => { setDenied(''); setGeneration(value => value + 1); };
  const showPortfolio = () => { setSelection({ sellerId: '' }); reload(); };
  const openReport = (sellerId, reportDate = '', revision = null, sku = '') =>
    setSelection({ sellerId, reportDate, revision: revision ?? null, sku });
  const selectSeller = id => {
    if (id === '*') showPortfolio();
    else openReport(id, asOf);
  };
  return <main className="page-content daily-inventory">
    <header className="di-heading-row">
      <div><h1>Daily inventory</h1>{selected && !denied &&
        <Button type="link" className="di-back" icon={<ArrowLeft size={15}/>} onClick={showPortfolio}>All assigned sellers</Button>}</div>
      {!denied && sellers.length > 0 && <label>Inventory view<Select showSearch optionFilterProp="label" aria-label="Inventory seller"
        value={selected?.id || '*'} onChange={selectSeller}
        options={[{ value: '*', label: 'All assigned sellers' }, ...sellers.map(seller => ({ value: seller.id, label: seller.name }))]}/></label>}
    </header>
    {denied || directory.error ? <Alert type="error" showIcon message={denied || directory.error}
      action={<Button onClick={reload}>Retry access</Button>}/> :
      directory.loading ? <Spin aria-label="Loading assigned sellers"/> :
      selected ? <SellerInventory key={JSON.stringify([selected.id, selection?.reportDate, selection?.revision, selection?.sku])}
        seller={selected} today={today} initialDate={selection?.reportDate || ''} initialRevision={selection?.revision ?? null} initialSearch={selection?.sku || ''}
        canUpload={overview.canUpload === true} onDenied={onDenied}/> :
      sellers.length ? <PortfolioOverview overview={overview} today={today} onOpen={openReport} onDenied={onDenied}
        filters={filters} setFilters={setFilters} onRefresh={reload} onDate={setAsOf}/> :
      <Empty description="No sellers are assigned to this account."/>}
  </main>;
}

export default function InventoryPage() {
  const { user } = useAuth();
  return <InventoryDirectory key={user?.Id || user?.id || user?._id}/>;
}
