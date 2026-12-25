import React, { useState } from 'react';
import { Alert, Button, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Tooltip, message } from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useAuth } from '../../../contexts/AuthContext';
import { useTaxSlabs } from '../hooks/useTaxSlabs';
import { PageHeader } from '../components/PageHeader';
import { formatDateTime, formatMoney, textOrDash } from '../components/formatters';
import { PAGE_SIZE_OPTIONS, PERMISSIONS } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const STATUS_OPTIONS = [
  { label: 'Active', value: 'true' },
  { label: 'Inactive', value: 'false' },
];

const formatTaxPct = value => {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '-';
  return `${Number(value).toFixed(2).replace(/\.00$/, '')}%`;
};

export function TaxConfigPage() {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission(PERMISSIONS.TAX_CONFIG_MANAGE);
  const canDelete = hasPermission(PERMISSIONS.TAX_CONFIG_DELETE);
  const list = useTaxSlabs();
  const [form] = Form.useForm();
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);

  const openCreate = () => {
    form.resetFields();
    setEditing({});
  };

  const openEdit = record => {
    form.resetFields();
    setEditing(record);
  };

  const submit = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      const body = {
        name: values.name?.trim() || '',
        fromPrice: values.fromPrice,
        toPrice: values.toPrice,
        taxPct: values.taxPct,
        isActive: values.isActive ?? true,
        notes: values.notes?.trim() || '',
      };
      await list.save(editing?.id, body);
      message.success(editing?.id ? 'Tax slab updated' : 'Tax slab created');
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
      message.success('Tax slab deleted');
    } catch (error) {
      message.error(error.message);
    }
  };

  const columns = [
    { title: 'Slab Name', dataIndex: 'name', sorter: true, width: 180, render: textOrDash },
    { title: 'From Price (₹)', dataIndex: 'fromPrice', sorter: true, align: 'right', width: 140, render: value => formatMoney(value) },
    { title: 'To Price (₹)', dataIndex: 'toPrice', sorter: true, align: 'right', width: 140, render: value => formatMoney(value) },
    { title: 'GST %', dataIndex: 'taxPct', sorter: true, align: 'right', width: 110, render: value => <Tag color="blue">{formatTaxPct(value)}</Tag> },
    {
      title: 'Status', dataIndex: 'isActive', sorter: true, width: 110,
      render: value => <Tag color={value ? 'success' : 'default'}>{value ? 'Active' : 'Inactive'}</Tag>,
    },
    { title: 'Notes', dataIndex: 'notes', ellipsis: true, render: textOrDash },
    { title: 'Updated', dataIndex: 'updatedAt', sorter: true, width: 160, render: formatDateTime },
    (canEdit || canDelete) && {
      title: 'Actions', key: 'actions', width: 110,
      render: (_, record) => (
        <Space>
          {canEdit && (
            <Tooltip title="Edit">
              <Button type="text" icon={<EditOutlined />} onClick={() => openEdit(record)} />
            </Tooltip>
          )}
          {canDelete && (
            <Popconfirm
              title={`Delete tax slab ₹${record.fromPrice}–₹${record.toPrice}?`}
              description="Calculated columns in Complete Mapped View will recalculate immediately."
              okText="Delete"
              okButtonProps={{ danger: true }}
              onConfirm={() => remove(record)}
            >
              <Tooltip title="Delete">
                <Button type="text" danger icon={<DeleteOutlined />} />
              </Tooltip>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ].filter(Boolean);

  return (
    <div className={styles.pageContainer}>
      <PageHeader
        title="Tax Configuration (GST Slabs)"
        description="Configure global GST slabs by post-margin price range. Active slabs must not overlap."
        error={list.error}
        actions={(
          <>
            <Button icon={<ReloadOutlined />} onClick={list.reload}>Refresh</Button>
            {canEdit && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>Add Tax Slab</Button>}
          </>
        )}
      />

      <Alert
        type="info"
        showIcon
        title="How GST slabs apply in Complete Mapped View"
        description="Each row first computes the post-margin with-tax amount from Channel Price using the seller's latest submitted margin slab. The matching active GST slab is then looked up against that with-tax amount and extracted as GST = withTax × (GST% / (100 + GST%)), ex-GST = withTax − GST. If no active slab matches, GST is treated as not applicable (0%)."
      />

      <div className={styles.filterRow}>
        <Input.Search
          allowClear
          placeholder="Search slab name or notes"
          className={styles.search}
          onSearch={value => list.setFilters({ search: value.trim() })}
        />
        <Select
          allowClear
          placeholder="Status"
          className={styles.select}
          options={STATUS_OPTIONS}
          value={list.filters.isActive}
          onChange={isActive => list.setFilters({ isActive })}
        />
      </div>

      <Table
        tableLayout="fixed"
        size="middle"
        rowKey="id"
        columns={columns}
        dataSource={list.items}
        loading={list.loading}
        onChange={list.onTableChange}
        scroll={{ x: 960 }}
        pagination={{
          current: list.page,
          pageSize: list.pageSize,
          total: list.total,
          showSizeChanger: true,
          pageSizeOptions: PAGE_SIZE_OPTIONS,
          showTotal: total => `${total} tax slabs`,
        }}
      />

      <Modal
        open={editing !== null}
        title={editing?.id ? 'Edit GST tax slab' : 'Add GST tax slab'}
        okText={editing?.id ? 'Save' : 'Create'}
        confirmLoading={saving}
        onOk={submit}
        onCancel={() => setEditing(null)}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          preserve={false}
          initialValues={editing?.id ? editing : { isActive: true }}
        >
          <Form.Item name="name" label="Slab Name" rules={[{ max: 120 }]}>
            <Input placeholder="e.g. GST 5% (Apparel <= 1000)" />
          </Form.Item>
          <Space size="middle" className={styles.fullWidth} align="start">
            <Form.Item
              name="fromPrice"
              label="From Price (₹)"
              dependencies={['toPrice']}
              rules={[
                { required: true, message: 'Enter starting price' },
                { type: 'number', min: 0, message: 'Must be >= 0' },
              ]}
            >
              <InputNumber min={0} precision={2} style={{ width: 200 }} placeholder="0.00" />
            </Form.Item>
            <Form.Item
              name="toPrice"
              label="To Price (₹)"
              dependencies={['fromPrice']}
              rules={[
                { required: true, message: 'Enter ending price' },
                { type: 'number', min: 0, message: 'Must be >= 0' },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    const from = getFieldValue('fromPrice');
                    if (value === null || value === undefined || from === null || from === undefined || value >= from) {
                      return Promise.resolve();
                    }
                    return Promise.reject(new Error('To price must be >= From price'));
                  },
                }),
              ]}
            >
              <InputNumber min={0} precision={2} style={{ width: 200 }} placeholder="1000.00" />
            </Form.Item>
          </Space>
          <Form.Item
            name="taxPct"
            label="GST Rate (%)"
            extra="Extracted from the GST-inclusive post-margin amount (0–100%)."
            rules={[
              { required: true, message: 'Enter GST %' },
              { type: 'number', min: 0, max: 100, message: 'Must be between 0 and 100' },
            ]}
          >
            <InputNumber min={0} max={100} step={0.01} style={{ width: 200 }} suffix="%" placeholder="5" />
          </Form.Item>
          <Form.Item name="isActive" label="Active" valuePropName="checked" extra="Only active slabs are applied in Complete Mapped View.">
            <Switch />
          </Form.Item>
          <Form.Item name="notes" label="Notes" rules={[{ max: 4000 }]}>
            <Input.TextArea rows={2} placeholder="Optional notes about this GST slab" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

export default TaxConfigPage;
