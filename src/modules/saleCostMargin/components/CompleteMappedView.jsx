import React, { useState } from 'react';
import { Alert, Button, Input, Select, Table, Tag, Tooltip } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { useAuth } from '../../../contexts/AuthContext';
import { usePagedList } from '../hooks/usePagedList';
import { getCompleteMappedView } from '../services/saleCostMarginApi';
import { MappedViewExportModal } from './MappedViewExportModal';
import { formatDate, formatMoney, formatPercent, formatSignedMoney, textOrDash } from './formatters';
import { CODE_TYPE_COLORS, PAGE_SIZE_OPTIONS, PERMISSIONS } from '../constants';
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

const formatRuleExpr = (channelPrice, metricType, marginValue, withTaxAmount) => {
  if (metricType === 'RUPEE') {
    return `Channel Price ${money(channelPrice)} − ${money(marginValue)} = ${money(withTaxAmount)}`;
  }
  return `Channel Price ${money(channelPrice)} × (100 − ${Number(marginValue)}%) = ${money(withTaxAmount)}`;
};

const calcWithTaxCell = (prefix, label) => (_, record) => {
  const matched = record[`${prefix}Matched`];
  const total = record[`${prefix}WithTax`];
  const isTp = prefix === 'calcPurchase' && record.calcMarginRuleType === 'TP';
  if (!matched || total === null || total === undefined) {
    const tip = isTp
      ? `TP mode: no ${label.toLowerCase()} margin % found in the uploaded cost sheet.`
      : record.mappedSellerId
        ? `No submitted ${label.toLowerCase()} margin slab matched for ${record.mappedSellerName || 'this seller'} at ${money(record.channelPrice)}.`
        : 'No seller linked via ASIN.';
    return <Tooltip title={tip}><span className={styles.muted}>-</span></Tooltip>;
  }
  const metric = record[`${prefix}MetricType`];
  const val = record[`${prefix}MarginValue`];
  const tagText = metric === 'RUPEE' ? `−₹${Number(val)}` : `−${Number(val)}%`;
  const expr = formatRuleExpr(record.channelPrice, metric, val, total);
  const tip = isTp ? `TP (from cost sheet): ${expr}` : expr;
  return (
    <Tooltip title={tip}>
      <span className={styles.calcMeta}>
        <span className={styles.calcStrong}>{money(total)}</span>
        <Tag color={isTp ? 'cyan' : undefined} style={{ marginInlineEnd: 0 }}>
          {isTp ? `${tagText} TP` : tagText}
        </Tag>
      </span>
    </Tooltip>
  );
};

const calcGstCell = prefix => (_, record) => {
  const matched = record[`${prefix}Matched`];
  if (!matched) return <span className={styles.muted}>-</span>;
  const applicable = record[`${prefix}TaxApplicable`];
  const taxPct = record[`${prefix}TaxPct`];
  const taxAmt = record[`${prefix}TaxAmt`];
  const withTax = record[`${prefix}WithTax`];
  const slabName = record[`${prefix}TaxSlabName`];
  const tip = applicable
    ? `GST slab ${slabName ? `"${slabName}" ` : ''}(${Number(taxPct)}%): ${money(withTax)} × (${Number(taxPct)} / ${100 + Number(taxPct)}) = ${money(taxAmt)}`
    : `No active GST slab matched ${money(withTax)} (GST not applicable).`;
  return (
    <Tooltip title={tip}>
      <span className={styles.calcMeta}>
        <span>{money(taxAmt)}</span>
        {applicable ? <Tag color="blue" style={{ marginInlineEnd: 0 }}>{Number(taxPct)}%</Tag> : <Tag style={{ marginInlineEnd: 0 }}>No slab</Tag>}
      </span>
    </Tooltip>
  );
};

const calcExGstCell = prefix => (_, record) => {
  const base = record[`${prefix}Base`];
  if (base === null || base === undefined) return <span className={styles.muted}>-</span>;
  const withTax = record[`${prefix}WithTax`];
  const taxAmt = record[`${prefix}TaxAmt`];
  return (
    <Tooltip title={`${money(withTax)} − GST ${money(taxAmt)} = ${money(base)}`}>
      <span>{money(base)}</span>
    </Tooltip>
  );
};

const signedDiffCell = tooltipText => value => {
  if (value === null || value === undefined) return <span className={styles.muted}>-</span>;
  const num = Number(value);
  const cls = num > 0 ? styles.diffPositive : num < 0 ? styles.diffNegative : undefined;
  return (
    <Tooltip title={tooltipText}>
      <span className={cls}>{formatSignedMoney(num)}</span>
    </Tooltip>
  );
};

const purchaseHeader = () => ({ className: styles.calcPurchaseHeader });
const purchaseCell = () => ({ className: styles.calcPurchaseCell });
const saleHeader = () => ({ className: styles.calcSaleHeader });
const saleCell = () => ({ className: styles.calcSaleCell });
const diffHeader = () => ({ className: styles.calcDiffHeader });
const diffCell = () => ({ className: styles.calcDiffCell });
const poDfHeader = () => ({ className: styles.calcPoDfHeader });
const poDfCell = () => ({ className: styles.calcPoDfCell });

const COLUMNS = [
  { title: 'Master SKU', dataIndex: 'masterSku', sorter: true, width: 180 },
  { title: 'Product', dataIndex: 'productName', sorter: true, ellipsis: true, width: 220, render: textOrDash },
  { title: 'Brand', dataIndex: 'brand', sorter: true, width: 120, render: textOrDash },
  { title: 'ASIN', dataIndex: 'asinCode', sorter: true, width: 120, render: textOrDash },
  {
    title: 'Seller Name', dataIndex: 'mappedSellerName', sorter: true, width: 170,
    render: (value, record) => {
      if (!value) return <span className={styles.muted}>-</span>;
      return (
        <div className={styles.sellerCell}>
          <span>
            {value}{' '}
            {record.calcMarginRuleType === 'TP' && (
              <Tooltip title="Purchase margin uses TP (auto from uploaded cost sheet); Sale margin uses manual slabs.">
                <Tag color="cyan" style={{ marginInlineEnd: 0 }}>TP</Tag>
              </Tooltip>
            )}
          </span>
          {record.mappedMarketplace && <span className={styles.sellerSub}>{record.mappedMarketplace}</span>}
        </div>
      );
    },
  },
  { title: 'Sheet Seller', dataIndex: 'sellerName', width: 140, ellipsis: true, render: textOrDash },
  { title: 'MRP', dataIndex: 'mrpPrice', align: 'right', width: 100, render: money },
  { title: 'Channel Price', dataIndex: 'channelPrice', sorter: true, align: 'right', width: 120, render: money },
  { title: 'Purchase Margin', dataIndex: 'purchaseMarginPct', sorter: true, align: 'right', width: 125, render: formatPercent },
  { title: 'Purchase Cost', dataIndex: 'purchaseCost', sorter: true, align: 'right', width: 120, render: money },
  { title: 'Purchase Tax', dataIndex: 'purchaseTaxPct', sorter: true, align: 'right', width: 110, render: formatPercent },
  { title: 'Purchase Tax Amt', dataIndex: 'purchaseTaxAmt', sorter: true, align: 'right', width: 130, render: money },
  { title: 'Final Purchase Cost', dataIndex: 'finalPurchaseCost', sorter: true, align: 'right', width: 140, render: money },
  { title: 'Sale Cost', dataIndex: 'saleCost', align: 'right', width: 115, render: money },
  { title: 'Final Sale Cost', dataIndex: 'finalSaleCost', sorter: true, align: 'right', width: 130, render: money },
  { title: 'Sale Margin', dataIndex: 'saleMarginPct', sorter: true, align: 'right', width: 105, render: formatPercent },
  { title: 'PO Cost', dataIndex: 'poCostPrice', sorter: true, align: 'right', width: 165, render: vendorCost('poVendorCode', 'poCostPrice', 'poEffectiveDate', CODE_TYPE_COLORS.PO) },
  { title: 'DF Cost', dataIndex: 'dfCostPrice', sorter: true, align: 'right', width: 165, render: vendorCost('dfVendorCode', 'dfCostPrice', 'dfEffectiveDate', CODE_TYPE_COLORS.DF) },
  {
    title: 'DF − PO', dataIndex: 'dfMinusPo', align: 'right', width: 115,
    render: value => formatSignedMoney(value),
  },
  {
    title: 'Sale Cost − PO', dataIndex: 'saleCostMinusPo', sorter: true, align: 'right', width: 135,
    render: value => formatSignedMoney(value),
  },
  {
    title: 'Sale Cost − DF', dataIndex: 'saleCostMinusDf', sorter: true, align: 'right', width: 135,
    render: value => formatSignedMoney(value),
  },
  {
    title: 'Purchase Margin (Calc)',
    onHeaderCell: purchaseHeader,
    children: [
      {
        title: 'Calc Purchase (With Tax)', dataIndex: 'calcPurchaseWithTax', align: 'right', width: 155,
        onHeaderCell: purchaseHeader, onCell: purchaseCell,
        render: calcWithTaxCell('calcPurchase', 'Purchase'),
      },
      {
        title: 'Purchase GST', dataIndex: 'calcPurchaseTaxAmt', align: 'right', width: 145,
        onHeaderCell: purchaseHeader, onCell: purchaseCell,
        render: calcGstCell('calcPurchase'),
      },
      {
        title: 'Calc Purchase (Ex-GST)', dataIndex: 'calcPurchaseBase', align: 'right', width: 150,
        onHeaderCell: purchaseHeader, onCell: purchaseCell,
        render: calcExGstCell('calcPurchase'),
      },
    ],
  },
  {
    title: 'Sale Margin (Calc)',
    onHeaderCell: saleHeader,
    children: [
      {
        title: 'Calc Sale (With Tax)', dataIndex: 'calcSaleWithTax', align: 'right', width: 155,
        onHeaderCell: saleHeader, onCell: saleCell,
        render: calcWithTaxCell('calcSale', 'Sale'),
      },
      {
        title: 'Sale GST', dataIndex: 'calcSaleTaxAmt', align: 'right', width: 145,
        onHeaderCell: saleHeader, onCell: saleCell,
        render: calcGstCell('calcSale'),
      },
      {
        title: 'Calc Sale (Ex-GST)', dataIndex: 'calcSaleBase', align: 'right', width: 150,
        onHeaderCell: saleHeader, onCell: saleCell,
        render: calcExGstCell('calcSale'),
      },
    ],
  },
  {
    title: 'Calculated Differences',
    onHeaderCell: diffHeader,
    children: [
      {
        title: 'Calc Sale − Calc Pur', dataIndex: 'calcMarginDiff', align: 'right', width: 145,
        onHeaderCell: diffHeader, onCell: diffCell,
        render: signedDiffCell('Calculated Sale (Ex-GST) minus Calculated Purchase (Ex-GST)'),
      },
      {
        title: 'Calc Pur − Pur Cost', dataIndex: 'calcPurchaseVsFinalDiff', align: 'right', width: 145,
        onHeaderCell: diffHeader, onCell: diffCell,
        render: signedDiffCell('Calculated Purchase (Ex-GST) minus sheet Purchase Cost (Ex-GST)'),
      },
      {
        title: 'Calc Sale − Sale Cost', dataIndex: 'calcSaleVsFinalDiff', align: 'right', width: 145,
        onHeaderCell: diffHeader, onCell: diffCell,
        render: signedDiffCell('Calculated Sale (Ex-GST) minus sheet Sale Cost (Ex-GST)'),
      },
    ],
  },
  {
    title: 'Calc vs PO/DF (Ex-GST)',
    onHeaderCell: poDfHeader,
    children: [
      {
        title: 'Calc Sale − PO', dataIndex: 'calcSaleBaseMinusPo', align: 'right', width: 135,
        onHeaderCell: poDfHeader, onCell: poDfCell,
        render: signedDiffCell('Calculated Sale (Ex-GST) minus PO Cost'),
      },
      {
        title: 'Calc Sale − DF', dataIndex: 'calcSaleBaseMinusDf', align: 'right', width: 135,
        onHeaderCell: poDfHeader, onCell: poDfCell,
        render: signedDiffCell('Calculated Sale (Ex-GST) minus DF Cost'),
      },
    ],
  },
];

/** Master SKU + current sale cost + current PO and DF cost + live margin/GST calculations in one grid. */
export function CompleteMappedView({ brands = [], categories = [] }) {
  const { hasPermission } = useAuth();
  const canExport = hasPermission(PERMISSIONS.MAPPED_VIEW_EXPORT);
  const list = usePagedList(getCompleteMappedView);
  const [exportOpen, setExportOpen] = useState(false);

  return (
    <div className={styles.pageContainer}>
      {list.error && <Alert type="error" showIcon title="Could not load the mapped view" description={list.error} />}
      <div className={styles.filterRow}>
        <Input.Search allowClear placeholder="Search Master SKU, product, ASIN, seller" className={styles.search} onSearch={value => list.setFilters({ search: value.trim() })} />
        <Select allowClear showSearch placeholder="Brand" className={styles.select} options={toOptions(brands)} value={list.filters.brand} onChange={brand => list.setFilters({ brand })} />
        <Select allowClear showSearch placeholder="Category" className={styles.select} options={toOptions(categories)} value={list.filters.category} onChange={category => list.setFilters({ category })} />
        <Input.Search allowClear placeholder="Vendor code" className={styles.select} onSearch={value => list.setFilters({ vendorCode: value.trim() })} />
        {canExport && (
          <Button
            icon={<DownloadOutlined />}
            onClick={() => setExportOpen(true)}
            style={{ marginLeft: 'auto' }}
          >
            Export
          </Button>
        )}
      </div>
      <div className={styles.calcLegend}>
        <span className={`${styles.legendSwatch} ${styles.legendPurchase}`}>Purchase Margin (Calc)</span>
        <span className={`${styles.legendSwatch} ${styles.legendSale}`}>Sale Margin (Calc)</span>
        <span className={`${styles.legendSwatch} ${styles.legendDiff}`}>Differences</span>
        <span className={`${styles.legendSwatch} ${styles.legendPoDf}`}>Calc vs PO/DF (Ex-GST)</span>
        <span>Computed live from Channel Price, submitted seller margin slabs, and active GST slabs (GST = withTax × GST% / (100 + GST%), ex-GST = withTax − GST).</span>
      </div>
      <Table
        tableLayout="fixed"
        size="small"
        bordered
        rowKey={record => `${record.masterSkuId}:${record.asinCode || 'no-asin'}:${record.saleCostId || 'none'}`}
        columns={COLUMNS}
        dataSource={list.items}
        loading={list.loading}
        onChange={list.onTableChange}
        scroll={{ x: 4465 }}
        pagination={{ current: list.page, pageSize: list.pageSize, total: list.total, showSizeChanger: true, pageSizeOptions: PAGE_SIZE_OPTIONS, showTotal: total => `${total} rows` }}
      />
      {canExport && (
        <MappedViewExportModal
          open={exportOpen}
          filters={list.filters}
          totalRows={list.total}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>
  );
}

export default CompleteMappedView;
