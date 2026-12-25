import React, { useState } from 'react';
import { Alert, Button, Card, DatePicker, Descriptions, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Statistic, Switch, Table, Tag, Tooltip, Typography, message } from 'antd';
import { DeleteOutlined, DownloadOutlined, EditOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useAuth } from '../../../contexts/AuthContext';
import { usePoDfCostData } from '../hooks/usePoDfCostData';
import { useVendorCodeOptions } from '../hooks/useVendorCodes';
import { confirmPoDfCostImport, getPoDfForAsin, previewPoDfCostSheet } from '../services/saleCostMarginApi';
import { PageHeader } from '../components/PageHeader';
import { UploadWizard } from '../components/UploadWizard';
import { formatDate, formatDateTime, formatMoney, formatPercent, formatSignedMoney, textOrDash } from '../components/formatters';
import { CODE_TYPE_COLORS, CODE_TYPE_OPTIONS, PAGE_SIZE_OPTIONS, PERMISSIONS, PO_DF_COST_SHEET_COLUMNS, UPLOAD_CODE_TYPE_OPTIONS } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const typeTag = value => <Tag color={CODE_TYPE_COLORS[value]}>{value}</Tag>;

const SAMPLE_COLUMNS = [
  { title: 'Row', dataIndex: 'rowNumber', width: 60 },
  { title: 'Vendor', dataIndex: 'vendorCode' },
  { title: 'Type', dataIndex: 'codeType', render: typeTag },
  { title: 'ASIN', dataIndex: 'asinCode' },
  { title: 'Model #', dataIndex: 'modelNumber', render: textOrDash },
  { title: 'Effective Date', dataIndex: 'proposedEffectiveDate', render: formatDate },
  { title: 'Current Cost', dataIndex: 'currentCost', align: 'right', render: (value, row) => formatMoney(value, row.currentCostCurrency) },
  { title: 'Cost', dataIndex: 'costPrice', align: 'right', render: (value, row) => formatMoney(value, row.costCurrency) },
];

const previewSummary = preview => [
  { label: 'Rows in file', value: preview.totalRows },
  { label: 'Valid', value: preview.validRows },
  { label: 'With errors', value: preview.invalidRows },
  { label: 'PO rows', value: preview.poCount },
  { label: 'DF rows', value: preview.dfCount },
  { label: 'ASINs with PO and DF', value: preview.asinsWithBoth },
];

const importSummary = result => [
  { label: 'PO rows', value: result.poCount },
  { label: 'DF rows', value: result.dfCount },
  { label: 'New records', value: result.poDfRecordsCreated },
  { label: 'Updated costs', value: result.poDfRecordsUpdated },
];

function CostCard({ title, color, records }) {
  return (
    <Card size="small" title={<Tag color={color}>{title}</Tag>}>
      {records.length === 0 && <Typography.Text type="secondary">No {title} cost for this ASIN</Typography.Text>}
      {records.map(record => (
        <Descriptions
          key={record.id}
          size="small"
          column={1}
          items={[
            { key: 'vendor', label: 'Vendor', children: `${record.vendorCode}${record.vendorName ? ` — ${record.vendorName}` : ''}` },
            { key: 'cost', label: 'Cost', children: formatMoney(record.costPrice, record.costCurrency) },
            { key: 'current', label: 'Current cost', children: formatMoney(record.currentCost, record.currentCostCurrency) },
            { key: 'date', label: 'Effective date', children: formatDate(record.proposedEffectiveDate) },
            { key: 'status', label: 'Replenishment', children: textOrDash(record.replenishmentStatus) },
            { key: 'model', label: 'Model #', children: textOrDash(record.modelNumber) },
            { key: 'uploaded', label: 'Uploaded', children: formatDateTime(record.createdAt) },
          ]}
        />
      ))}
    </Card>
  );
}

/** Both the PO and the DF record of one ASIN, side by side. */
function AsinCostModal({ detail, onClose }) {
  if (!detail) return null;
  return (
    <Modal open title={`PO / DF cost — ${detail.asinCode}`} width={820} footer={null} onCancel={onClose}>
      <Space orientation="vertical" size="middle" className={styles.fullWidth}>
        {detail.asinTitle && <Typography.Text type="secondary">{detail.asinTitle}</Typography.Text>}
        {detail.hasBoth ? (
          <div className={styles.statRow}>
            <Statistic title="PO cost" value={formatMoney(detail.poCost)} />
            <Statistic title="DF cost" value={formatMoney(detail.dfCost)} />
            <Statistic title="DF − PO" value={formatSignedMoney(detail.difference)} />
            <Statistic title="Difference" value={formatPercent(detail.differencePct)} />
          </div>
        ) : (
          <Alert type="info" showIcon title={`This ASIN has only a ${detail.po.length ? 'PO' : 'DF'} cost.`} />
        )}
        <div className={styles.costPair}>
          <CostCard title="PO" color={CODE_TYPE_COLORS.PO} records={detail.po} />
          <CostCard title="DF" color={CODE_TYPE_COLORS.DF} records={detail.df} />
        </div>
      </Space>
    </Modal>
  );
}

export function PoDfCostPage() {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission(PERMISSIONS.PO_DF_EDIT);
  const canImport = hasPermission(PERMISSIONS.PO_DF_IMPORT);
  const canExport = hasPermission(PERMISSIONS.PO_DF_EXPORT);
  const canDelete = hasPermission(PERMISSIONS.PO_DF_DELETE);
  const list = usePoDfCostData();
  const vendorOptions = useVendorCodeOptions();
  const [form] = Form.useForm();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [asinDetail, setAsinDetail] = useState(null);

  const vendorSelectOptions = [...new Set([...vendorOptions.PO, ...vendorOptions.DF].map(vendor => vendor.vendorCode))]
    .sort()
    .map(code => ({ label: code, value: code }));

  const showAsin = async asinCode => {
    try {
      setAsinDetail((await getPoDfForAsin(asinCode)).data);
    } catch (error) {
      message.error(error.message);
    }
  };

  const submitEdit = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      await list.update(editing.id, {
        costPrice: values.costPrice,
        currentCost: values.currentCost ?? null,
        costCurrency: values.costCurrency || null,
        currentCostCurrency: values.currentCostCurrency || null,
        proposedEffectiveDate: values.proposedEffectiveDate ? values.proposedEffectiveDate.format('YYYY-MM-DD') : null,
        replenishmentStatus: values.replenishmentStatus || '',
        modelNumber: values.modelNumber || '',
        externalId: values.externalId || '',
      });
      message.success('Cost record updated');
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
      message.success('Cost record deleted');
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

  const columns = [
    {
      title: 'ASIN', dataIndex: 'asinCode', sorter: true, width: 140,
      render: value => <Button type="link" size="small" onClick={() => showAsin(value)}>{value}</Button>,
    },
    { title: 'Type', dataIndex: 'codeType', sorter: true, width: 80, render: typeTag },
    { title: 'Vendor', dataIndex: 'vendorCode', sorter: true, width: 120 },
    { title: 'Product', dataIndex: 'asinTitle', ellipsis: true, width: 260, render: (value, record) => textOrDash(value || record.productDescription) },
    { title: 'Model #', dataIndex: 'modelNumber', sorter: true, width: 170, render: textOrDash },
    { title: 'EAN/UPC', dataIndex: 'externalId', sorter: true, width: 160, render: textOrDash },
    { title: 'Current Cost', dataIndex: 'currentCost', sorter: true, align: 'right', width: 130, render: (value, record) => formatMoney(value, record.currentCostCurrency) },
    { title: 'Cost', dataIndex: 'costPrice', sorter: true, align: 'right', width: 130, render: (value, record) => formatMoney(value, record.costCurrency) },
    { title: 'Effective Date', dataIndex: 'proposedEffectiveDate', sorter: true, width: 140, render: formatDate },
    { title: 'Replenishment', dataIndex: 'replenishmentStatus', sorter: true, width: 150, render: textOrDash },
    { title: 'Uploaded', dataIndex: 'createdAt', sorter: true, width: 150, render: formatDateTime },
    (canEdit || canDelete) && {
      title: 'Actions', key: 'actions', width: 100,
      render: (_, record) => (
        <Space>
          {canEdit && <Tooltip title="Edit"><Button type="text" icon={<EditOutlined />} onClick={() => setEditing(record)} /></Tooltip>}
          {canDelete && (
            <Popconfirm title="Delete this cost record?" okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => remove(record)}>
              <Tooltip title="Delete"><Button type="text" danger icon={<DeleteOutlined />} /></Tooltip>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ].filter(Boolean);

  return (
    <div className={styles.pageContainer}>
      <PageHeader
        title="PO / DF Cost"
        description="Costs from the Amazon cost sheet. The same ASIN can have a PO cost and a DF cost; click an ASIN to see both."
        error={list.error}
        actions={(
          <>
            <Button icon={<ReloadOutlined />} onClick={list.reloadAll}>Refresh</Button>
            {canExport && <Button icon={<DownloadOutlined />} loading={exporting} onClick={runExport}>Export</Button>}
            {canImport && <Button type="primary" icon={<UploadOutlined />} onClick={() => setUploadOpen(true)}>Upload PO/DF Cost Sheet</Button>}
          </>
        )}
      />

      <div className={styles.filterRow}>
        <Input.Search allowClear placeholder="Search ASIN, vendor, model, EAN" className={styles.search} onSearch={value => list.setFilters({ search: value.trim() })} />
        <Select allowClear placeholder="PO or DF" className={styles.select} options={CODE_TYPE_OPTIONS} value={list.filters.codeType} onChange={codeType => list.setFilters({ codeType })} />
        <Select allowClear showSearch placeholder="Vendor code" className={styles.select} options={vendorSelectOptions} value={list.filters.vendorCode} onChange={vendorCode => list.setFilters({ vendorCode })} />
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
            <Switch checked={list.filters.latestOnly === false} disabled={Boolean(list.filters.batchId)} onChange={checked => list.setFilters({ latestOnly: checked ? false : undefined })} />
            <Typography.Text>Include earlier uploads</Typography.Text>
          </Space>
        </Tooltip>
      </div>

      <Table
        tableLayout="fixed"
        size="middle"
        rowKey="id"
        columns={columns}
        dataSource={list.items}
        loading={list.loading}
        onChange={list.onTableChange}
        scroll={{ x: 1730 }}
        pagination={{ current: list.page, pageSize: list.pageSize, total: list.total, showSizeChanger: true, pageSizeOptions: PAGE_SIZE_OPTIONS, showTotal: total => `${total} records` }}
      />

      <UploadWizard
        open={uploadOpen}
        title="Upload PO/DF Cost Sheet"
        hint="Amazon cost sheet (.xlsx, .xls or .csv, up to 20 MB). The “Cost” tab is read and its header row is detected automatically."
        expectedColumns={PO_DF_COST_SHEET_COLUMNS}
        sampleColumns={SAMPLE_COLUMNS}
        summaryItems={previewSummary}
        resultItems={importSummary}
        codeTypeOptions={UPLOAD_CODE_TYPE_OPTIONS}
        onPreview={(file, { codeType }) => previewPoDfCostSheet(file, codeType)}
        onConfirm={confirmPoDfCostImport}
        onImported={list.reloadAll}
        onClose={() => setUploadOpen(false)}
      />

      <Modal
        open={Boolean(editing)}
        title={`Edit ${editing?.codeType || ''} cost — ${editing?.asinCode || ''} (${editing?.vendorCode || ''})`}
        okText="Save"
        confirmLoading={saving}
        onOk={submitEdit}
        onCancel={() => setEditing(null)}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          preserve={false}
          initialValues={editing ? { ...editing, proposedEffectiveDate: editing.proposedEffectiveDate ? dayjs(String(editing.proposedEffectiveDate).slice(0, 10)) : null } : {}}
        >
          <div className={styles.statRow}>
            <Form.Item name="costPrice" label="Cost" rules={[{ required: true, message: 'Enter the cost' }]}><InputNumber min={0} precision={4} className={styles.fullWidth} /></Form.Item>
            <Form.Item name="costCurrency" label="Cost currency" normalize={value => value?.toUpperCase()} rules={[{ pattern: /^[A-Z]{3}$/, message: '3-letter code' }]}><Input maxLength={3} /></Form.Item>
            <Form.Item name="currentCost" label="Current cost"><InputNumber min={0} precision={4} className={styles.fullWidth} /></Form.Item>
            <Form.Item name="currentCostCurrency" label="Current cost currency" normalize={value => value?.toUpperCase()} rules={[{ pattern: /^[A-Z]{3}$/, message: '3-letter code' }]}><Input maxLength={3} /></Form.Item>
          </div>
          <div className={styles.statRow}>
            <Form.Item name="proposedEffectiveDate" label="Effective date"><DatePicker format="DD/MM/YYYY" className={styles.fullWidth} /></Form.Item>
            <Form.Item name="replenishmentStatus" label="Replenishment status"><Input maxLength={100} /></Form.Item>
          </div>
          <div className={styles.statRow}>
            <Form.Item name="modelNumber" label="Model #"><Input maxLength={100} /></Form.Item>
            <Form.Item name="externalId" label="EAN/UPC"><Input maxLength={100} /></Form.Item>
          </div>
        </Form>
      </Modal>

      <AsinCostModal detail={asinDetail} onClose={() => setAsinDetail(null)} />
    </div>
  );
}

export default PoDfCostPage;
