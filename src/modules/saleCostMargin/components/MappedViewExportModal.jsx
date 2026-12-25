import React, { useMemo, useState } from 'react';
import { Alert, Button, Checkbox, Divider, Modal, Radio, Space, Tag, Typography, message } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { exportCompleteMappedView, saveBlob } from '../services/saleCostMarginApi';
import styles from '../pages/SaleCostMarginPages.module.css';

const COLUMN_GROUPS = [
  {
    key: 'identity',
    title: 'Identity & Prices',
    columns: [
      { key: 'masterSku', label: 'Master SKU' },
      { key: 'productName', label: 'Product' },
      { key: 'brand', label: 'Brand' },
      { key: 'asinCode', label: 'ASIN' },
      { key: 'mappedSellerName', label: 'Seller Name' },
      { key: 'mappedMarketplace', label: 'Marketplace' },
      { key: 'calcMarginRuleType', label: 'Purchase Margin Mode' },
      { key: 'sellerName', label: 'Sheet Seller' },
      { key: 'mrpPrice', label: 'MRP' },
      { key: 'channelPrice', label: 'Channel Price' },
    ],
  },
  {
    key: 'purchaseSheet',
    title: 'Purchase Data (Sheet)',
    columns: [
      { key: 'purchaseMarginPct', label: 'Purchase Margin (%)' },
      { key: 'purchaseCost', label: 'Purchase Cost' },
      { key: 'purchaseTaxPct', label: 'Purchase Tax (%)' },
      { key: 'purchaseTaxAmt', label: 'Purchase Tax Amt' },
      { key: 'finalPurchaseCost', label: 'Final Purchase Cost' },
    ],
  },
  {
    key: 'saleSheet',
    title: 'Sale Data (Sheet)',
    columns: [
      { key: 'saleMarginPct', label: 'Sale Margin (%)' },
      { key: 'saleCost', label: 'Sale Cost' },
      { key: 'finalSaleCost', label: 'Final Sale Cost' },
    ],
  },
  {
    key: 'poDf',
    title: 'PO / DF Data',
    columns: [
      { key: 'poVendorCode', label: 'PO Vendor' },
      { key: 'poCostPrice', label: 'PO Cost' },
      { key: 'dfVendorCode', label: 'DF Vendor' },
      { key: 'dfCostPrice', label: 'DF Cost' },
      { key: 'dfMinusPo', label: 'DF − PO' },
      { key: 'saleCostMinusPo', label: 'Sale Cost − PO' },
      { key: 'saleCostMinusDf', label: 'Sale Cost − DF' },
    ],
  },
  {
    key: 'calcPurchase',
    title: 'Purchase Margin (Calc)',
    columns: [
      { key: 'calcPurchaseWithTax', label: 'Calc Purchase (With Tax)' },
      { key: 'calcPurchaseTaxPct', label: 'Purchase GST (%)' },
      { key: 'calcPurchaseTaxAmt', label: 'Purchase GST Amt' },
      { key: 'calcPurchaseBase', label: 'Calc Purchase (Ex-GST)' },
    ],
  },
  {
    key: 'calcSale',
    title: 'Sale Margin (Calc)',
    columns: [
      { key: 'calcSaleWithTax', label: 'Calc Sale (With Tax)' },
      { key: 'calcSaleTaxPct', label: 'Sale GST (%)' },
      { key: 'calcSaleTaxAmt', label: 'Sale GST Amt' },
      { key: 'calcSaleBase', label: 'Calc Sale (Ex-GST)' },
    ],
  },
  {
    key: 'diffs',
    title: 'Calculated Differences (Ex-GST)',
    columns: [
      { key: 'calcMarginDiff', label: 'Calc Sale − Calc Pur' },
      { key: 'calcPurchaseVsFinalDiff', label: 'Calc Pur − Pur Cost' },
      { key: 'calcSaleVsFinalDiff', label: 'Calc Sale − Sale Cost' },
      { key: 'calcSaleBaseMinusPo', label: 'Calc Sale − PO' },
      { key: 'calcSaleBaseMinusDf', label: 'Calc Sale − DF' },
    ],
  },
];

const ALL_COLUMN_KEYS = COLUMN_GROUPS.flatMap(g => g.columns.map(c => c.key));

export function MappedViewExportModal({ open, filters, totalRows, onClose }) {
  const [scope, setScope] = useState('filtered');
  const [selectedKeys, setSelectedKeys] = useState(ALL_COLUMN_KEYS);
  const [downloading, setDownloading] = useState(false);

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const activeFilterTags = useMemo(() => {
    const labels = [];
    if (filters?.search) labels.push(`Search: ${filters.search}`);
    if (filters?.brand) labels.push(`Brand: ${filters.brand}`);
    if (filters?.category) labels.push(`Category: ${filters.category}`);
    if (filters?.vendorCode) labels.push(`Vendor: ${filters.vendorCode}`);
    return labels;
  }, [filters]);

  const toggleColumn = (key, checked) => {
    setSelectedKeys(prev => (checked ? [...new Set([...prev, key])] : prev.filter(k => k !== key)));
  };

  const toggleGroup = (group, checked) => {
    const groupKeys = group.columns.map(c => c.key);
    setSelectedKeys(prev => {
      if (checked) return [...new Set([...prev, ...groupKeys])];
      const drop = new Set(groupKeys);
      return prev.filter(k => !drop.has(k));
    });
  };

  const handleExport = async () => {
    if (selectedKeys.length === 0) return;
    setDownloading(true);
    try {
      const payload = {
        ...(scope === 'filtered' ? {
          search: filters?.search || undefined,
          brand: filters?.brand || undefined,
          category: filters?.category || undefined,
          vendorCode: filters?.vendorCode || undefined,
        } : {}),
        sortBy: filters?.sortBy || undefined,
        sortOrder: filters?.sortOrder || undefined,
        columns: ALL_COLUMN_KEYS.filter(key => selectedSet.has(key)),
      };
      const blob = await exportCompleteMappedView(payload);
      saveBlob(blob, `complete-mapped-view-${new Date().toISOString().slice(0, 10)}.xlsx`);
      message.success('Complete Mapped View exported');
      onClose();
    } catch (error) {
      message.error(error.message);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Export Complete Mapped View"
      width={760}
      onCancel={downloading ? undefined : onClose}
      destroyOnHidden
      footer={[
        <Button key="cancel" onClick={onClose} disabled={downloading}>Cancel</Button>,
        <Button
          key="export"
          type="primary"
          icon={<DownloadOutlined />}
          loading={downloading}
          disabled={selectedKeys.length === 0}
          onClick={handleExport}
        >
          Download Excel ({selectedKeys.length} columns)
        </Button>,
      ]}
    >
      <Space orientation="vertical" size="middle" className={styles.fullWidth}>
        <div>
          <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
            Rows to export
          </Typography.Text>
          <Radio.Group value={scope} onChange={e => setScope(e.target.value)}>
            <Radio value="filtered">Current filtered view ({totalRows} rows)</Radio>
            <Radio value="all">All rows (ignore active filters)</Radio>
          </Radio.Group>
          {scope === 'filtered' && activeFilterTags.length > 0 && (
            <Space wrap size={[4, 4]} style={{ marginTop: 8 }}>
              {activeFilterTags.map(tag => <Tag key={tag}>{tag}</Tag>)}
            </Space>
          )}
        </div>

        <Divider style={{ margin: '4px 0' }} />

        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <Typography.Text strong>
              Columns ({selectedKeys.length} / {ALL_COLUMN_KEYS.length})
            </Typography.Text>
            <Space size="small">
              <Button size="small" type="link" onClick={() => setSelectedKeys(ALL_COLUMN_KEYS)}>Select all</Button>
              <Button size="small" type="link" onClick={() => setSelectedKeys([])}>Clear all</Button>
            </Space>
          </div>

          {selectedKeys.length === 0 && (
            <Alert type="warning" showIcon title="Select at least one column to export." style={{ marginBottom: 8 }} />
          )}

          <div style={{ maxHeight: 360, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12, paddingRight: 4 }}>
            {COLUMN_GROUPS.map(group => {
              const count = group.columns.filter(c => selectedSet.has(c.key)).length;
              const allChecked = count === group.columns.length;
              const indeterminate = count > 0 && !allChecked;
              return (
                <div key={group.key} style={{ border: '1px solid #f0f0f0', borderRadius: 6, padding: '8px 12px' }}>
                  <Checkbox
                    checked={allChecked}
                    indeterminate={indeterminate}
                    onChange={e => toggleGroup(group, e.target.checked)}
                  >
                    <Typography.Text strong>{group.title}</Typography.Text>
                  </Checkbox>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(195px, 1fr))', gap: 6, marginTop: 8, paddingLeft: 24 }}>
                    {group.columns.map(col => (
                      <Checkbox
                        key={col.key}
                        checked={selectedSet.has(col.key)}
                        onChange={e => toggleColumn(col.key, e.target.checked)}
                      >
                        {col.label}
                      </Checkbox>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </Space>
    </Modal>
  );
}

export default MappedViewExportModal;
