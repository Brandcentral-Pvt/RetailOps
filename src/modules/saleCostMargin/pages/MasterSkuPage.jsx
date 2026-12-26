import React, { useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Tooltip, message } from 'antd';
import { DeleteOutlined, DownloadOutlined, EditOutlined, LinkOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useAuth } from '../../../contexts/AuthContext';
import { useMasterSkus, useMasterSkuFacets } from '../hooks/useMasterSkus';
import { useRemoteData } from '../hooks/useRemoteData';
import { exportMasterSkus, getMasterSkuMapping, saveBlob } from '../services/saleCostMarginApi';
import { PageHeader } from '../components/PageHeader';
import { formatDateTime, formatMoney, formatPercent, textOrDash } from '../components/formatters';
import { PAGE_SIZE_OPTIONS, PERMISSIONS } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const toOptions = values => values.map(value => ({ label: value, value }));
const loadMapping = (masterSkuId, options) => getMasterSkuMapping(masterSkuId, options);

const BASE_MAPPING_COLUMNS = [
  { title: 'ASIN', dataIndex: 'asinCode', render: textOrDash },
  { title: 'Title', dataIndex: 'asinTitle', ellipsis: true, render: textOrDash },
  { title: 'Seller', dataIndex: 'sellerName', render: textOrDash },
];
const SALE_COST_MAPPING_COLUMNS = [
  { title: 'Channel Price', dataIndex: 'channelPrice', align: 'right', render: value => formatMoney(value) },
  { title: 'Final Sale Cost', dataIndex: 'finalSaleCost', align: 'right', render: value => formatMoney(value) },
  { title: 'Sale Margin', dataIndex: 'saleMarginPct', align: 'right', render: formatPercent },
];
const PO_DF_MAPPING_COLUMNS = [
  { title: 'PO Cost', dataIndex: 'poCostPrice', align: 'right', render: value => formatMoney(value) },
  { title: 'DF Cost', dataIndex: 'dfCostPrice', align: 'right', render: value => formatMoney(value) },
];

function MappingModal({ masterSku, canViewSaleCost, canViewPoDf, onClose }) {
  const { data, loading, error } = useRemoteData(loadMapping, masterSku?.id, { enabled: Boolean(masterSku) });
  const mappings = masterSku && data && data.masterSku?.id === masterSku.id && Array.isArray(data.mappings) ? data.mappings : [];
  const columns = [
    ...BASE_MAPPING_COLUMNS,
    ...(canViewSaleCost ? SALE_COST_MAPPING_COLUMNS : []),
    ...(canViewPoDf ? PO_DF_MAPPING_COLUMNS : []),
  ];
  return (
    <Modal open={Boolean(masterSku)} title={`ASIN mappings — ${masterSku?.masterSku || ''}`} width={1000} footer={null} onCancel={onClose} destroyOnHidden>
      <Table
        size="small"
        rowKey="saleCostId"
        loading={loading}
        columns={columns}
        dataSource={mappings}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: error || 'No sale cost rows are linked to this Master SKU yet' }}
      />
    </Modal>
  );
}

export function MasterSkuPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission(PERMISSIONS.MANAGE_MASTER_SKU);
  const canExport = hasPermission(PERMISSIONS.MASTER_SKU_EXPORT);
  const canDelete = hasPermission(PERMISSIONS.MASTER_SKU_DELETE);
  const canViewSaleCost = hasPermission(PERMISSIONS.SALE_COST_VIEW);
  const canViewPoDf = hasPermission(PERMISSIONS.PO_DF_VIEW);
  const list = useMasterSkus();
  const facets = useMasterSkuFacets();
  const [form] = Form.useForm();
  const [editing, setEditing] = useState(null); // null = closed, {} = new, record = edit
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [mappingFor, setMappingFor] = useState(null);

  const runExport = async () => {
    setExporting(true);
    try {
      saveBlob(await exportMasterSkus(list.filters), `master-skus-${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (error) {
      message.error(error.message);
    } finally {
      setExporting(false);
    }
  };

  const openEditor = record => setEditing(record || {});

  const submit = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      await list.save(editing.id, values);
      message.success(editing.id ? 'Master SKU updated' : 'Master SKU created');
      setEditing(null);
      facets.reload();
    } catch (error) {
      message.error(error.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async record => {
    try {
      await list.remove(record.id);
      message.success(`Master SKU ${record.masterSku} deleted`);
    } catch (error) {
      message.error(error.message);
    }
  };

  const columns = [
    { title: 'Master SKU', dataIndex: 'masterSku', sorter: true, width: 200 },
    { title: 'Product Name', dataIndex: 'productName', sorter: true, ellipsis: true, width: 280, render: textOrDash },
    { title: 'Brand', dataIndex: 'brand', sorter: true, width: 140, render: textOrDash },
    { title: 'Category', dataIndex: 'category', sorter: true, width: 150, render: textOrDash },
    { title: 'Type', dataIndex: 'type', sorter: true, width: 120, render: textOrDash },
    { title: 'HSN', dataIndex: 'hsnCode', width: 110, render: textOrDash },
    { title: 'ASINs', dataIndex: 'asinCount', align: 'right', width: 80 },
    { title: 'Updated', dataIndex: 'updatedAt', sorter: true, width: 150, render: formatDateTime },
    {
      title: 'Actions', key: 'actions', width: 130,
      render: (_, record) => (
        <Space>
          <Tooltip title="ASIN mappings"><Button type="text" icon={<LinkOutlined />} onClick={() => setMappingFor(record)} /></Tooltip>
          {canManage && <Tooltip title="Edit"><Button type="text" icon={<EditOutlined />} onClick={() => openEditor(record)} /></Tooltip>}
          {canDelete && (
            <Popconfirm title={`Delete ${record.masterSku}?`} description="Only a Master SKU without sale cost rows can be deleted." okText="Delete" okButtonProps={{ danger: true }} onConfirm={() => remove(record)}>
              <Tooltip title="Delete"><Button type="text" danger icon={<DeleteOutlined />} /></Tooltip>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  return (
    <div className={styles.pageContainer}>
      <PageHeader
        title="Master SKUs"
        description="One record per product across marketplaces. Sale cost uploads create and update them automatically."
        error={list.error}
        actions={(
          <>
            <Button icon={<ReloadOutlined />} onClick={list.reload}>Refresh</Button>
            {canExport && <Button icon={<DownloadOutlined />} loading={exporting} onClick={runExport}>Export</Button>}
            {canManage && <Button type="primary" icon={<PlusOutlined />} onClick={() => openEditor(null)}>Add Master SKU</Button>}
          </>
        )}
      />

      <div className={styles.filterRow}>
        <Input.Search allowClear placeholder="Search SKU, product, brand, category" className={styles.search} onSearch={value => list.setFilters({ search: value.trim() })} />
        <Select allowClear showSearch placeholder="Brand" className={styles.select} options={toOptions(facets.brands)} value={list.filters.brand} onChange={brand => list.setFilters({ brand })} />
        <Select allowClear showSearch placeholder="Category" className={styles.select} options={toOptions(facets.categories)} value={list.filters.category} onChange={category => list.setFilters({ category })} />
      </div>

      <Table
        tableLayout="fixed"
        size="middle"
        rowKey="id"
        columns={columns}
        dataSource={list.items}
        loading={list.loading}
        onChange={list.onTableChange}
        scroll={{ x: 1360 }}
        pagination={{ current: list.page, pageSize: list.pageSize, total: list.total, showSizeChanger: true, pageSizeOptions: PAGE_SIZE_OPTIONS, showTotal: total => `${total} Master SKUs` }}
      />

      <Modal
        open={editing !== null}
        title={editing?.id ? `Edit ${editing.masterSku}` : 'Add Master SKU'}
        okText={editing?.id ? 'Save' : 'Create'}
        confirmLoading={saving}
        onOk={submit}
        onCancel={() => setEditing(null)}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" preserve={false} initialValues={editing || {}}>
          <Form.Item name="masterSku" label="Master SKU" rules={[{ required: true, whitespace: true, message: 'Enter the Master SKU' }, { max: 255 }]}>
            <Input disabled={Boolean(editing?.id)} placeholder="e.g. SW.Mahek.Yellow.M" />
          </Form.Item>
          <Form.Item name="productName" label="Product name"><Input maxLength={4000} /></Form.Item>
          <Space size="middle" align="start">
            <Form.Item name="brand" label="Brand"><Input maxLength={255} /></Form.Item>
            <Form.Item name="category" label="Category"><Input maxLength={255} /></Form.Item>
          </Space>
          <Space size="middle" align="start">
            <Form.Item name="type" label="Type"><Input maxLength={100} /></Form.Item>
            <Form.Item name="hsnCode" label="HSN code"><Input maxLength={50} /></Form.Item>
          </Space>
          <Space size="middle" align="start">
            <Form.Item name="color" label="Colour"><Input maxLength={100} /></Form.Item>
            <Form.Item name="weight" label="Weight"><InputNumber min={0} /></Form.Item>
            <Form.Item name="weightUnit" label="Weight unit"><Input maxLength={20} placeholder="g, kg" /></Form.Item>
          </Space>
        </Form>
      </Modal>

      <MappingModal
        masterSku={mappingFor}
        canViewSaleCost={canViewSaleCost}
        canViewPoDf={canViewPoDf}
        onClose={() => setMappingFor(null)}
      />
    </div>
  );
}

export default MasterSkuPage;
