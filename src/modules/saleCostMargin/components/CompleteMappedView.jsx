import React from 'react';
import { Alert, Input, Select, Table, Tag } from 'antd';
import { usePagedList } from '../hooks/usePagedList';
import { getCompleteMappedView } from '../services/saleCostMarginApi';
import { formatDate, formatMoney, formatPercent, formatSignedMoney, textOrDash } from './formatters';
import { CODE_TYPE_COLORS, PAGE_SIZE_OPTIONS } from '../constants';
import styles from '../pages/SaleCostMarginPages.module.css';

const money = value => formatMoney(value);
const toOptions = values => values.map(value => ({ label: value, value }));

const vendorCost = (codeField, costField, dateField, color) => (_, record) => {
  if (record[costField] === null || record[costField] === undefined) return <span className={styles.muted}>-</span>;
  return (
    <span title={record[dateField] ? `Effective ${formatDate(record[dateField])}` : undefined}>
      {money(record[costField])} <Tag color={color}>{record[codeField]}</Tag>
    </span>
  );
};

const COLUMNS = [
  { title: 'Master SKU', dataIndex: 'masterSku', sorter: true, width: 190 },
  { title: 'Product', dataIndex: 'productName', sorter: true, ellipsis: true, width: 240, render: textOrDash },
  { title: 'Brand', dataIndex: 'brand', sorter: true, width: 130, render: textOrDash },
  { title: 'ASIN', dataIndex: 'asinCode', sorter: true, width: 130, render: textOrDash },
  { title: 'Seller', dataIndex: 'sellerName', width: 140, render: textOrDash },
  { title: 'MRP', dataIndex: 'mrpPrice', align: 'right', width: 110, render: money },
  { title: 'Channel Price', dataIndex: 'channelPrice', sorter: true, align: 'right', width: 130, render: money },
  { title: 'Final Purchase Cost', dataIndex: 'finalPurchaseCost', align: 'right', width: 160, render: money },
  { title: 'Sale Cost', dataIndex: 'saleCost', align: 'right', width: 120, render: money },
  { title: 'Final Sale Cost', dataIndex: 'finalSaleCost', sorter: true, align: 'right', width: 140, render: money },
  { title: 'Sale Margin', dataIndex: 'saleMarginPct', sorter: true, align: 'right', width: 120, render: formatPercent },
  { title: 'PO Cost', dataIndex: 'poCostPrice', sorter: true, align: 'right', width: 180, render: vendorCost('poVendorCode', 'poCostPrice', 'poEffectiveDate', CODE_TYPE_COLORS.PO) },
  { title: 'DF Cost', dataIndex: 'dfCostPrice', sorter: true, align: 'right', width: 180, render: vendorCost('dfVendorCode', 'dfCostPrice', 'dfEffectiveDate', CODE_TYPE_COLORS.DF) },
  {
    title: 'DF − PO', dataIndex: 'dfMinusPo', align: 'right', width: 120,
    render: value => formatSignedMoney(value),
  },
  {
    title: 'Sale Cost − PO', dataIndex: 'saleCostMinusPo', sorter: true, align: 'right', width: 150,
    render: value => formatSignedMoney(value),
  },
  {
    title: 'Sale Cost − DF', dataIndex: 'saleCostMinusDf', sorter: true, align: 'right', width: 150,
    render: value => formatSignedMoney(value),
  },
];

/** Master SKU + current sale cost + current PO and DF cost of the same ASIN, in one grid. */
export function CompleteMappedView({ brands = [], categories = [] }) {
  const list = usePagedList(getCompleteMappedView);

  return (
    <div className={styles.pageContainer}>
      {list.error && <Alert type="error" showIcon title="Could not load the mapped view" description={list.error} />}
      <div className={styles.filterRow}>
        <Input.Search allowClear placeholder="Search Master SKU, product, ASIN" className={styles.search} onSearch={value => list.setFilters({ search: value.trim() })} />
        <Select allowClear showSearch placeholder="Brand" className={styles.select} options={toOptions(brands)} value={list.filters.brand} onChange={brand => list.setFilters({ brand })} />
        <Select allowClear showSearch placeholder="Category" className={styles.select} options={toOptions(categories)} value={list.filters.category} onChange={category => list.setFilters({ category })} />
        <Input.Search allowClear placeholder="Vendor code" className={styles.select} onSearch={value => list.setFilters({ vendorCode: value.trim() })} />
      </div>
      <Table
        tableLayout="fixed"
        size="small"
        rowKey={record => `${record.masterSkuId}:${record.asinCode || 'no-asin'}:${record.saleCostId || 'none'}`}
        columns={COLUMNS}
        dataSource={list.items}
        loading={list.loading}
        onChange={list.onTableChange}
        scroll={{ x: 2270 }}
        pagination={{ current: list.page, pageSize: list.pageSize, total: list.total, showSizeChanger: true, pageSizeOptions: PAGE_SIZE_OPTIONS, showTotal: total => `${total} rows` }}
      />
    </div>
  );
}

export default CompleteMappedView;
