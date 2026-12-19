import React, { useEffect, useRef, useState } from 'react';
import { Button, Descriptions, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Switch, Table, Tooltip, Typography, message } from 'antd';
import { DeleteOutlined, DownloadOutlined, EditOutlined, EyeOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import { useAuth } from '../../../contexts/AuthContext';
import { useSaleCostData } from '../hooks/useSaleCostData';
import { useMasterSkuFacets } from '../hooks/useMasterSkus';
import { confirmSaleCostImport, getSaleCostRecord, previewSaleCostSheet } from '../services/saleCostMarginApi';
import { PageHeader } from '../components/PageHeader';
import { UploadWizard } from '../components/UploadWizard';
import { formatDateTime, formatMoney, formatPercent, textOrDash } from '../components/formatters';
import { PAGE_SIZE_OPTIONS, PERMISSIONS, SALE_COST_SHEET_COLUMNS } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const money = value => formatMoney(value);
const toOptions = values => values.map(value => ({ label: value, value }));

const MONEY_FIELDS = [
  ['mrpPrice', 'MRP Price'], ['channelPrice', 'Channel Price (ASP)'],
  ['purchaseCost', 'Purchase Cost'], ['purchaseTaxAmt', 'Purchase Tax Amt'], ['finalPurchaseCost', 'Final Purchase Cost'],
  ['saleCost', 'Sale Cost'], ['saleTaxAmt', 'Sale Tax Amt'], ['finalSaleCost', 'Final Sale Cost'],
];
const PERCENT_FIELDS = [
  ['purchaseMarginPct', 'Purchase Margin %'], ['purchaseTaxPct', 'Purchase Tax %'],
  ['saleMarginPct', 'Sale Margin %'], ['saleTaxPct', 'Sale Tax %'],
];
const EDITABLE = ['sellerName', 'sellerSku', ...MONEY_FIELDS.map(([name]) => name), ...PERCENT_FIELDS.map(([name]) => name)];

const SAMPLE_COLUMNS = [
  { title: 'Row', dataIndex: 'rowNumber', width: 60 },
  { title: 'Master SKU', dataIndex: 'masterSku' },
  { title: 'ASIN', dataIndex: 'asinCode', render: textOrDash },
  { title: 'Item Name', dataIndex: 'productName', ellipsis: true },
  { title: 'MRP', dataIndex: 'mrpPrice', align: 'right', render: money },
  { title: 'Channel Price', dataIndex: 'channelPrice', align: 'right', render: money },
  { title: 'Final Purchase Cost', dataIndex: 'finalPurchaseCost', align: 'right', render: money },
  { title: 'Final Sale Cost', dataIndex: 'finalSaleCost', align: 'right', render: money },
  { title: 'Sale Margin', dataIndex: 'saleMarginPct', align: 'right', render: formatPercent },
];

const previewSummary = preview => [
  { label: 'Rows in file', value: preview.totalRows },
  { label: 'Valid', value: preview.validRows },
  { label: 'With errors', value: preview.invalidRows },
  { label: 'Duplicates in file', value: preview.duplicateRows },
  { label: 'New Master SKUs', value: preview.newMasterSkus },
];

const importSummary = result => [
  { label: 'New records', value: result.saleCostRecordsCreated },
  { label: 'Updated costs', value: result.saleCostRecordsUpdated },
  { label: 'Master SKUs created', value: result.masterSkusCreated },
  { label: 'Skipped rows', value: result.skipped },
];

function DetailModal({ record, onClose }) {
  if (!record) return null;
  const items = [
    ['Master SKU', record.masterSku], ['Product', textOrDash(record.productName)], ['ASIN', textOrDash(record.asinCode)],
    ['Seller', textOrDash(record.sellerName)], ['Seller SKU', textOrDash(record.sellerSku)], ['Brand', textOrDash(record.brand)],
    ['Category', textOrDash(record.category)], ['HSN', textOrDash(record.hsnCode)],
    ...MONEY_FIELDS.map(([name, label]) => [label, money(record[name])]),
    ...PERCENT_FIELDS.map(([name, label]) => [label, formatPercent(record[name])]),
    ['Source file', textOrDash(record.sourceFileName)], ['Source row', textOrDash(record.sourceRowNumber)],
    ['Uploaded', formatDateTime(record.createdAt)], ['Last edited', formatDateTime(record.updatedAt)],
  ];
  return (
    <Modal open title={`Sale cost — ${record.masterSku}`} width={860} footer={null} onCancel={onClose}>
      <Descriptions size="small" bordered column={2} items={items.map(([label, children]) => ({ key: label, label, children }))} />
      {record.rawRow && (
        <>
          <Typography.Title level={5}>Row as uploaded</Typography.Title>
          <div className={styles.rawRow}>
            <Descriptions size="small" bordered column={2} items={Object.entries(record.rawRow).map(([label, value]) => ({ key: label, label, children: String(value) }))} />
          </div>
        </>
      )}
    </Modal>
  );
}

export function SaleCostPage() {
  const { hasPermission } = useAuth();
  const canImport = hasPermission(PERMISSIONS.SALE_COST_IMPORT);
  const canExport = hasPermission(PERMISSIONS.SALE_COST_EXPORT);
  const canDelete = hasPermission(PERMISSIONS.SALE_COST_DELETE);
  const list = useSaleCostData();
  const facets = useMasterSkuFacets();
  const [form] = Form.useForm();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [detail, setDetail] = useState(null);
  const tableShellRef = useRef(null);
  const [tableWidth, setTableWidth] = useState(null);

  useEffect(() => {
    const node = tableShellRef.current;
    if (!node) return undefined;
    const measure = () => setTableWidth(Math.round(node.clientWidth));
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  const showDetail = async record => {
    try {
      setDetail((await getSaleCostRecord(record.id)).data);
    } catch (error) {
      message.error(error.message);
    }
  };

  const submitEdit = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      await list.update(editing.id, Object.fromEntries(EDITABLE.map(name => [name, values[name] ?? null])));
      message.success('Sale cost record updated');
      setEditing(null);
    } catch (error) {
      message.error(error.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async record => {
    try {
      await list.remove(record.id);
      message.success('Sale cost record deleted');
    } catch (error) {
      message.error(error.message);
    }
  };

  const runExport = async () => {
    setExporting(true);
    try {
      await list.exportCurrent();
    } catch (error) {
      message.error(error.message);
    } finally {
      setExporting(false);
    }
  };

  // Keep product identity visible on wide screens. On narrow layouts release
  // the pins so they do not consume the whole viewport, matching the GMS matrix.
  const pinIdentity = tableWidth === null || tableWidth >= 680;
  const pinnedCell = pinIdentity ? styles.pinnedCell : undefined;
  const tableScrollX = Math.max(1690, tableWidth || 800);
  const columns = [
    { title: 'Master SKU', dataIndex: 'masterSku', sorter: true, fixed: pinIdentity ? 'left' : undefined, className: pinnedCell, width: 190 },
    { title: 'ASIN', dataIndex: 'asinCode', sorter: true, fixed: pinIdentity ? 'left' : undefined, className: pinnedCell, width: 130, render: textOrDash },
    { title: 'Product', dataIndex: 'productName', sorter: true, ellipsis: true, width: 240, render: textOrDash },
    { title: 'Seller', dataIndex: 'sellerName', sorter: true, width: 150, render: textOrDash },
    { title: 'MRP', dataIndex: 'mrpPrice', sorter: true, align: 'right', width: 110, render: money },
    { title: 'Channel Price', dataIndex: 'channelPrice', sorter: true, align: 'right', width: 130, render: money },
    { title: 'Purchase Margin', dataIndex: 'purchaseMarginPct', sorter: true, align: 'right', width: 140, render: formatPercent },
    { title: 'Final Purchase Cost', dataIndex: 'finalPurchaseCost', sorter: true, align: 'right', width: 160, render: money },
    { title: 'Sale Margin', dataIndex: 'saleMarginPct', sorter: true, align: 'right', width: 120, render: formatPercent },
    { title: 'Final Sale Cost', dataIndex: 'finalSaleCost', sorter: true, align: 'right', width: 140, render: money },
    { title: 'Uploaded', dataIndex: 'createdAt', sorter: true, width: 150, render: formatDateTime },
    {
      title: 'Actions', key: 'actions', width: 130,
      render: (_, record) => (
        <Space>
          <Tooltip title="Details"><Button type="text" icon={<EyeOutlined />} onClick={() => showDetail(record)} /></Tooltip>
          {canImport && <Tooltip title="Edit"><Button type="text" icon={<EditOutlined />} onClick={() => setEditing(record)} /></Tooltip>}
          {canDelete && (
            <Popconfirm title="Delete this sale cost record?" okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => remove(record)}>
              <Tooltip title="Delete"><Button type="text" danger icon={<DeleteOutlined />} /></Tooltip>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  const showingHistory = list.filters.latestOnly === false;

  return (
    <div className={styles.pageContainer}>
      <PageHeader
        title="Sale Cost"
        description="Costs and margins from the accounting panel sheet, per Master SKU and ASIN. The latest upload is shown for each product."
        error={list.error}
        actions={(
          <>
            <Button icon={<ReloadOutlined />} onClick={list.reloadAll}>Refresh</Button>
            {canExport && <Button icon={<DownloadOutlined />} loading={exporting} onClick={runExport}>Export</Button>}
            {canImport && <Button type="primary" icon={<UploadOutlined />} onClick={() => setUploadOpen(true)}>Upload Sale Cost Sheet</Button>}
          </>
        )}
      />

      <div className={styles.filterRow}>
        <Input.Search allowClear placeholder="Search Master SKU, product, ASIN, SKU" className={styles.search} onSearch={value => list.setFilters({ search: value.trim() })} />
        <Select allowClear showSearch placeholder="Brand" className={styles.select} options={toOptions(facets.brands)} value={list.filters.brand} onChange={brand => list.setFilters({ brand })} />
        <Select allowClear showSearch placeholder="Category" className={styles.select} options={toOptions(facets.categories)} value={list.filters.category} onChange={category => list.setFilters({ category })} />
        <Select
          allowClear
          placeholder="Upload"
          className={styles.selectWide}
          value={list.filters.batchId}
          onChange={batchId => list.setFilters({ batchId })}
          options={list.batches.map(batch => ({ value: batch.id, label: `${formatDateTime(batch.startedAt)} · ${batch.fileName || 'upload'} (${batch.processedRows})` }))}
        />
        <Tooltip title="Also list the rows of earlier uploads that a later upload replaced">
          <Space>
            <Switch checked={showingHistory} disabled={Boolean(list.filters.batchId)} onChange={checked => list.setFilters({ latestOnly: checked ? false : undefined })} />
            <Typography.Text>Include earlier uploads</Typography.Text>
          </Space>
        </Tooltip>
      </div>

      <div ref={tableShellRef} className={styles.tableShell}>
        <Table
          tableLayout="fixed"
          size="middle"
          rowKey="id"
          columns={columns}
          dataSource={list.items}
          loading={list.loading}
          onChange={list.onTableChange}
          scroll={{ x: tableScrollX }}
          pagination={{ current: list.page, pageSize: list.pageSize, total: list.total, showSizeChanger: true, pageSizeOptions: PAGE_SIZE_OPTIONS, showTotal: total => `${total} records` }}
        />
      </div>

      <UploadWizard
        open={uploadOpen}
        title="Upload Sale Cost Sheet"
        hint="Accounting panel export (.xlsx, .xls or .csv, up to 20 MB). The header row is detected automatically."
        expectedColumns={SALE_COST_SHEET_COLUMNS}
        sampleColumns={SAMPLE_COLUMNS}
        summaryItems={previewSummary}
        resultItems={importSummary}
        onPreview={file => previewSaleCostSheet(file)}
        onConfirm={confirmSaleCostImport}
        onImported={() => { list.reloadAll(); facets.reload(); }}
        onClose={() => setUploadOpen(false)}
      />

      <Modal
        open={Boolean(editing)}
        title={`Edit sale cost — ${editing?.masterSku || ''}${editing?.asinCode ? ` / ${editing.asinCode}` : ''}`}
        width={720}
        okText="Save"
        confirmLoading={saving}
        onOk={submitEdit}
        onCancel={() => setEditing(null)}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" preserve={false} initialValues={editing || {}}>
          <div className={styles.statRow}>
            <Form.Item name="sellerName" label="Seller name"><Input maxLength={255} /></Form.Item>
            <Form.Item name="sellerSku" label="Seller SKU"><Input maxLength={100} /></Form.Item>
          </div>
          <div className={styles.statRow}>
            {MONEY_FIELDS.map(([name, label]) => (
              <Form.Item key={name} name={name} label={label}><InputNumber min={0} precision={2} className={styles.fullWidth} /></Form.Item>
            ))}
            {PERCENT_FIELDS.map(([name, label]) => (
              <Form.Item key={name} name={name} label={label}><InputNumber precision={4} className={styles.fullWidth} /></Form.Item>
            ))}
          </div>
        </Form>
      </Modal>

      <DetailModal record={detail} onClose={() => setDetail(null)} />
    </div>
  );
}

export default SaleCostPage;
