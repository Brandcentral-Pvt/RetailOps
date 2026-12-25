import React, { useState, useMemo, useEffect } from 'react';
import { Alert, Button, Form, Input, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Tooltip, Typography, Upload, message } from 'antd';
import { DeleteOutlined, DownloadOutlined, EditOutlined, InboxOutlined, PlusOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import { useAuth } from '../../../contexts/AuthContext';
import { useRemoteData } from '../hooks/useRemoteData';
import { exportVendorCodes, listSellerCodes, listSellersWithCodes, saveBlob } from '../services/saleCostMarginApi';
import { useVendorCodes } from '../hooks/useVendorCodes';
import { PageHeader } from '../components/PageHeader';
import { formatDateTime, textOrDash } from '../components/formatters';
import { CODE_TYPE_COLORS, CODE_TYPE_OPTIONS, PAGE_SIZE_OPTIONS, PERMISSIONS, VENDOR_CODE_SHEET_COLUMNS } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const STATUS_OPTIONS = [{ label: 'Active', value: 'true' }, { label: 'Inactive', value: 'false' }];

function getSellerCodeOptions(seller) {
  const options = [];
  if (!seller) return options;
  if (seller.poCode) {
    const codes = String(seller.poCode).split(',').map(c => c.trim()).filter(Boolean);
    for (const code of codes) {
      options.push({
        value: `${code}|PO`,
        label: `PO: ${code}`,
        vendorCode: code,
        codeType: 'PO',
        warehouseCode: seller.warehouseCode || '',
      });
    }
  }
  if (seller.dfCode) {
    const codes = String(seller.dfCode).split(',').map(c => c.trim()).filter(Boolean);
    for (const code of codes) {
      options.push({
        value: `${code}|DF`,
        label: `DF: ${code}`,
        vendorCode: code,
        codeType: 'DF',
        warehouseCode: seller.warehouseCode || '',
      });
    }
  }
  return options;
}

function BulkImportModal({ open, onClose, onImport }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const close = () => {
    if (busy) return;
    setFile(null); setResult(null); setError(null);
    onClose();
  };

  const run = async () => {
    setBusy(true); setError(null);
    try {
      setResult(await onImport(file));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Import vendor codes"
      onCancel={close}
      destroyOnHidden
      maskClosable={false}
      footer={result
        ? [<Button key="done" type="primary" onClick={close}>Done</Button>]
        : [
          <Button key="cancel" onClick={close} disabled={busy}>Cancel</Button>,
          <Button key="import" type="primary" loading={busy} disabled={!file} onClick={run}>Import</Button>,
        ]}
    >
      <Space orientation="vertical" size="middle" className={styles.fullWidth}>
        {error && <Alert type="error" showIcon title={error} />}
        {!result && (
          <>
            <Upload.Dragger
              accept=".xlsx,.xls,.csv"
              multiple={false}
              maxCount={1}
              fileList={file ? [{ uid: 'selected', name: file.name, status: 'done' }] : []}
              beforeUpload={selected => { setFile(selected); setError(null); return false; }}
              onRemove={() => setFile(null)}
            >
              <p className="ant-upload-drag-icon"><InboxOutlined /></p>
              <p className="ant-upload-text">Click or drag the sheet here</p>
              <p className="ant-upload-hint">Headers in the first row. A code used for both PO and DF needs one row per type.</p>
            </Upload.Dragger>
            <Typography.Text type="secondary">
              Required columns: {VENDOR_CODE_SHEET_COLUMNS.required.join(', ')} (PO or DF). Optional: {VENDOR_CODE_SHEET_COLUMNS.optional.join(', ')}.
            </Typography.Text>
          </>
        )}
        {result && (
          <>
            <Alert
              type={result.errors.length ? 'warning' : 'success'}
              showIcon
              title={`${result.created} created, ${result.updated} updated, ${result.skipped} unchanged, ${result.errors.length} with errors`}
            />
            {result.errors.length > 0 && (
              <Table
                size="small"
                rowKey="row"
                pagination={{ pageSize: 8, hideOnSinglePage: true }}
                columns={[{ title: 'Row', dataIndex: 'row', width: 70 }, { title: 'Problem', dataIndex: 'message' }]}
                dataSource={result.errors}
              />
            )}
          </>
        )}
      </Space>
    </Modal>
  );
}

const loadSellerCodes = (_query, options) => listSellerCodes(options);
const loadSellersWithCodes = (_query, options) => listSellersWithCodes(options);

export function VendorCodesPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission(PERMISSIONS.MANAGE_VENDOR_CODES);
  const canImport = hasPermission(PERMISSIONS.VENDOR_CODES_IMPORT);
  const canExport = hasPermission(PERMISSIONS.VENDOR_CODES_EXPORT);
  const canDelete = hasPermission(PERMISSIONS.VENDOR_CODES_DELETE);
  const sellers = useRemoteData(loadSellersWithCodes, null);
  const sellerCodes = useRemoteData(loadSellerCodes, null);
  const list = useVendorCodes();
  const [form] = Form.useForm();
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [selectedSellerId, setSelectedSellerId] = useState(null);

  const sellerOptions = useMemo(() => {
    if (!Array.isArray(sellers.data)) return [];
    return sellers.data.map(s => ({
      value: s.id,
      label: `${s.name} (${s.sellerId || 'No ID'})`,
      ...s,
    }));
  }, [sellers.data]);

  const selectedSeller = useMemo(() => {
    return sellers.data?.find(s => s.id === selectedSellerId) || null;
  }, [sellers.data, selectedSellerId]);

  const sellerCodeOptions = useMemo(() => getSellerCodeOptions(selectedSeller), [selectedSeller]);

  useEffect(() => {
    if (editing === null) {
      setTimeout(() => setSelectedSellerId(null), 0);
    }
  }, [editing]);

  const onSellerChange = sellerId => {
    setSelectedSellerId(sellerId);
    const seller = sellers.data?.find(s => s.id === sellerId) || null;
    const options = getSellerCodeOptions(seller);
    const first = options[0];
    form.setFieldsValue({
      sellerCode: first?.value || undefined,
      vendorCode: first?.vendorCode || '',
      codeType: first?.codeType || undefined,
      warehouseCode: first?.warehouseCode || seller?.warehouseCode || '',
      vendorName: seller?.name || '',
    });
  };

  const onSellerCodeChange = value => {
    if (!value) return;
    const opt = sellerCodeOptions.find(o => o.value === value);
    if (opt) {
      form.setFieldsValue({
        vendorCode: opt.vendorCode,
        codeType: opt.codeType,
        warehouseCode: opt.warehouseCode,
      });
    }
  };

  const submit = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      const body = editing.id
        ? { vendorName: values.vendorName || '', description: values.description || '', isActive: values.isActive }
        : {
            vendorCode: values.vendorCode,
            codeType: values.codeType,
            vendorName: values.vendorName || '',
            description: values.description || '',
            sellerId: values.sellerId || undefined,
            warehouseCode: values.warehouseCode || undefined,
          };
      await list.save(editing.id, body);
      message.success(editing.id ? 'Vendor code updated' : 'Vendor code created');
      setEditing(null);
      sellerCodes.reload();
      sellers.reload();
    } catch (error) {
      message.error(error.message);
    } finally {
      setSaving(false);
    }
  };

  const runExport = async () => {
    setExporting(true);
    try {
      saveBlob(await exportVendorCodes(list.filters), `vendor-codes-${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (error) {
      message.error(error.message);
    } finally {
      setExporting(false);
    }
  };

  const remove = async record => {
    try {
      await list.remove(record.id);
      message.success(`Seller code ${record.vendorCode} (${record.codeType}) deleted`);
    } catch (error) {
      message.error(error.message);
    }
  };

  const columns = [
    { title: 'Seller Code', dataIndex: 'vendorCode', sorter: true, width: 160 },
    { title: 'Type', dataIndex: 'codeType', sorter: true, width: 90, render: value => <Tag color={CODE_TYPE_COLORS[value]}>{value}</Tag> },
    { title: 'Seller Name', dataIndex: 'vendorName', sorter: true, width: 240, render: textOrDash },
    { title: 'Status', dataIndex: 'isActive', sorter: true, width: 110, render: value => <Tag color={value ? 'success' : 'default'}>{value ? 'Active' : 'Inactive'}</Tag> },
    { title: 'Cost Records', dataIndex: 'costRecords', align: 'right', width: 130 },
    { title: 'Created', dataIndex: 'createdAt', sorter: true, width: 160, render: formatDateTime },
    (canManage || canDelete) && {
      title: 'Actions', key: 'actions', width: 110,
      render: (_, record) => (
        <Space>
          {canManage && <Tooltip title="Edit"><Button type="text" icon={<EditOutlined />} onClick={() => setEditing(record)} /></Tooltip>}
          {canDelete && (
            <Popconfirm title={`Delete ${record.vendorCode} (${record.codeType})?`} description="A seller code with cost records cannot be deleted; deactivate it instead." okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => remove(record)}>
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
        title="Seller Codes"
        description="Register each seller's PO/DF codes. Cost uploads are checked against this list, and it decides whether a cost row is PO or DF."
        error={list.error}
        actions={(
          <>
            <Button icon={<ReloadOutlined />} onClick={list.reload}>Refresh</Button>
            {canExport && <Button icon={<DownloadOutlined />} loading={exporting} onClick={runExport}>Export</Button>}
            {canImport && <Button icon={<UploadOutlined />} onClick={() => setImportOpen(true)}>Import</Button>}
            {canManage && <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing({})}>Add Seller Code</Button>}
          </>
        )}
      />

      <div className={styles.filterRow}>
        <Input.Search allowClear placeholder="Search seller code or name" className={styles.search} onSearch={value => list.setFilters({ search: value.trim() })} />
        <Select allowClear placeholder="PO or DF" className={styles.select} options={CODE_TYPE_OPTIONS} value={list.filters.codeType} onChange={codeType => list.setFilters({ codeType })} />
        <Select allowClear placeholder="Status" className={styles.select} options={STATUS_OPTIONS} value={list.filters.isActive} onChange={isActive => list.setFilters({ isActive })} />
      </div>

      {Array.isArray(sellerCodes.data) && sellerCodes.data.length > 0 && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          title="Seller codes (from Sellers)"
          description={(
            <Space wrap size={[8, 8]}>
              {sellerCodes.data.map(s => (
                <span key={s.id}>
                  <Typography.Text strong>{s.name}</Typography.Text>
                  {s.poCode ? <> PO: <Tag color="blue">{s.poCode}</Tag></> : null}
                  {s.dfCode ? <> DF: <Tag color="purple">{s.dfCode}</Tag></> : null}
                  {s.warehouseCode ? <> WH: <Tag>{s.warehouseCode}</Tag></> : null}
                </span>
              ))}
            </Space>
          )}
        />
      )}

      <Table
        tableLayout="fixed"
        size="middle"
        rowKey="id"
        columns={columns}
        dataSource={list.items}
        loading={list.loading}
        onChange={list.onTableChange}
        scroll={{ x: 1000 }}
        pagination={{ current: list.page, pageSize: list.pageSize, total: list.total, showSizeChanger: true, pageSizeOptions: PAGE_SIZE_OPTIONS, showTotal: total => `${total} seller codes` }}
      />

      <Modal
        open={editing !== null}
        title={editing?.id ? 'Edit seller code ' + editing.vendorCode + ' (' + editing.codeType + ')' : 'Add seller code'}
        okText={editing?.id ? 'Save' : 'Create'}
        confirmLoading={saving}
        onOk={submit}
        onCancel={() => setEditing(null)}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" preserve={false} initialValues={editing?.id ? editing : { isActive: true }}>
          <Form.Item name="sellerId" label="Seller" rules={[{ required: !editing?.id, message: 'Select a seller' }]} extra="Choose a seller from the database. Their PO/DF codes will be available below.">
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="Select seller"
              options={sellerOptions.map(o => ({ label: o.label, value: o.value }))}
              onChange={onSellerChange}
              disabled={Boolean(editing?.id)}
            />
          </Form.Item>
          {selectedSeller && sellerCodeOptions.length > 0 ? (
            <>
              <Form.Item name="sellerCode" label="Seller code" rules={[{ required: true, message: 'Select a seller code' }]} extra="Choose from the selected seller's PO/DF codes. Seller code and type will be set automatically.">
                <Select
                  showSearch
                  placeholder="Select seller code (e.g. PO: SELPO)"
                  options={sellerCodeOptions.map(o => ({ label: o.label, value: o.value }))}
                  onChange={onSellerCodeChange}
                  disabled={Boolean(editing?.id)}
                />
              </Form.Item>
              <Form.Item name="vendorCode" noStyle>{() => <Input type="hidden" />}</Form.Item>
              <Form.Item name="codeType" noStyle>{() => <Input type="hidden" />}</Form.Item>
            </>
          ) : selectedSeller ? (
            <>
              <Form.Item name="vendorCode" label="Seller code" normalize={value => value?.toUpperCase()} rules={[{ required: true, whitespace: true, message: 'Enter the seller code' }, { max: 50 }]}>
                <Input disabled={Boolean(editing?.id)} placeholder="e.g. KR8EV" />
              </Form.Item>
              <Form.Item name="codeType" label="Type" rules={[{ required: true, message: 'Choose PO or DF' }]} extra="Register the code once for PO and once for DF if it is used for both.">
                <Select disabled={Boolean(editing?.id)} options={CODE_TYPE_OPTIONS} />
              </Form.Item>
            </>
          ) : (
            <>
              <Form.Item name="vendorCode" label="Seller code" normalize={value => value?.toUpperCase()} rules={[{ required: true, whitespace: true, message: 'Enter the seller code' }, { max: 50 }]}>
                <Input disabled={Boolean(editing?.id)} placeholder="e.g. KR8EV" />
              </Form.Item>
              <Form.Item name="codeType" label="Type" rules={[{ required: true, message: 'Choose PO or DF' }]} extra="Register the code once for PO and once for DF if it is used for both.">
                <Select disabled={Boolean(editing?.id)} options={CODE_TYPE_OPTIONS} />
              </Form.Item>
            </>
          )}
          {(selectedSeller || editing?.id) && (
            <Form.Item name="vendorName" label="Seller name">
              <Input disabled={!editing?.id} placeholder="Seller name" />
            </Form.Item>
          )}
          <Form.Item name="description" label="Description" rules={[{ max: 4000 }]}>
            <Input.TextArea rows={2} placeholder="Optional notes" />
          </Form.Item>
          <Form.Item name="warehouseCode" label="Warehouse code" rules={[{ max: 255 }]}>
            <Input placeholder="Optional, e.g. WH1" />
          </Form.Item>
          {editing?.id && (
            <Form.Item name="isActive" label="Active" valuePropName="checked" extra="Uploads for an inactive vendor code are rejected.">
              <Switch />
            </Form.Item>
          )}
        </Form>
      </Modal>

      <BulkImportModal open={importOpen} onClose={() => setImportOpen(false)} onImport={list.bulkImport} />
    </div>
  );
}

export default VendorCodesPage;
