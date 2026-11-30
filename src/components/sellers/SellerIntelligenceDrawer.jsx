import React, { useEffect, useState } from 'react';
import { Alert, Button, Drawer, Empty, Pagination, Skeleton, Tag } from 'antd';
import { ArrowUpRight, BarChart3, ClipboardList, Package, RefreshCw, Target, TrendingUp } from 'lucide-react';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import { useAuth } from '../../contexts/AuthContext';
import { useDateRange } from '../../contexts/DateRangeContext';
import ReportDateRangePicker from '../common/ReportDateRangePicker';
import { getSellerIntelligence } from '../../services/sellerIntelligenceApi';
import { sellerSourceHref } from '../../utils/sellerSourceLinks.mjs';
import { dashboardPrincipal } from '../../utils/dashboardScope.mjs';
import { formatAdsValue } from '../../pages/ads/adsNumberFormat.mjs';
import { formatRecordedSellerTimestamp } from './sellerPresentation.mjs';
import styles from './SellerIntelligenceDrawer.module.css';

const SECTION_STATES = new Set(['ready', 'partial', 'empty', 'restricted', 'not_applicable', 'unavailable']);
const SECTION_LABELS = { ready: 'Available', partial: 'Partial evidence', empty: 'No records', restricted: 'Access restricted', not_applicable: 'Not applicable', unavailable: 'Unavailable' };
const SEVERITY_LABELS = { critical: 'Critical issues', attention: 'Needs attention', unknown: 'Insufficient evidence', healthy: 'Healthy', paused: 'Seller paused' };
const TARGET_LABELS = { unknown: 'Insufficient evidence', not_started: 'Not started', met: 'Target met', below_target: 'Below target', in_progress: 'In progress', over_limit: 'Over limit', within_limit: 'Within limit' };
const SOURCES = { gms: ['GMS Tracker', 'gms_tracker_view'], ads: ['Ads Intelligence', 'adsreport_view'], targets: ['Target workspace', 'monthlyreport_view'], tasks: ['Task operations', 'tasks_view'] };
const money = (value, currency = 'INR') => formatAdsValue(value, 'money', currency);
const count = value => formatAdsValue(value, 'count');
const rate = (value, unit = '%') => formatAdsValue(value, unit);
const known = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const calendarDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? dayjs(value.slice(0, 10)).format('DD MMM YYYY') : 'Not recorded';
const rangeLabel = period => period?.startDate && period?.endDate ? `${calendarDate(period.startDate)} to ${calendarDate(period.endDate)}` : 'Not recorded';
const stateColor = value => ['ready', 'healthy', 'current', 'met', 'within_limit'].includes(value) ? 'success' : ['critical', 'over_limit', 'below_target'].includes(value) ? 'error' : ['partial', 'stale', 'attention'].includes(value) ? 'warning' : 'default';
const compactAxis = value => Math.abs(value) >= 1e7 ? `${(value / 1e7).toFixed(1)}Cr` : Math.abs(value) >= 1e5 ? `${(value / 1e5).toFixed(1)}L` : Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(0)}k` : count(value);

function validateSnapshot(data, id, from, to) {
  if (!data || data.seller?.id !== id || data.period?.startDate !== from || data.period?.endDate !== to || !data.health || !data.permissions) {
    throw new Error('The seller intelligence response does not match this seller and reporting period. Please retry.');
  }
  for (const name of ['gms', 'ads', 'targets', 'catalog', 'tasks']) {
    const section = data.sections?.[name];
    if (!section || !SECTION_STATES.has(section.status) || !Object.hasOwn(section, 'data')) throw new Error('The seller intelligence response is incomplete. Please retry.');
  }
  return data;
}

function Metric({ label, value, unit = 'count', currency, previous, change, coverage, help }) {
  const format = v => unit === 'money' ? money(v, currency) : unit === 'count' ? count(v) : rate(v, unit);
  return <div className={styles.metric}>
    <span className={styles.metricLabel}>{label}</span>
    <strong>{format(value)}</strong>
    {coverage && coverage !== 'complete' && <span className={styles.metricNote}>{coverage === 'partial' ? 'Some records lack this metric' : coverage === 'incompatible_coverage' ? 'Source coverage does not match' : 'Metric not recorded'}</span>}
    {previous !== undefined && <span className={styles.previous}>Previous: {format(previous)}</span>}
    {known(change) && <span className={styles.change}>{formatAdsValue(change, '%', null, { signed: true })} vs previous period</span>}
    {help && <span className={styles.metricNote}>{help}</span>}
  </div>;
}

function Section({ name, title, icon: Icon, section, description, action, onRetry, children, loading = false, error }) {
  const available = ['ready', 'partial', 'empty'].includes(section?.status) && section?.data;
  return <section className={styles.section} data-testid={`seller-intelligence-${name}`} aria-labelledby={`seller-intelligence-${name}-heading`}>
    <div className={styles.sectionHeading}><div><h3 id={`seller-intelligence-${name}-heading`}><Icon size={17} aria-hidden="true" />{title}</h3>{description && <p>{description}</p>}</div><div className={styles.sectionActions}>
      <Tag color={stateColor(section?.status)}>{SECTION_LABELS[section?.status] || 'Unavailable'}</Tag>{action}
    </div></div>
    {loading ? <Skeleton active paragraph={{ rows: 4 }} /> : error ? <Alert type="error" showIcon title="Targets could not be refreshed" description={error} action={<Button onClick={onRetry}>Retry seller intelligence</Button>} /> : <>
      {section?.message && <div className={styles.sectionNotice} role={section.status === 'unavailable' ? 'alert' : 'note'}>{section.message}</div>}
      {available ? children : <div className={styles.sectionEmpty}>
        <p>{section?.status === 'restricted' ? 'Your current access does not include this source.' : section?.status === 'not_applicable' ? 'This source is not configured for this seller.' : section?.status === 'empty' ? 'No records were found for this seller and scope.' : 'This source could not be loaded. Other sections remain available.'}</p>
        {section?.status === 'unavailable' && <Button size="small" onClick={onRetry}>Retry seller intelligence</Button>}
      </div>}
    </>}
  </section>;
}

function Coverage({ coverage, freshness }) {
  const current = coverage?.current;
  const previous = coverage?.previous;
  const freshnessLabels = { current: 'Current', partial: 'Partial recent coverage', stale: 'Stale', unknown: 'Unknown', not_applicable: 'Not applicable' };
  return <div className={styles.coverage}>
    {current && <span><strong>{count(current.observedDays)} / {count(current.expectedDays)}</strong> selected reporting days observed</span>}
    {previous && <span><strong>{count(previous.observedDays)} / {count(previous.expectedDays)}</strong> previous reporting days observed</span>}
    {freshness && <span><Tag color={stateColor(freshness.state)}>{freshnessLabels[freshness.state] || 'Unknown'}</Tag>Latest observed report: <strong>{calendarDate(freshness.latestDate)}</strong></span>}
    {freshness && known(freshness.expectedDays) && <span>Recent source coverage: <strong>{count(freshness.observedDays)} / {count(freshness.expectedDays)}</strong> completed days{known(freshness.lagDays) ? `; ${count(freshness.lagDays)} calendar days since the latest report` : ''}</span>}
    <p>Missing observations are not zero activity. Comparisons require complete, compatible evidence in both periods. Freshness reflects recent source observations, independently of the reporting dates above.</p>
  </div>;
}

function DailyTrend({ rows, period, series, currency, label }) {
  const observed = new Map((Array.isArray(rows) ? rows : []).map(row => [row.date, row]));
  const days = [];
  const start = Date.parse(`${period.startDate}T00:00:00Z`);
  const end = Date.parse(`${period.endDate}T00:00:00Z`);
  for (let time = start; time <= end && days.length < 366; time += 86400000) {
    const date = new Date(time).toISOString().slice(0, 10);
    const row = observed.get(date);
    days.push({ date, ...Object.fromEntries(series.map(item => [item.key, row?.[item.key] ?? null])) });
  }
  const hasPoints = days.some(row => series.some(item => known(row[item.key])));
  if (!hasPoints) return <div className={styles.noTrend}>No daily observations are available for this period.</div>;
  return <div className={styles.trend}>
    <h4>{label}</h4>
    <div className={styles.chart} aria-label={label}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <LineChart data={days} margin={{ top: 10, right: 12, left: 0, bottom: 4 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 3" />
          <XAxis dataKey="date" tickFormatter={date => dayjs(date).format('DD MMM')} minTickGap={36} tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
          <YAxis tickFormatter={compactAxis} width={55} tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
          <Tooltip labelFormatter={calendarDate} formatter={(value, name) => [money(value, currency), name]} contentStyle={{ borderRadius: 10, fontSize: 12, border: '1px solid #e2e8f0' }} />
          <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} iconType="plainline" />
          {series.map(item => <Line key={item.key} dataKey={item.key} name={item.label} stroke={item.color} strokeWidth={2} type="linear" connectNulls={false}
            dot={({ cx, cy, index, payload }) => {
              if (!known(payload?.[item.key]) || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
              // An isolated observation has no line segment. Keep its marker at
              // every range length so real observations never become blank gaps.
              const isolated = !known(days[index - 1]?.[item.key]) && !known(days[index + 1]?.[item.key]);
              if (days.length >= 15 && !isolated) return null;
              return <circle key={`${item.key}-${index}`} cx={cx} cy={cy} r={3} fill={item.color} stroke="#fff" strokeWidth={1}
                data-testid="seller-intelligence-observation-point" data-series={item.key} data-date={payload.date} data-value={payload[item.key]} />;
            }} activeDot={{ r: 4 }} isAnimationActive={false} />)}
        </LineChart>
      </ResponsiveContainer>
    </div>
    <p className={styles.caption}>Chart gaps indicate missing observations.</p>
    <details className={styles.dailyDetails}><summary>View daily observations</summary><div className={styles.dailyTable} tabIndex={0} aria-label={`${label} daily observations`}>
      <table><thead><tr><th scope="col">Date</th>{series.map(item => <th scope="col" key={item.key}>{item.label}</th>)}</tr></thead><tbody>{days.map(row => <tr key={row.date}><th scope="row">{calendarDate(row.date)}</th>{series.map(item => <td key={item.key}>{money(row[item.key], currency)}</td>)}</tr>)}</tbody></table>
    </div></details>
  </div>;
}

function Health({ health }) {
  const risks = Array.isArray(health.risks) ? health.risks : [];
  return <section className={styles.health} data-status={health.status} data-testid="seller-intelligence-health" aria-labelledby="seller-intelligence-health-heading">
    <div className={styles.healthSummary}><div><span className={styles.eyebrow}>Current operational assessment</span><h2 id="seller-intelligence-health-heading">{SEVERITY_LABELS[health.status] || 'Insufficient evidence'}</h2><p>Based on the latest recorded catalog, reporting coverage and task evidence.</p></div><div className={styles.score}><strong>{known(health.score) ? count(health.score) : 'N/A'}</strong><span>Health score / 100</span></div></div>
    {!health.assessmentComplete && <p className={styles.evidenceNotice}>The assessment is incomplete. Missing or restricted evidence cannot confirm a healthy seller.</p>}
    {health.status === 'paused' && <p className={styles.evidenceNotice}>This seller is paused. Historical performance remains available; the operational assessment does not imply active trading.</p>}
    {risks.length > 0 && <ul className={styles.riskList}>{risks.map((risk, index) => <li key={`${risk.code}-${index}`}><Tag color={risk.severity === 'critical' ? 'error' : risk.severity === 'warning' ? 'warning' : 'default'}>{risk.severity === 'critical' ? 'Critical' : risk.severity === 'warning' ? 'Attention' : 'Evidence gap'}</Tag><div><strong>{risk.message}</strong><span>{risk.action}</span></div></li>)}</ul>}
    <details className={styles.method}><summary>How this assessment is calculated</summary><p>Policy {health.policyVersion || 'Not recorded'}. The score uses recorded stock availability, catalog freshness, and GMS and Ads reporting coverage. It is not a profitability score or a live stock guarantee.</p><p>Available evidence: {count(health.observedWeight)} of {count(health.maxWeight)} weighted points. A score requires at least {count(health.policy?.minScoreWeight)} points of evidence. Task findings can raise the operational risk level independently of the score.</p>{health.missingSections?.length > 0 && <p>Missing evidence: {health.missingSections.map(value => ({ gms: 'GMS', ads: 'Ads', catalog: 'catalog', tasks: 'tasks', targets: 'targets' })[value] || value).join(', ')}.</p>}</details>
  </section>;
}

function Targets({ data, onPageChange, loading }) {
  const rows = Array.isArray(data?.items) ? data.items : [];
  const pagination = data?.pagination;
  return <>
    {!rows.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No target plans overlap these reporting dates." /> : <div className={styles.targetList}>{rows.map(target => {
      const percentage = target.goalType === 'ACOS';
      const format = value => percentage ? rate(value) : target.currency ? money(value, target.currency) : count(value);
      const verifiedCurrency = percentage || Boolean(target.currency);
      const title = { GMS: 'GMS revenue target', ADS: 'Ad spend budget', ACOS: 'ACoS ceiling' }[target.goalType] || target.goalType;
      return <article key={target.id} className={styles.targetItem}><div className={styles.targetHeading}><div><strong>{title}</strong><span>{calendarDate(target.period?.start)} to {calendarDate(target.period?.end)}</span></div><Tag color={stateColor(target.status)}>{TARGET_LABELS[target.status] || 'Unknown'}</Tag></div>
        <dl className={styles.targetValues}><div><dt>{percentage ? 'Ceiling' : target.goalType === 'ADS' ? 'Budget' : 'Target'}</dt><dd>{format(target.targetValue)}</dd></div><div><dt>Verified actual</dt><dd>{format(verifiedCurrency ? target.actual : null)}</dd></div><div><dt>{target.goalType === 'ADS' ? 'Budget used' : 'Progress'}</dt><dd>{percentage ? 'Not applicable' : rate(verifiedCurrency ? target.progressPct : null)}</dd></div></dl>
        {verifiedCurrency && target.actual == null && known(target.observedActual) && <p className={styles.targetNote}>Observed partial actual: {format(target.observedActual)}. This does not establish target achievement.</p>}
        {target.calculationStatus === 'unsupported_precision' && <p className={styles.targetNote}>The target value exceeds the supported calculation range. Its amount is displayed exactly; progress is unavailable.</p>}
        {target.calculationStatus === 'invalid_target' && <p className={styles.targetNote}>The target amount must be greater than zero before progress can be evaluated.</p>}
        {!percentage && !target.currency && <p className={styles.targetNote}>Currency unverified. The planned amount is shown without a currency. Actuals and progress require a configured reporting currency.</p>}
        <p className={styles.targetNote}>{target.sourceStatus === 'restricted' ? 'Source access is required to verify this target.' : target.sourceStatus === 'not_applicable' ? 'The required source is not configured for this seller.' : `${count(target.coverage?.coveredDays)} of ${count(target.coverage?.expectedDays)} expected days observed${target.through ? ` through ${calendarDate(target.through)}` : ''}.`}</p>
      </article>;
    })}</div>}
    {pagination && pagination.total > pagination.limit && <div className={styles.targetPagination}><span>{count(pagination.total)} target plans</span><Pagination size="small" simple current={pagination.page} pageSize={pagination.limit} total={pagination.total} showSizeChanger={false} disabled={loading} onChange={onPageChange} /></div>}
  </>;
}

export default function SellerIntelligenceDrawer({ seller, onClose, refreshKey = 0, canViewCatalog = false, onOpenCatalog }) {
  const id = seller?._id || seller?.id;
  const { user } = useAuth();
  const { startDate, endDate, updateDateRange } = useDateRange();
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState(0);
  const [paging, setPaging] = useState({ key: '', page: 1 });
  const [result, setResult] = useState({ key: '', baseKey: '', data: null, error: null });
  const from = dayjs(startDate).format('YYYY-MM-DD');
  const to = dayjs(endDate).format('YYYY-MM-DD');
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  const validRange = Number.isInteger(days) && days >= 1 && days <= 366 && from >= '2000-01-01' && to <= '2099-12-31';
  const principal = dashboardPrincipal(user);
  const baseKey = JSON.stringify([principal, id, from, to, refreshKey, attempt]);
  const targetPage = paging.key === baseKey ? paging.page : 1;
  const key = JSON.stringify([baseKey, targetPage]);
  const data = result.baseKey === baseKey ? result.data : null;
  const error = result.key === key ? result.error : null;
  const loading = validRange && result.key !== key;
  const retry = () => setAttempt(value => value + 1);
  const permissions = Array.isArray(user?.permissions) ? user.permissions : [];
  const can = permission => permissions.includes('*') || permissions.includes(permission);

  useEffect(() => {
    if (!validRange) return undefined;
    const controller = new AbortController();
    getSellerIntelligence(id, { startDate: from, endDate: to, targetPage }, { signal: controller.signal }).then(response => {
      if (controller.signal.aborted) return;
      const snapshot = validateSnapshot(response, id, from, to);
      setResult({ key, baseKey, data: snapshot, error: null });
    }).catch(error => {
      if (!controller.signal.aborted) setResult(previous => ({ key, baseKey, data: ![401, 403, 404].includes(error.status) && previous.baseKey === baseKey ? previous.data : null, error: error.message || 'Seller intelligence could not be loaded.' }));
    });
    return () => controller.abort();
  }, [id, from, to, targetPage, key, baseKey, validRange]);

  const sourceAction = name => {
    const source = SOURCES[name];
    if (!source || !data?.permissions?.[name] || data.sections[name]?.status === 'restricted' || !can(source[1]) || name === 'targets' && !can('targets_view')) return null;
    const adsContext = data.sections.ads.data;
    if (name === 'ads' && (!adsContext?.marketplace || !adsContext?.currency)) return null;
    const href = sellerSourceHref(name, { sellerId: id, startDate: from, endDate: to, ...(name === 'ads' ? { marketplace: adsContext.marketplace, currency: adsContext.currency } : {}) });
    return href ? <Button type="link" size="small" aria-label={`Open ${source[0]} for ${seller.name}`} icon={<ArrowUpRight size={14} aria-hidden="true" />} onClick={() => { onClose(); navigate(href); }}>Open {source[0]}</Button> : null;
  };
  const gms = data?.sections.gms.data;
  const ads = data?.sections.ads.data;
  const catalog = data?.sections.catalog.data;
  const tasks = data?.sections.tasks.data;
  const amount = (source, metric) => source?.exactTotals?.[metric] ?? source?.totals?.[metric];

  return <Drawer open onClose={onClose} size="min(1040px, 100vw)" destroyOnHidden rootClassName={styles.drawer}
    title={`Seller intelligence: ${seller?.name || 'Storefront'}`}
    extra={<Button aria-label="Refresh seller intelligence" icon={<RefreshCw size={15} aria-hidden="true" />} loading={loading} disabled={!validRange} onClick={retry} />}
    footer={<div className={styles.footer}><span>{data?.asOf ? `Snapshot recorded ${formatRecordedSellerTimestamp(data.asOf)} business time` : 'Seller performance and current operational evidence'}</span><Button onClick={onClose}>Close seller intelligence</Button></div>}>
    <div className={styles.workspace} data-testid="seller-intelligence" aria-busy={loading}>
      <div className={styles.toolbar}><div className={styles.identity}><span className={styles.eyebrow}>{data?.seller.marketplace || seller.marketplace || 'Storefront'}</span><strong>{data?.seller.name || seller.name}</strong><span>{data?.seller.externalSellerId || seller.sellerId || 'No external seller ID'}</span></div><div className={styles.range}><label htmlFor="seller-intelligence-range">Performance reporting dates</label><ReportDateRangePicker idPrefix="seller-intelligence-range" startDate={startDate} endDate={endDate} onDateRangeChange={updateDateRange} maxDays={366} popupClassName={styles.datePopup} ariaLabel="Seller intelligence reporting dates" /></div></div>
      <div className={styles.body} data-testid="seller-intelligence-scroll">
        {!validRange ? <Alert type="warning" showIcon title="Choose a reporting range of up to 366 days" description="The date range is shared with GMS and Ads. Select a valid range to load seller intelligence." /> : !data && loading ? <div role="status" aria-label="Loading seller intelligence"><Skeleton active paragraph={{ rows: 4 }} /><Skeleton active paragraph={{ rows: 7 }} /></div> : !data && error ? <Alert role="alert" type="error" showIcon title="Seller intelligence is unavailable" description={error} action={<Button onClick={retry}>Retry seller intelligence</Button>} /> : !data ? <Empty description="Seller intelligence is unavailable." /> : <>
          <Health health={data.health} />
          <div className={styles.periodNote}><strong>Performance: {rangeLabel(data.period)}</strong><span>Compared with {rangeLabel(data.comparisonPeriod)}, the previous {count(data.period.days)} calendar days.</span></div>
          <Section name="gms" title="GMS performance" icon={TrendingUp} section={data.sections.gms} action={sourceAction('gms')} onRetry={retry} description="Ordered and shipped performance from GMS observations.">
            {gms && <><div className={styles.metricGrid}><Metric label="Ordered revenue" value={gms.totals?.orderedRevenue} unit="money" currency={gms.currency} previous={gms.previous?.orderedRevenue} change={gms.changePct?.orderedRevenue} /><Metric label="Ordered units" value={gms.totals?.orderedUnits} previous={gms.previous?.orderedUnits} change={gms.changePct?.orderedUnits} /><Metric label="Shipped revenue" value={gms.totals?.shippedRevenue} unit="money" currency={gms.currency} previous={gms.previous?.shippedRevenue} change={gms.changePct?.shippedRevenue} /><Metric label="Customer returns" value={gms.totals?.customerReturns} previous={gms.previous?.customerReturns} change={gms.changePct?.customerReturns} /></div><Coverage coverage={gms.coverage} freshness={gms.freshness} /><DailyTrend rows={gms.trend} period={data.period} series={[{ key: 'orderedRevenue', label: 'Ordered revenue', color: '#1976d2' }]} currency={gms.currency} label="Daily GMS ordered revenue" /></>}
          </Section>
          <Section name="ads" title="Advertising performance" icon={BarChart3} section={data.sections.ads} action={sourceAction('ads')} onRetry={retry} description="Advertising report values in the seller's configured marketplace and currency.">
            {ads && <><div className={styles.metricGrid}>{[['spend', 'Ad spend'], ['adSales', 'Ad sales'], ['totalSales', 'Total sales'], ['organicSales', 'Organic sales']].map(([metric, label]) => <Metric key={metric} label={label} value={amount(ads, metric)} unit="money" currency={ads.currency} previous={ads.previous?.totals?.[metric]} change={ads.changePct?.[metric]} coverage={ads.metricCoverage?.[metric]?.status} />)}</div>
              <div className={styles.ratioGrid}>{[['acos', 'ACoS', '%'], ['tacos', 'TACoS', '%'], ['roas', 'ROAS', 'x'], ['ctr', 'CTR', '%'], ['cpc', 'CPC', 'money'], ['cvr', 'Conversion rate', '%']].map(([metric, label, unit]) => <Metric key={metric} label={label} value={ads.ratios?.[metric]} unit={unit} currency={ads.currency} coverage={ads.ratioCoverage?.[metric]} />)}</div>
              <p className={styles.definition}>TACoS = ad spend ÷ canonical total sales × 100. GMS ordered revenue is reported separately.</p>
              <div className={styles.volumeGrid}>{[['orders', 'Orders'], ['impressions', 'Impressions'], ['clicks', 'Clicks'], ['conversions', 'Conversions'], ['units', 'Units']].map(([metric, label]) => <Metric key={metric} label={label} value={amount(ads, metric)} coverage={ads.metricCoverage?.[metric]?.status} />)}</div>
              <Coverage coverage={ads.coverage} freshness={ads.freshness} /><DailyTrend rows={ads.trend} period={data.period} series={[{ key: 'totalSales', label: 'Total sales', color: '#1976d2' }, { key: 'spend', label: 'Ad spend', color: '#d97706' }]} currency={ads.currency} label="Daily advertising sales and spend" /></>}
          </Section>
          <Section name="targets" title="Targets" icon={Target} section={data.sections.targets} action={sourceAction('targets')} onRetry={retry} loading={loading} error={error} description="Full target periods overlapping the selected dates. Actuals cover the target period through today or its end, not just the selected dates.">
            <Targets data={data.sections.targets.data} loading={loading} onPageChange={page => setPaging({ key: baseKey, page })} />
          </Section>
          <div className={styles.periodNote}><strong>Current operations</strong><span>Catalog and task evidence use the database business clock. They do not change with the performance reporting dates.</span></div>
          <Section name="catalog" title="Catalog health" icon={Package} section={data.sections.catalog} onRetry={retry} description="Recorded catalog rows and last-reported availability." action={canViewCatalog && data.permissions.catalog && <Button type="link" size="small" aria-label={`Open catalog for ${seller.name}`} icon={<ArrowUpRight size={14} aria-hidden="true" />} onClick={() => onOpenCatalog?.(seller)}>Open catalog</Button>}>
            {catalog && <><div className={styles.metricGrid}><Metric label="Total catalog rows" value={catalog.totalRows} /><Metric label="Active catalog rows" value={catalog.activeRows} /><Metric label="Out of stock" value={catalog.outOfStockRows} help={`${count(catalog.knownStockRows)} active rows have recognized availability`} /><Metric label="Out-of-stock rate" value={catalog.outOfStockPct} unit="%" help="Among active rows with known availability" /></div><div className={styles.catalogDetails}><span>Inactive rows <strong>{count(catalog.inactiveRows)}</strong></span><span>Unknown stock status <strong>{count(catalog.unknownStockRows)}</strong></span><span>Fresh active rows <strong>{count(catalog.freshRows)}</strong></span><span>Stale active rows <strong>{count(catalog.staleRows)}</strong></span><span>Unknown refresh time <strong>{count(catalog.unknownRefreshRows)}</strong></span><span>Latest catalog observation <strong>{formatRecordedSellerTimestamp(catalog.lastScrapedAt)}</strong></span></div><p className={styles.caption}>Freshness threshold: {count(data.health.policy?.staleHours)} hours. These are recorded row counts, not live stock quantities.</p></>}
          </Section>
          <Section name="tasks" title="Current tasks" icon={ClipboardList} section={data.sections.tasks} action={sourceAction('tasks')} onRetry={retry} description="Current open work and completed work in the last 30 days.">
            {tasks && <><div className={styles.metricGrid}><Metric label="Open tasks" value={tasks.open} /><Metric label="Overdue tasks" value={tasks.overdue} /><Metric label="SLA breached" value={tasks.slaBreached} /><Metric label="Completed in 30 days" value={tasks.completed30d} /></div><div className={styles.catalogDetails}><span>On-time completion <strong>{rate(tasks.onTimePct)}</strong></span><span>Completed with a due date <strong>{count(tasks.completedWithDue30d)}</strong></span><span>Reworked completions <strong>{count(tasks.reworked30d)}</strong></span></div>
              {Array.isArray(tasks.items) && tasks.items.length > 0 ? <><h4 className={styles.listTitle}>Open tasks with the earliest due dates</h4><ul className={styles.taskList}>{tasks.items.map(task => <li key={task.id}><div><strong>{task.title || 'Untitled task'}</strong><span>Due {formatRecordedSellerTimestamp(task.dueDate, 'date not recorded')}</span></div><div><Tag>{String(task.status || 'Unknown').replace(/_/g, ' ')}</Tag><Tag color={task.priority === 'CRITICAL' ? 'error' : task.priority === 'HIGH' ? 'warning' : 'default'}>{task.priority || 'Priority not recorded'}</Tag></div></li>)}</ul><p className={styles.caption}>Showing up to {count(tasks.sampleLimit)} open tasks. Counts above cover all authorized tasks for this seller.</p></> : <p className={styles.caption}>No open tasks are recorded for this seller.</p>}</>}
          </Section>
        </>}
      </div>
    </div>
  </Drawer>;
}
