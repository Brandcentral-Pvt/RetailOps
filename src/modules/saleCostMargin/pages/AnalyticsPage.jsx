import React, { useMemo } from 'react';
import { Button, Card, Empty, Select, Statistic, Table, Tabs, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useAuth } from '../../../contexts/AuthContext';
import { useSaleCostAnalytics } from '../hooks/useSaleCostAnalytics';
import { PageHeader } from '../components/PageHeader';
import { CompleteMappedView } from '../components/CompleteMappedView';
import { formatDate, formatMoney, formatPercent, formatSignedMoney, textOrDash } from '../components/formatters';
import { CODE_TYPE_COLORS, PERMISSIONS } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const PO_COLOR = '#1677ff';
const DF_COLOR = '#722ed1';
const MARGIN_COLOR = '#13a8a8';
const money = value => formatMoney(value);
const numberSort = field => (a, b) => (a[field] ?? -Infinity) - (b[field] ?? -Infinity);
const textSort = field => (a, b) => String(a[field] || '').localeCompare(String(b[field] || ''));

const GROUP_COLUMNS = label => [
  { title: label, dataIndex: label.toLowerCase(), sorter: textSort(label.toLowerCase()) },
  { title: 'Records', dataIndex: 'recordCount', align: 'right', sorter: numberSort('recordCount') },
  { title: 'Avg MRP', dataIndex: 'avgMrp', align: 'right', render: money, sorter: numberSort('avgMrp') },
  { title: 'Avg Channel Price', dataIndex: 'avgAsp', align: 'right', render: money, sorter: numberSort('avgAsp') },
  { title: 'Avg Final Purchase Cost', dataIndex: 'avgFinalPurchaseCost', align: 'right', render: money, sorter: numberSort('avgFinalPurchaseCost') },
  { title: 'Avg Final Sale Cost', dataIndex: 'avgFinalSaleCost', align: 'right', render: money, sorter: numberSort('avgFinalSaleCost') },
  { title: 'Avg Purchase Margin', dataIndex: 'avgPurchaseMarginPct', align: 'right', render: formatPercent, sorter: numberSort('avgPurchaseMarginPct') },
  { title: 'Avg Sale Margin', dataIndex: 'avgSaleMarginPct', align: 'right', render: formatPercent, sorter: numberSort('avgSaleMarginPct') },
];

const PROFITABILITY_COLUMNS = [
  { title: 'Master SKU', dataIndex: 'masterSku', width: 190, sorter: textSort('masterSku') },
  { title: 'Product', dataIndex: 'productName', ellipsis: true, width: 240, render: textOrDash },
  { title: 'Brand', dataIndex: 'brand', width: 130, render: textOrDash, sorter: textSort('brand') },
  { title: 'Category', dataIndex: 'category', width: 140, render: textOrDash, sorter: textSort('category') },
  { title: 'ASINs', dataIndex: 'asinCount', align: 'right', width: 90, sorter: numberSort('asinCount') },
  { title: 'Avg MRP', dataIndex: 'avgMrp', align: 'right', width: 120, render: money, sorter: numberSort('avgMrp') },
  { title: 'Avg Channel Price', dataIndex: 'avgAsp', align: 'right', width: 150, render: money, sorter: numberSort('avgAsp') },
  { title: 'Avg Final Purchase Cost', dataIndex: 'avgFinalPurchaseCost', align: 'right', width: 190, render: money, sorter: numberSort('avgFinalPurchaseCost') },
  { title: 'Avg Final Sale Cost', dataIndex: 'avgFinalSaleCost', align: 'right', width: 160, render: money, sorter: numberSort('avgFinalSaleCost') },
  { title: 'Avg Purchase Margin', dataIndex: 'avgPurchaseMarginPct', align: 'right', width: 170, render: formatPercent, sorter: numberSort('avgPurchaseMarginPct') },
  { title: 'Avg Sale Margin', dataIndex: 'avgSaleMarginPct', align: 'right', width: 140, render: formatPercent, sorter: numberSort('avgSaleMarginPct'), defaultSortOrder: 'descend' },
  { title: 'Avg PO Cost', dataIndex: 'avgPoCost', align: 'right', width: 130, render: money, sorter: numberSort('avgPoCost') },
  { title: 'Avg DF Cost', dataIndex: 'avgDfCost', align: 'right', width: 130, render: money, sorter: numberSort('avgDfCost') },
];

const vendorCell = (codeField, color) => (value, record) => (value === null || value === undefined
  ? '-'
  : <>{formatMoney(value, record.currency)} <Tag color={color}>{record[codeField]}</Tag></>);

const COMPARISON_COLUMNS = [
  { title: 'ASIN', dataIndex: 'asinCode', width: 140, sorter: textSort('asinCode') },
  { title: 'Product', dataIndex: 'asinTitle', ellipsis: true, width: 300, render: textOrDash },
  { title: 'PO Cost', dataIndex: 'poCost', align: 'right', width: 190, render: vendorCell('poVendorCode', CODE_TYPE_COLORS.PO), sorter: numberSort('poCost') },
  { title: 'PO Effective', dataIndex: 'poEffectiveDate', width: 130, render: formatDate },
  { title: 'DF Cost', dataIndex: 'dfCost', align: 'right', width: 190, render: vendorCell('dfVendorCode', CODE_TYPE_COLORS.DF), sorter: numberSort('dfCost') },
  { title: 'DF Effective', dataIndex: 'dfEffectiveDate', width: 130, render: formatDate },
  { title: 'DF − PO', dataIndex: 'difference', align: 'right', width: 130, render: (value, record) => formatSignedMoney(value, record.currency), sorter: numberSort('difference') },
  { title: 'Difference %', dataIndex: 'differencePct', align: 'right', width: 130, render: formatPercent, sorter: numberSort('differencePct') },
];

function ChartCard({ title, hasData, children }) {
  return (
    <Card size="small" title={title}>
      <div className={styles.chartContainer}>
        {hasData ? <ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No data yet" />}
      </div>
    </Card>
  );
}

export function AnalyticsPage() {
  const { hasPermission } = useAuth();
  const canAnalytics = hasPermission(PERMISSIONS.ANALYTICS_VIEW);
  const canMappedView = hasPermission(PERMISSIONS.MAPPED_VIEW_VIEW);
  const analytics = useSaleCostAnalytics({ enabled: canAnalytics });
  const { marginAnalysis, masterSkuProfitability, poDfComparison, poDfAnalytics } = analytics;
  const summary = marginAnalysis?.summary;

  const brandOptions = analytics.brands;
  const categoryOptions = analytics.categories;
  const toOptions = values => values.map(value => ({ label: value, value }));

  const bothCosts = useMemo(() => poDfComparison.filter(row => row.hasPo && row.hasDf), [poDfComparison]);
  const comparisonChart = useMemo(
    () => bothCosts.slice(0, 15).map(row => ({ asin: row.asinCode, 'PO cost': row.poCost, 'DF cost': row.dfCost })),
    [bothCosts],
  );
  const poSummary = poDfAnalytics?.summary?.find(row => row.codeType === 'PO');
  const dfSummary = poDfAnalytics?.summary?.find(row => row.codeType === 'DF');

  const overview = (
    <div className={styles.pageContainer}>
      <div className={styles.metricRow}>
        <Card size="small"><Statistic title="Master SKUs with sale cost" value={summary?.totalMasterSkus ?? 0} /></Card>
        <Card size="small"><Statistic title="ASINs with sale cost" value={summary?.totalAsins ?? 0} /></Card>
        <Card size="small"><Statistic title="Avg purchase margin" value={formatPercent(summary?.avgPurchaseMarginPct)} /></Card>
        <Card size="small"><Statistic title="Avg sale margin" value={formatPercent(summary?.avgSaleMarginPct)} /></Card>
        <Card size="small"><Statistic title="Avg MRP" value={money(summary?.avgMrp)} /></Card>
        <Card size="small"><Statistic title="Avg channel price" value={money(summary?.avgAsp)} /></Card>
        <Card size="small"><Statistic title="Avg final purchase cost" value={money(summary?.avgFinalPurchaseCost)} /></Card>
        <Card size="small"><Statistic title="Avg final sale cost" value={money(summary?.avgFinalSaleCost)} /></Card>
      </div>

      <div className={styles.chartRow}>
        <ChartCard title="Products by sale margin" hasData={(marginAnalysis?.marginDistribution || []).length > 0}>
          <BarChart data={marginAnalysis?.marginDistribution || []}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="marginBand" />
            <YAxis allowDecimals={false} />
            <Tooltip />
            <Bar dataKey="count" name="Products" fill={MARGIN_COLOR} />
          </BarChart>
        </ChartCard>
        <ChartCard title="PO vs DF cost — largest differences" hasData={comparisonChart.length > 0}>
          <BarChart data={comparisonChart} layout="vertical" margin={{ left: 24 }}>
            <CartesianGrid strokeDasharray="3 3" horizontal={false} />
            <XAxis type="number" />
            <YAxis type="category" dataKey="asin" width={100} tick={{ fontSize: 11 }} />
            <Tooltip formatter={value => money(value)} />
            <Legend />
            <Bar dataKey="PO cost" fill={PO_COLOR} />
            <Bar dataKey="DF cost" fill={DF_COLOR} />
          </BarChart>
        </ChartCard>
      </div>

      <div className={styles.metricRow}>
        <Card size="small"><Statistic title="ASINs with PO cost" value={poSummary?.uniqueAsins ?? 0} /></Card>
        <Card size="small"><Statistic title="Avg PO cost" value={money(poSummary?.avgCostPrice)} /></Card>
        <Card size="small"><Statistic title="ASINs with DF cost" value={dfSummary?.uniqueAsins ?? 0} /></Card>
        <Card size="small"><Statistic title="Avg DF cost" value={money(dfSummary?.avgCostPrice)} /></Card>
        <Card size="small"><Statistic title="ASINs with both" value={bothCosts.length} /></Card>
      </div>

      <Card size="small" title="By brand">
        <Table size="small" rowKey="brand" columns={GROUP_COLUMNS('Brand')} dataSource={marginAnalysis?.byBrand || []} pagination={{ pageSize: 10, hideOnSinglePage: true }} scroll={{ x: 'max-content' }} />
      </Card>
      <Card size="small" title="By category">
        <Table size="small" rowKey="category" columns={GROUP_COLUMNS('Category')} dataSource={marginAnalysis?.byCategory || []} pagination={{ pageSize: 10, hideOnSinglePage: true }} scroll={{ x: 'max-content' }} />
      </Card>
    </div>
  );

  return (
    <div className={styles.pageContainer}>
      <PageHeader
        title="Analytics"
        description="Margins from the current sale cost data and PO vs DF cost per ASIN. Figures use the latest upload for each product."
        error={analytics.error}
        actions={canAnalytics ? <Button icon={<ReloadOutlined />} loading={analytics.loading} onClick={analytics.reload}>Refresh</Button> : null}
      />

      <Tabs
        destroyOnHidden
        items={[
          ...(canAnalytics ? [
            {
              key: 'overview',
              label: 'Margin overview',
              children: (
                <div className={styles.pageContainer}>
                  <div className={styles.filterRow}>
                    <Select allowClear showSearch placeholder="Brand" className={styles.select} options={toOptions(brandOptions)} value={analytics.filters.brand} onChange={brand => analytics.setFilters({ brand })} />
                    <Select allowClear showSearch placeholder="Category" className={styles.select} options={toOptions(categoryOptions)} value={analytics.filters.category} onChange={category => analytics.setFilters({ category })} />
                    {(analytics.filters.brand || analytics.filters.category) && (
                      <Typography.Text type="secondary">Filters apply to marketplace cost metrics only (PO/DF totals stay ASIN-wide).</Typography.Text>
                    )}
                  </div>
                  {overview}
                </div>
              ),
            },
            {
              key: 'profitability',
              label: 'Master SKU profitability',
              children: (
                <Table tableLayout="fixed" size="small" rowKey="masterSkuId" loading={analytics.loading} columns={PROFITABILITY_COLUMNS} dataSource={masterSkuProfitability} scroll={{ x: 1980 }} pagination={{ pageSize: 25, showSizeChanger: true, showTotal: total => `${total} Master SKUs` }} />
              ),
            },
            {
              key: 'comparison',
              label: 'PO vs DF comparison',
              children: (
                <Table tableLayout="fixed" size="small" rowKey="asinCode" loading={analytics.loading} columns={COMPARISON_COLUMNS} dataSource={poDfComparison} scroll={{ x: 1340 }} pagination={{ pageSize: 25, showSizeChanger: true, showTotal: total => `${total} ASINs` }} />
              ),
            },
          ] : []),
          ...(canMappedView ? [
            {
              key: 'mapped',
              label: 'Complete mapped view',
              children: <CompleteMappedView brands={brandOptions} categories={categoryOptions} />,
            },
          ] : []),
        ]}
      />
    </div>
  );
}

export default AnalyticsPage;
