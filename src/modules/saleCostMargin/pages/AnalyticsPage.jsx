import React, { useState, useCallback, useMemo } from 'react';
import dayjs from 'dayjs';
import {
  Row,
  Col,
  Card,
  DatePicker,
  Button,
  Table,
  Tag,
  Spin,
  Alert,
  message,
  Space,
} from 'antd';
import {
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import {
  DollarCircleOutlined,
  ShoppingCartOutlined,
  PercentageOutlined,
  RiseOutlined,
  FallOutlined,
  BarChartOutlined,
  PieChartOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useSaleCostAnalytics } from '../hooks/useSaleCostAnalytics';
import styles from './SaleCostMarginPages.module.css';

const { RangePicker } = DatePicker;

const BAND_COLORS = ['#ff4d4f', '#fa8c16', '#faad14', '#a0d911', '#52c41a', '#13c2c2'];

const formatCurrency = (value) =>
  value !== null && value !== undefined && Number.isFinite(Number(value))
    ? `₹${Number(value).toFixed(2)}`
    : '-';

const formatPercent = (value) =>
  value !== null && value !== undefined && Number.isFinite(Number(value))
    ? `${Number(value).toFixed(2)}%`
    : '-';

export function AnalyticsPage() {
  const {
    marginAnalysis,
    masterSkuProfitability,
    poDfComparison,
    loading,
    error,
    filters,
    fetchAllAnalytics,
    updateFilters,
  } = useSaleCostAnalytics();

  const [dateRange, setDateRange] = useState([null, null]);

  const handleDateChange = useCallback(
    (dates) => {
      setDateRange(dates || [null, null]);
      if (dates && dates[0] && dates[1]) {
        updateFilters({
          dateFrom: dates[0].format('YYYY-MM-DD'),
          dateTo: dates[1].format('YYYY-MM-DD'),
        });
      } else {
        updateFilters({ dateFrom: '', dateTo: '' });
      }
    },
    [updateFilters]
  );

  const handleRefresh = useCallback(() => {
    fetchAllAnalytics(filters);
    message.success('Analytics refreshed');
  }, [fetchAllAnalytics, filters]);

  const summary = marginAnalysis?.summary || null;

  const metrics = useMemo(() => {
    if (!summary) {
      return [
        { label: 'Avg Purchase Margin', value: 'N/A', icon: <PercentageOutlined style={{ color: '#1890ff', fontSize: 24 }} /> },
        { label: 'Avg Sale Margin', value: 'N/A', icon: <DollarCircleOutlined style={{ color: '#52c41a', fontSize: 24 }} /> },
        { label: 'Total Master SKUs', value: 0, icon: <ShoppingCartOutlined style={{ color: '#722ed1', fontSize: 24 }} /> },
        { label: 'Total ASINs', value: 0, icon: <BarChartOutlined style={{ color: '#fa8c16', fontSize: 24 }} /> },
      ];
    }

    return [
      {
        label: 'Avg Purchase Margin',
        value: summary.avgPurchaseMarginPct !== null && summary.avgPurchaseMarginPct !== undefined
          ? `${Number(summary.avgPurchaseMarginPct).toFixed(2)}%`
          : 'N/A',
        icon: <PercentageOutlined style={{ color: '#1890ff', fontSize: 24 }} />,
      },
      {
        label: 'Avg Sale Margin',
        value: summary.avgSaleMarginPct !== null && summary.avgSaleMarginPct !== undefined
          ? `${Number(summary.avgSaleMarginPct).toFixed(2)}%`
          : 'N/A',
        icon: <DollarCircleOutlined style={{ color: '#52c41a', fontSize: 24 }} />,
      },
      {
        label: 'Total Master SKUs',
        value: summary.totalMasterSkus || 0,
        icon: <ShoppingCartOutlined style={{ color: '#722ed1', fontSize: 24 }} />,
      },
      {
        label: 'Total ASINs',
        value: summary.totalAsins || 0,
        icon: <BarChartOutlined style={{ color: '#fa8c16', fontSize: 24 }} />,
      },
    ];
  }, [summary]);

  const marginDistribution = useMemo(() => {
    const raw = marginAnalysis?.marginDistribution || [];
    return raw
      .map((item, idx) => ({
        name: item.marginBand,
        value: Number(item.count) || 0,
        color: BAND_COLORS[idx % BAND_COLORS.length],
      }))
      .filter((item) => item.value > 0);
  }, [marginAnalysis]);

  const topPerformers = useMemo(() => {
    if (!masterSkuProfitability.length) return [];
    return [...masterSkuProfitability]
      .filter((r) => r.avgSaleMarginPct !== null && r.avgSaleMarginPct !== undefined)
      .sort((a, b) => Number(b.avgSaleMarginPct) - Number(a.avgSaleMarginPct))
      .slice(0, 10);
  }, [masterSkuProfitability]);

  const bottomPerformers = useMemo(() => {
    if (!masterSkuProfitability.length) return [];
    return [...masterSkuProfitability]
      .filter((r) => r.avgSaleMarginPct !== null && r.avgSaleMarginPct !== undefined)
      .sort((a, b) => Number(a.avgSaleMarginPct) - Number(b.avgSaleMarginPct))
      .slice(0, 10);
  }, [masterSkuProfitability]);

  const poDfChartData = useMemo(() => {
    return poDfComparison
      .filter((item) => item.hasBoth)
      .slice(0, 20)
      .map((item) => ({
        asin: item.asinCode || 'N/A',
        poCost: Number(item.avgPoCost) || 0,
        dfCost: Number(item.avgDfCost) || 0,
      }));
  }, [poDfComparison]);

  if (loading && !marginAnalysis) {
    return (
      <div className={styles.loadingContainer}>
        <Spin size="large" tip="Loading analytics..." />
      </div>
    );
  }

  return (
    <div className={styles.pageContainer}>
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <h2 className={styles.title}>Sale Cost Margin Analytics</h2>
          <p className={styles.description}>Analyze margins, profitability, and PO/DF cost comparisons</p>
        </div>
        <div className={styles.headerRight}>
          <Button icon={<ReloadOutlined />} onClick={handleRefresh} loading={loading}>
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} closable />
      )}

      <Card className={styles.filterCard} variant="borderless">
        <Row gutter={16} align="bottom">
          <Col xs={24} sm={12} md={8}>
            <label style={{ display: 'block', marginBottom: 4, fontSize: 13, color: '#595959' }}>Date Range</label>
            <RangePicker
              value={dateRange}
              onChange={handleDateChange}
              style={{ width: '100%' }}
              allowClear
              presets={[
                { label: 'Today', value: [dayjs(), dayjs()] },
                { label: 'This Week', value: [dayjs().startOf('week'), dayjs().endOf('week')] },
                { label: 'This Month', value: [dayjs().startOf('month'), dayjs().endOf('month')] },
                {
                  label: 'Last Month',
                  value: [
                    dayjs().subtract(1, 'month').startOf('month'),
                    dayjs().subtract(1, 'month').endOf('month'),
                  ],
                },
              ]}
            />
          </Col>
        </Row>
      </Card>

      <Row gutter={[16, 16]} className={styles.metricRow}>
        {metrics.map((metric, index) => (
          <Col xs={24} sm={12} md={6} key={index}>
            <Card className={styles.metricCard}>
              <Row align="middle" justify="space-between">
                <Col>
                  <div className={styles.metricLabel}>{metric.label}</div>
                  <div className={styles.metricValue}>{metric.value}</div>
                </Col>
                <Col>{metric.icon}</Col>
              </Row>
            </Card>
          </Col>
        ))}
      </Row>

      <Row gutter={[24, 24]} className={styles.analyticsGrid}>
        <Col xs={24} lg={12}>
          <Card className={styles.analyticsCard}>
            <div className={styles.analyticsCardTitle}>
              <PieChartOutlined /> Sale Margin Distribution
            </div>
            <div className={styles.chartContainer}>
              {marginDistribution.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={marginDistribution}
                      cx="50%"
                      cy="50%"
                      innerRadius={60}
                      outerRadius={100}
                      paddingAngle={2}
                      dataKey="value"
                      nameKey="name"
                      label={({ name, value, percent }) => `${name}: ${value} (${(percent * 100).toFixed(1)}%)`}
                    >
                      {marginDistribution.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(value, name) => [`${value} records`, name]} />
                  </PieChart>
                </ResponsiveContainer>
              ) : (
                <div className={styles.emptyState}>
                  <PieChartOutlined className={styles.emptyStateIcon} />
                  <p className={styles.emptyStateText}>No margin data available</p>
                </div>
              )}
            </div>
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card className={styles.analyticsCard}>
            <div className={styles.analyticsCardTitle}>
              <BarChartOutlined /> PO vs DF Cost Comparison (Top 20 Matched ASINs)
            </div>
            <div className={styles.chartContainer}>
              {poDfChartData.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={poDfChartData} layout="vertical">
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis type="number" tickFormatter={(v) => `₹${v.toFixed(0)}`} />
                    <YAxis type="category" dataKey="asin" width={100} tick={{ fontSize: 11 }} />
                    <Tooltip formatter={(value, name) => [formatCurrency(value), name]} />
                    <Legend />
                    <Bar dataKey="poCost" name="Avg PO Cost" fill="#1890ff" radius={[0, 4, 4, 0]} />
                    <Bar dataKey="dfCost" name="Avg DF Cost" fill="#722ed1" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className={styles.emptyState}>
                  <BarChartOutlined className={styles.emptyStateIcon} />
                  <p className={styles.emptyStateText}>No matched PO/DF comparison data available</p>
                </div>
              )}
            </div>
          </Card>
        </Col>
      </Row>

      <Row gutter={[24, 24]} style={{ marginTop: 8 }}>
        <Col xs={24} lg={12}>
          <Card className={styles.analyticsCard}>
            <div className={styles.analyticsCardTitle}>
              <RiseOutlined style={{ color: '#52c41a' }} /> Top 10 Performers (Avg Sale Margin)
            </div>
            {topPerformers.length > 0 ? (
              <Table
                rowKey="masterSkuId"
                columns={[
                  { title: 'Master SKU', dataIndex: 'MasterSku', key: 'MasterSku', width: 140, ellipsis: true },
                  { title: 'Brand', dataIndex: 'Brand', key: 'Brand', width: 110, render: (v) => v || '-' },
                  { title: 'Avg Sale Margin %', dataIndex: 'avgSaleMarginPct', key: 'avgSaleMarginPct', align: 'right', render: formatPercent },
                  { title: 'Avg Sale Cost', dataIndex: 'avgSaleCost', key: 'avgSaleCost', align: 'right', render: formatCurrency },
                ]}
                dataSource={topPerformers}
                pagination={false}
                size="small"
                bordered
                scroll={{ x: 500 }}
              />
            ) : (
              <div className={styles.emptyState}>
                <RiseOutlined className={styles.emptyStateIcon} style={{ color: '#52c41a' }} />
                <p className={styles.emptyStateText}>No data available</p>
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card className={styles.analyticsCard}>
            <div className={styles.analyticsCardTitle}>
              <FallOutlined style={{ color: '#ff4d4f' }} /> Bottom 10 Performers (Avg Sale Margin)
            </div>
            {bottomPerformers.length > 0 ? (
              <Table
                rowKey="masterSkuId"
                columns={[
                  { title: 'Master SKU', dataIndex: 'MasterSku', key: 'MasterSku', width: 140, ellipsis: true },
                  { title: 'Brand', dataIndex: 'Brand', key: 'Brand', width: 110, render: (v) => v || '-' },
                  { title: 'Avg Sale Margin %', dataIndex: 'avgSaleMarginPct', key: 'avgSaleMarginPct', align: 'right', render: formatPercent },
                  { title: 'Avg Sale Cost', dataIndex: 'avgSaleCost', key: 'avgSaleCost', align: 'right', render: formatCurrency },
                ]}
                dataSource={bottomPerformers}
                pagination={false}
                size="small"
                bordered
                scroll={{ x: 500 }}
              />
            ) : (
              <div className={styles.emptyState}>
                <FallOutlined className={styles.emptyStateIcon} style={{ color: '#ff4d4f' }} />
                <p className={styles.emptyStateText}>No data available</p>
              </div>
            )}
          </Card>
        </Col>
      </Row>

      {poDfComparison.length > 0 && (
        <Row gutter={24} style={{ marginTop: 24 }}>
          <Col xs={24}>
            <Card className={styles.analyticsCard}>
              <div className={styles.analyticsCardTitle}>
                <BarChartOutlined /> PO vs DF Detailed Comparison
              </div>
              <Table
                className={styles.comparisonTable}
                rowKey="asinCode"
                columns={[
                  { title: 'ASIN', dataIndex: 'asinCode', key: 'asinCode', width: 130 },
                  { title: 'Title', dataIndex: 'asinTitle', key: 'asinTitle', width: 220, ellipsis: true, render: (v) => v || '-' },
                  {
                    title: 'Coverage',
                    key: 'coverage',
                    width: 150,
                    render: (_, r) => (
                      <Space size={4}>
                        <Tag color={r.hasPo ? 'blue' : 'default'}>PO: {r.po?.length || 0}</Tag>
                        <Tag color={r.hasDf ? 'purple' : 'default'}>DF: {r.df?.length || 0}</Tag>
                      </Space>
                    ),
                  },
                  { title: 'Avg PO Cost', dataIndex: 'avgPoCost', key: 'avgPoCost', align: 'right', width: 115, render: formatCurrency },
                  { title: 'Avg DF Cost', dataIndex: 'avgDfCost', key: 'avgDfCost', align: 'right', width: 115, render: formatCurrency },
                  {
                    title: 'Difference (DF - PO)',
                    dataIndex: 'costDifference',
                    key: 'costDifference',
                    align: 'right',
                    width: 140,
                    render: (v) => {
                      if (v === null || v === undefined) return '-';
                      const num = Number(v);
                      const color = num > 0 ? '#ff4d4f' : num < 0 ? '#52c41a' : '#8c8c8c';
                      return <span style={{ color, fontWeight: 500 }}>{num >= 0 ? '+' : ''}₹{num.toFixed(2)}</span>;
                    },
                  },
                  {
                    title: 'Diff %',
                    dataIndex: 'costDifferencePct',
                    key: 'costDifferencePct',
                    align: 'right',
                    width: 100,
                    render: (v) => {
                      if (v === null || v === undefined) return '-';
                      const num = Number(v);
                      const color = num > 0 ? '#ff4d4f' : num < 0 ? '#52c41a' : '#8c8c8c';
                      return <span style={{ color, fontWeight: 500 }}>{num >= 0 ? '+' : ''}{num.toFixed(2)}%</span>;
                    },
                  },
                ]}
                dataSource={poDfComparison}
                pagination={{ pageSize: 20 }}
                size="small"
                bordered
                scroll={{ x: 960 }}
              />
            </Card>
          </Col>
        </Row>
      )}

      {masterSkuProfitability.length > 0 && (
        <Row gutter={24} style={{ marginTop: 24 }}>
          <Col xs={24}>
            <Card className={styles.analyticsCard}>
              <div className={styles.analyticsCardTitle}>
                <ShoppingCartOutlined /> Master SKU Profitability Details
              </div>
              <Table
                rowKey="masterSkuId"
                columns={[
                  { title: 'Master SKU', dataIndex: 'MasterSku', key: 'MasterSku', width: 150 },
                  { title: 'Product Name', dataIndex: 'ProductName', key: 'ProductName', width: 200, ellipsis: true, render: (v) => v || '-' },
                  { title: 'Category', dataIndex: 'Category', key: 'Category', width: 130, render: (v) => v || '-' },
                  { title: 'Brand', dataIndex: 'Brand', key: 'Brand', width: 120, render: (v) => v || '-' },
                  { title: 'ASIN Count', dataIndex: 'marketplaceCount', key: 'marketplaceCount', align: 'center', width: 100 },
                  { title: 'Avg Purchase Margin %', dataIndex: 'avgPurchaseMarginPct', key: 'avgPurchaseMarginPct', align: 'right', width: 150, render: formatPercent },
                  { title: 'Avg Sale Margin %', dataIndex: 'avgSaleMarginPct', key: 'avgSaleMarginPct', align: 'right', width: 135, render: formatPercent },
                  { title: 'Avg Purchase Cost', dataIndex: 'avgPurchaseCost', key: 'avgPurchaseCost', align: 'right', width: 140, render: formatCurrency },
                  { title: 'Avg Sale Cost', dataIndex: 'avgSaleCost', key: 'avgSaleCost', align: 'right', width: 125, render: formatCurrency },
                ]}
                dataSource={masterSkuProfitability}
                pagination={{ pageSize: 20 }}
                size="small"
                bordered
                scroll={{ x: 1250 }}
              />
            </Card>
          </Col>
        </Row>
      )}
    </div>
  );
}

export default AnalyticsPage;
