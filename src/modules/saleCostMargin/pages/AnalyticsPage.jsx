import React, { useState, useCallback, useEffect, useMemo } from 'react';
import dayjs from 'dayjs';
import {
  Row, Col, Card, Select, DatePicker, Button, Table, Tag, Space, Tabs, Spin,
  Alert, Divider, Descriptions, message,
} from 'antd';
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts';
import {
  DollarCircleOutlined, ShoppingCartOutlined, PercentageOutlined, RiseOutlined,
  FallOutlined, MinusOutlined, BarChartOutlined, PieChartOutlined,
  DownOutlined, UpOutlined, ReloadOutlined, FilterOutlined,
} from '@ant-design/icons';
import { useSaleCostAnalytics } from '../hooks/useSaleCostAnalytics';
import { MARGIN_THRESHOLDS } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const { RangePicker } = DatePicker;
const { TabPane } = Tabs;
const { Option } = Select;

export function AnalyticsPage() {
  const {
    marginAnalysis,
    masterSkuProfitability,
    poDfComparison,
    loading,
    error,
    filters,
    fetchMarginAnalysis,
    fetchMasterSkuProfitability,
    fetchPoDfComparison,
    fetchAllAnalytics,
    updateFilters,
    setError,
  } = useSaleCostAnalytics();

  const [dateRange, setDateRange] = useState([null, null]);
  const [groupBy, setGroupBy] = useState('masterSku');

  const handleDateChange = useCallback((dates) => {
    if (dates && dates[0] && dates[1]) {
      setDateRange(dates);
      updateFilters({
        startDate: dates[0].format('YYYY-MM-DD'),
        endDate: dates[1].format('YYYY-MM-DD'),
      });
    }
  }, [updateFilters]);

  const handleGroupByChange = useCallback((value) => {
    setGroupBy(value);
    updateFilters({ groupBy: value });
  }, [updateFilters]);

  const handleRefresh = useCallback(() => {
    fetchAllAnalytics(filters);
    message.success('Analytics refreshed');
  }, [fetchAllAnalytics, filters]);

  // Summary metrics
  const metrics = useMemo(() => {
    if (!marginAnalysis) return [];

    return [
      {
        label: 'Avg Purchase Margin',
        value: marginAnalysis.avgPurchaseMargin ? `${marginAnalysis.avgPurchaseMargin.toFixed(2)}%` : 'N/A',
        icon: <PercentageOutlined style={{ color: '#1890ff' }} />,
        trend: marginAnalysis.purchaseMarginTrend,
      },
      {
        label: 'Avg Sale Margin',
        value: marginAnalysis.avgSaleMargin ? `${marginAnalysis.avgSaleMargin.toFixed(2)}%` : 'N/A',
        icon: <DollarCircleOutlined style={{ color: '#52c41a' }} />,
        trend: marginAnalysis.saleMarginTrend,
      },
      {
        label: 'Total Master SKUs',
        value: marginAnalysis.totalMasterSkus || 0,
        icon: <ShoppingCartOutlined style={{ color: '#722ed1' }} />,
        trend: null,
      },
      {
        label: 'Total ASINs',
        value: marginAnalysis.totalAsins || 0,
        icon: <BarChartOutlined style={{ color: '#fa8c16' }} />,
        trend: null,
      },
    ];
  }, [marginAnalysis]);

  // Margin distribution for pie chart
  const marginDistribution = useMemo(() => {
    if (!masterSkuProfitability || !masterSkuProfitability.length) return [];

    const ranges = [
      { name: `< ${MARGIN_THRESHOLDS.LOW}%`, min: -Infinity, max: MARGIN_THRESHOLDS.LOW, color: '#ff4d4f' },
      { name: `${MARGIN_THRESHOLDS.LOW}-${MARGIN_THRESHOLDS.MEDIUM}%`, min: MARGIN_THRESHOLDS.LOW, max: MARGIN_THRESHOLDS.MEDIUM, color: '#faad14' },
      { name: `${MARGIN_THRESHOLDS.MEDIUM}-${MARGIN_THRESHOLDS.HIGH}%`, min: MARGIN_THRESHOLDS.MEDIUM, max: MARGIN_THRESHOLDS.HIGH, color: '#52c41a' },
      { name: `> ${MARGIN_THRESHOLDS.HIGH}%`, min: MARGIN_THRESHOLDS.HIGH, max: Infinity, color: '#13c2c2' },
    ];

    return ranges.map(range => ({
      ...range,
      value: masterSkuProfitability.filter(item => {
        const margin = item.saleMarginPercent || item.purchaseMarginPercent || 0;
        return margin >= range.min && margin < range.max;
      }).length,
    })).filter(item => item.value > 0);
  }, [masterSkuProfitability]);

  // Top/Bottom performers
  const topPerformers = useMemo(() => {
    if (!masterSkuProfitability || !masterSkuProfitability.length) return [];
    return [...masterSkuProfitability]
      .sort((a, b) => (b.saleMarginPercent || 0) - (a.saleMarginPercent || 0))
      .slice(0, 10);
  }, [masterSkuProfitability]);

  const bottomPerformers = useMemo(() => {
    if (!masterSkuProfitability || !masterSkuProfitability.length) return [];
    return [...masterSkuProfitability]
      .sort((a, b) => (a.saleMarginPercent || 0) - (b.saleMarginPercent || 0))
      .slice(0, 10);
  }, [masterSkuProfitability]);

  // PO vs DF comparison chart data
  const poDfChartData = useMemo(() => {
    if (!poDfComparison || !poDfComparison.length) return [];
    return poDfComparison.slice(0, 20).map(item => ({
      asin: item.asinCode || 'N/A',
      poCost: Number(item.poCost) || 0,
      dfCost: Number(item.dfCost) || 0,
      difference: Number(item.difference) || 0,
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
          <Button icon={<ReloadOutlined />} onClick={handleRefresh}>Refresh</Button>
        </div>
      </div>

      {/* Filters */}
      <Card className={styles.filterCard} bordered={false}>
        <Row gutter={16} align="bottom">
          <Col xs={24} sm={12} md={6}>
            <label style={{ display: 'block', marginBottom: 4, fontSize: 13, color: '#595959' }}>Date Range</label>
            <RangePicker
              value={dateRange}
              onChange={handleDateChange}
              style={{ width: '100%' }}
              allowClear
              ranges={{
                Today: [dayjs(), dayjs()],
                'This Week': [dayjs().startOf('week'), dayjs().endOf('week')],
                'This Month': [dayjs().startOf('month'), dayjs().endOf('month')],
                'Last Month': [dayjs().subtract(1, 'month').startOf('month'), dayjs().subtract(1, 'month').endOf('month')],
              }}
            />
          </Col>
          <Col xs={24} sm={12} md={6}>
            <label style={{ display: 'block', marginBottom: 4, fontSize: 13, color: '#595959' }}>Group By</label>
            <Select value={groupBy} onChange={handleGroupByChange} style={{ width: '100%' }}>
              <Option value="masterSku">Master SKU</Option>
              <Option value="asin">ASIN</Option>
              <Option value="category">Category</Option>
              <Option value="brand">Brand</Option>
              <Option value="marketplace">Marketplace</Option>
            </Select>
          </Col>
        </Row>
      </Card>

      {/* Key Metrics */}
      <Row gutter={16} className={styles.metricRow}>
        {metrics.map((metric, index) => (
          <Col xs={24} sm={12} md={6} key={index}>
            <Card className={styles.metricCard}>
              <Row align="middle" gutter={8}>
                <Col span={16}>
                  <div className={styles.metricLabel}>{metric.label}</div>
                  <div className={styles.metricValue}>{metric.value}</div>
                  {metric.trend !== null && metric.trend !== undefined && (
                    <Space style={{ marginTop: 4 }}>
                        {metric.trend > 0 ? (
                          <span style={{ color: '#52c41a' }}><UpOutlined /> {metric.trend.toFixed(1)}%</span>
                        ) : metric.trend < 0 ? (
                          <span style={{ color: '#ff4d4f' }}><DownOutlined /> {Math.abs(metric.trend).toFixed(1)}%</span>
                        ) : (
                          <span style={{ color: '#8c8c8c' }}><MinusOutlined /> 0%</span>
                        )}
                    </Space>
                  )}
                </Col>
                <Col span={8} style={{ textAlign: 'right' }}>
                  {metric.icon}
                </Col>
              </Row>
            </Card>
          </Col>
        ))}
      </Row>

      {/* Charts Row 1 */}
      <Row gutter={24} className={styles.analyticsGrid}>
        <Col xs={24} lg={12}>
          <Card className={styles.analyticsCard}>
            <div className={styles.analyticsCardTitle}>
              <PieChartOutlined /> Sale Margin Distribution
            </div>
            <div className={styles.chartContainer}>
              {marginDistribution.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <RechartsPieChart>
                    <RechartsPie
                      data={marginDistribution}
                      cx="50%"
                      cy="50%"
                      innerRadius={60}
                      outerRadius={100}
                      paddingAngle={2}
                      dataKey="value"
                      nameKey="name"
                      label={({ name, value, percent }) => `${name}: ${value} (${(percent * 100).toFixed(1)}%)`}
                      labelLine={false}
                    >
                      {marginDistribution.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                    </RechartsPie>
                    <Tooltip formatter={(value, name) => [`${value} SKUs`, name]} />
                  </ResponsiveContainer>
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
              <BarChartOutlined /> PO vs DF Cost Comparison (Top 20)
            </div>
            <div className={styles.chartContainer}>
              {poDfChartData.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={poDfChartData} layout="vertical">
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis type="number" tickFormatter={v => `₹${v.toFixed(0)}`} />
                    <YAxis type="category" dataKey="asin" width={100} tick={{ fontSize: 11 }} />
                    <Tooltip formatter={(value, name) => [`₹${value.toFixed(2)}`, name]} />
                    <Legend />
                    <Bar dataKey="poCost" name="PO Cost" fill="#1890ff" radius={[0, 4, 4, 0]} />
                    <Bar dataKey="dfCost" name="DF Cost" fill="#722ed1" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className={styles.emptyState}>
                  <BarChartOutlined className={styles.emptyStateIcon} />
                  <p className={styles.emptyStateText}>No PO/DF comparison data available</p>
                </div>
              )}
            </div>
          </Card>
        </Col>
      </Row>

      {/* Margin Trend Chart */}
      {marginAnalysis?.marginTrend && marginAnalysis.marginTrend.length > 0 && (
        <Row gutter={24} style={{ marginTop: 24 }}>
          <Col xs={24}>
            <Card className={styles.analyticsCard}>
              <div className={styles.analyticsCardTitle}>
                <LineChart /> Margin Trend Over Time
              </div>
              <div className={styles.chartContainer} style={{ height: 350 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={marginAnalysis.marginTrend}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="period" tick={{ fontSize: 11 }} />
                    <YAxis tickFormatter={v => `${v.toFixed(1)}%`} />
                    <Tooltip formatter={(value, name) => [`${value.toFixed(2)}%`, name]} />
                    <Legend />
                    <Line type="monotone" dataKey="avgPurchaseMargin" name="Avg Purchase Margin %" stroke="#1890ff" strokeWidth={2} dot={{ r: 4 }} />
                    <Line type="monotone" dataKey="avgSaleMargin" name="Avg Sale Margin %" stroke="#52c41a" strokeWidth={2} dot={{ r: 4 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
          </Col>
        </Row>
      )}

      {/* Tables Row */}
      <Row gutter={24} style={{ marginTop: 24 }}>
        <Col xs={24} lg={12}>
          <Card className={styles.analyticsCard}>
            <div className={styles.analyticsCardTitle}>
              <RiseOutlined style={{ color: '#52c41a' }} /> Top 10 Performers (Sale Margin)
            </div>
            {topPerformers.length > 0 ? (
              <Table
                columns={[
                  { title: 'Master SKU', dataIndex: 'masterSkuCode', key: 'masterSkuCode', width: 120 },
                  { title: 'ASIN', dataIndex: 'asinCode', key: 'asinCode', width: 100 },
                  { title: 'Sale Margin %', dataIndex: 'saleMarginPercent', key: 'saleMarginPercent', align: 'right', render: v => v ? `${v.toFixed(2)}%` : '-' },
                  { title: 'Sale Landed Cost', dataIndex: 'saleLandedCost', key: 'saleLandedCost', align: 'right', render: v => v ? `₹${v.toFixed(2)}` : '-' },
                ]}
                dataSource={topPerformers}
                pagination={false}
                size="small"
                bordered
                scroll={{ x: 500 }}
              />
            ) : (
              <div className={styles.emptyState} style={{ padding: 32 }}>
                <RiseOutlined className={styles.emptyStateIcon} style={{ color: '#52c41a' }} />
                <p className={styles.emptyStateText}>No data available</p>
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card className={styles.analyticsCard}>
            <div className={styles.analyticsCardTitle}>
              <FallOutlined style={{ color: '#ff4d4f' }} /> Bottom 10 Performers (Sale Margin)
            </div>
            {bottomPerformers.length > 0 ? (
              <Table
                columns={[
                  { title: 'Master SKU', dataIndex: 'masterSkuCode', key: 'masterSkuCode', width: 120 },
                  { title: 'ASIN', dataIndex: 'asinCode', key: 'asinCode', width: 100 },
                  { title: 'Sale Margin %', dataIndex: 'saleMarginPercent', key: 'saleMarginPercent', align: 'right', render: v => v ? `${v.toFixed(2)}%` : '-' },
                  { title: 'Sale Landed Cost', dataIndex: 'saleLandedCost', key: 'saleLandedCost', align: 'right', render: v => v ? `₹${v.toFixed(2)}` : '-' },
                ]}
                dataSource={bottomPerformers}
                pagination={false}
                size="small"
                bordered
                scroll={{ x: 500 }}
              />
            ) : (
              <div className={styles.emptyState} style={{ padding: 32 }}>
                <FallOutlined className={styles.emptyStateIcon} style={{ color: '#ff4d4f' }} />
                <p className={styles.emptyStateText}>No data available</p>
              </div>
            )}
          </Card>
        </Col>
      </Row>

      {/* PO/DF Comparison Table */}
      {poDfComparison && poDfComparison.length > 0 && (
        <Row gutter={24} style={{ marginTop: 24 }}>
          <Col xs={24}>
            <Card className={styles.analyticsCard}>
              <div className={styles.analyticsCardTitle}>
                <BarChartOutlined /> PO vs DF Detailed Comparison
              </div>
              <Table
                className={styles.comparisonTable}
                columns={[
                  { title: 'ASIN', dataIndex: 'asinCode', key: 'asinCode', width: 130 },
                  { title: 'Vendor', dataIndex: 'vendorName', key: 'vendorName', width: 150 },
                  { title: 'Code Type', dataIndex: 'codeType', key: 'codeType', width: 80, render: v => <Tag color={v === 'PO' ? 'blue' : 'purple'}>{v}</Tag> },
                  { title: 'PO Cost', dataIndex: 'poCost', key: 'poCost', align: 'right', width: 100, render: v => v ? `₹${Number(v).toFixed(2)}` : '-' },
                  { title: 'DF Cost', dataIndex: 'dfCost', key: 'dfCost', align: 'right', width: 100, render: v => v ? `₹${Number(v).toFixed(2)}` : '-' },
                  { title: 'Difference (DF - PO)', dataIndex: 'difference', key: 'difference', align: 'right', width: 140,
                    render: (v) => {
                      if (v === null || v === undefined) return '-';
                      const num = Number(v);
                      const color = num > 0 ? '#ff4d4f' : num < 0 ? '#52c41a' : '#8c8c8c';
                      return <span style={{ color, fontWeight: 500 }}>{num >= 0 ? '+' : ''}₹{num.toFixed(2)}</span>;
                    }
                  },
                  { title: 'Diff %', dataIndex: 'differencePercent', key: 'differencePercent', align: 'right', width: 100,
                    render: (v) => {
                      if (v === null || v === undefined) return '-';
                      const num = Number(v);
                      const color = num > 0 ? '#ff4d4f' : num < 0 ? '#52c41a' : '#8c8c8c';
                      return <span style={{ color, fontWeight: 500 }}>{num >= 0 ? '+' : ''}{num.toFixed(2)}%</span>;
                    }
                  },
                ]}
                dataSource={poDfComparison}
                pagination={{ pageSize: 20 }}
                size="small"
                bordered
                scroll={{ x: 900 }}
              />
            </Card>
          </Col>
        </Row>
      )}

      {/* Master SKU Profitability Table */}
      {masterSkuProfitability && masterSkuProfitability.length > 0 && (
        <Row gutter={24} style={{ marginTop: 24 }}>
          <Col xs={24}>
            <Card className={styles.analyticsCard}>
              <div className={styles.analyticsCardTitle}>
                <ShoppingCartOutlined /> Master SKU Profitability Details
              </div>
              <Table
                columns={[
                  { title: 'Master SKU', dataIndex: 'masterSkuCode', key: 'masterSkuCode', width: 150, sorter: true },
                  { title: 'Display Name', dataIndex: 'displayName', key: 'displayName', width: 180, sorter: true },
                  { title: 'Category', dataIndex: 'category', key: 'category', width: 120, sorter: true },
                  { title: 'Brand', dataIndex: 'brand', key: 'brand', width: 120, sorter: true },
                  { title: 'ASIN Count', dataIndex: 'asinCount', key: 'asinCount', align: 'center', width: 100, sorter: true },
                  { title: 'Avg Purchase Margin %', dataIndex: 'avgPurchaseMarginPercent', key: 'avgPurchaseMarginPercent', align: 'right', width: 140, sorter: true, render: v => v ? `${v.toFixed(2)}%` : '-' },
                  { title: 'Avg Sale Margin %', dataIndex: 'avgSaleMarginPercent', key: 'avgSaleMarginPercent', align: 'right', width: 130, sorter: true, render: v => v ? `${v.toFixed(2)}%` : '-' },
                  { title: 'Avg Purchase Landed Cost', dataIndex: 'avgPurchaseLandedCost', key: 'avgPurchaseLandedCost', align: 'right', width: 150, sorter: true, render: v => v ? `₹${v.toFixed(2)}` : '-' },
                  { title: 'Avg Sale Landed Cost', dataIndex: 'avgSaleLandedCost', key: 'avgSaleLandedCost', align: 'right', width: 140, sorter: true, render: v => v ? `₹${v.toFixed(2)}` : '-' },
                ]}
                dataSource={masterSkuProfitability}
                pagination={{ pageSize: 20 }}
                size="small"
                bordered
                scroll={{ x: 1300 }}
              />
            </Card>
          </Col>
        </Row>
      )}

      {/* End of component */}
    </div>
  );
}

export default AnalyticsPage;