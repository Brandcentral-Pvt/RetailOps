import React, { useState, useCallback } from 'react';
import {
  Table, Button, Input, Modal, Form, message, Tag, Space, Select, Tooltip,
  Pagination, Divider, Card, Switch,
} from 'antd';
import {
  PlusOutlined, EditOutlined, DeleteOutlined, SearchOutlined, DownloadOutlined,
  UploadOutlined, FileExcelOutlined, ReloadOutlined, FilterOutlined,
} from '@ant-design/icons';
import { useVendorCodes } from '../hooks/useVendorCodes';
import { CODE_TYPES } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const { Column } = Table;
const { Option } = Select;

export function VendorCodesPage() {
  const {
    vendorCodes,
    loading,
    error,
    pagination,
    filters,
    codeTypes,
    fetchVendorCodes,
    fetchVendorCode,
    addVendorCode,
    editVendorCode,
    removeVendorCode,
    bulkImport,
    updateFilters,
    updatePagination,
    setError,
  } = useVendorCodes();

  const [modalVisible, setModalVisible] = useState(false);
  const [modalMode, setModalMode] = useState('create');
  const [editingRecord, setEditingRecord] = useState(null);
  const [form] = Form.useForm();
  const [importModalVisible, setImportModalVisible] = useState(false);
  const [importFile, setImportFile] = useState(null);

  const columns = [
    {
      title: 'Vendor Code',
      dataIndex: 'vendorCode',
      key: 'vendorCode',
      width: 150,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Code Type',
      dataIndex: 'codeType',
      key: 'codeType',
      width: 100,
      sorter: true,
      render: (value) => (
        <Tag color={value === CODE_TYPES.PO ? 'blue' : value === CODE_TYPES.DF ? 'purple' : 'default'}>
          {value}
        </Tag>
      ),
    },
    {
      title: 'Vendor Name',
      dataIndex: 'vendorName',
      key: 'vendorName',
      width: 200,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Description',
      dataIndex: 'description',
      key: 'description',
      width: 250,
      sorter: false,
      ellipsis: true,
    },
    {
      title: 'Status',
      dataIndex: 'isActive',
      key: 'isActive',
      width: 100,
      render: (value) => (
        <Tag color={value ? 'success' : 'default'}>
          {value ? 'Active' : 'Inactive'}
        </Tag>
      ),
    },
    {
      title: 'Created At',
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 160,
      sorter: true,
      render: (value) => value ? new Date(value).toLocaleString() : '-',
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 120,
      fixed: 'right',
      render: (_, record) => (
        <Space>
          <Tooltip title="Edit">
            <a onClick={() => handleEdit(record)}><EditOutlined /></a>
          </Tooltip>
          <Tooltip title="Delete">
            <a onClick={() => handleDelete(record)}><DeleteOutlined /></a>
          </Tooltip>
        </Space>
      ),
    },
  ];

  const handleSearch = useCallback((value) => {
    updateFilters({ search: value, page: 1 });
    updatePagination({ page: 1 });
  }, [updateFilters, updatePagination]);

  const handleCodeTypeChange = useCallback((value) => {
    updateFilters({ codeType: value, page: 1 });
    updatePagination({ page: 1 });
  }, [updateFilters, updatePagination]);

  const handleTableChange = useCallback((pagination, filters, sorter) => {
    if (pagination) updatePagination({ page: pagination.current, pageSize: pagination.pageSize });
    if (sorter && sorter.field) updateFilters({ sortBy: sorter.field, sortOrder: sorter.order?.replace('end', '') || 'asc' });
  }, [updatePagination, updateFilters]);

  const handleCreate = () => {
    setModalMode('create');
    setEditingRecord(null);
    form.resetFields();
    setModalVisible(true);
  };

  const handleEdit = (record) => {
    setModalMode('edit');
    setEditingRecord(record);
    form.setFieldsValue({
      vendorCode: record.vendorCode,
      codeType: record.codeType,
      vendorName: record.vendorName || '',
      description: record.description || '',
      isActive: record.isActive !== false,
    });
    setModalVisible(true);
  };

  const handleDelete = async (record) => {
    try {
      await removeVendorCode(record.id);
      message.success('Vendor Code deleted successfully');
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleSubmit = async (values) => {
    try {
      if (modalMode === 'create') {
        await addVendorCode(values);
        message.success('Vendor Code created successfully');
      } else {
        await editVendorCode(editingRecord.id, values);
        message.success('Vendor Code updated successfully');
      }
      form.resetFields();
      setModalVisible(false);
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleImport = () => {
    setImportModalVisible(true);
    setImportFile(null);
  };

  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      setImportFile(file);
    }
  };

  const handleConfirmImport = async () => {
    if (!importFile) {
      message.warning('Please select a file first');
      return;
    }
    try {
      await bulkImport({ file: importFile });
      message.success('Vendor Codes imported successfully');
      setImportModalVisible(false);
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleExport = async () => {
    message.info('Export functionality to be implemented');
  };

  const handleRefresh = () => {
    fetchVendorCodes();
    message.success('Data refreshed');
  };

  return (
    <div className={styles.pageContainer}>
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <h2 className={styles.title}>Vendor Codes Management</h2>
          <p className={styles.description}>Manage vendor codes for PO and DF cost identification</p>
        </div>
        <div className={styles.headerRight}>
          <Button icon={<DownloadOutlined />} onClick={handleExport}>Export</Button>
          <Button icon={<UploadOutlined />} onClick={handleImport}>Import</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>Add Vendor Code</Button>
          <Button icon={<ReloadOutlined />} onClick={handleRefresh}>Refresh</Button>
        </div>
      </div>

      <div className={styles.searchBar}>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
          <Input.Search
            placeholder="Search Vendor Code, Vendor Name..."
            value={filters.search}
            onChange={(e) => handleSearch(e.target.value)}
            onSearch={(value) => handleSearch(value)}
            enterButton
            style={{ width: 300 }}
          />
          <Select
            placeholder="Filter by Code Type"
            value={filters.codeType}
            onChange={handleCodeTypeChange}
            style={{ width: 160 }}
            allowClear
          >
            {codeTypes.map(type => (
              <Option key={type} value={type}>{type === CODE_TYPES.PO ? 'PO (Purchase Order)' : 'DF (Direct Fulfillment)'}</Option>
            ))}
          </Select>
        </div>
      </div>

      <Card className={styles.tableCard} bordered={false}>
        <Table
          className={styles.table}
          columns={columns}
          dataSource={vendorCodes}
          rowKey="id"
          loading={loading}
          pagination={false}
          onChange={handleTableChange}
          scroll={{ x: 1100 }}
        />
        <Pagination
          showTotal={total => `Total ${total} items`}
          defaultPageSize={pagination.pageSize}
          current={pagination.page}
          total={pagination.total}
          pageSizeOptions={['25', '50', '100', '200']}
          showSizeChanger
          onChange={(page) => updatePagination({ page })}
          onShowSizeChange={(current, pageSize) => updatePagination({ page: current, pageSize })}
        />
      </Card>

      {/* Create/Edit Modal */}
      <Modal
        title={modalMode === 'create' ? 'Create Vendor Code' : 'Edit Vendor Code'}
        open={modalVisible}
        onCancel={() => { setModalVisible(false); form.resetFields(); }}
        onOk={() => form.validateFields().then(handleSubmit).catch(() => {})}
        width={550}
        destroyOnClose
      >
        <Form form={form} layout="vertical">
          <Form.Item name="vendorCode" label="Vendor Code" rules={[{ required: true, message: 'Please enter Vendor Code' }]}>
            <Input placeholder="Enter Vendor Code" disabled={modalMode === 'edit'} />
          </Form.Item>
          <Form.Item name="codeType" label="Code Type" rules={[{ required: true, message: 'Please select Code Type' }]}>
            <Select placeholder="Select Code Type">
              <Option value={CODE_TYPES.PO}>PO (Purchase Order)</Option>
              <Option value={CODE_TYPES.DF}>DF (Direct Fulfillment)</Option>
            </Select>
          </Form.Item>
          <Form.Item name="vendorName" label="Vendor Name" rules={[{ required: true, message: 'Please enter Vendor Name' }]}>
            <Input placeholder="Enter Vendor Name" />
          </Form.Item>
          <Form.Item name="description" label="Description">
            <Input.TextArea placeholder="Enter Description" rows={3} />
          </Form.Item>
          <Form.Item name="isActive" label="Status" valuePropName="checked">
            <Switch checkedChildren="Active" unCheckedChildren="Inactive" defaultChecked />
          </Form.Item>
        </Form>
      </Modal>

      {/* Import Modal */}
      <Modal
        title="Import Vendor Codes"
        open={importModalVisible}
        onCancel={() => { setImportModalVisible(false); setImportFile(null); }}
        width={700}
        footer={[
          <Button key="back" onClick={() => { setImportModalVisible(false); setImportFile(null); }}>Cancel</Button>,
          <Button key="confirm" type="primary" onClick={handleConfirmImport}>Confirm Import</Button>,
        ]}
        destroyOnClose
      >
        <div className={styles.importModal}>
          <div className={styles.importDropzone}>
            <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFileChange} style={{ display: 'none' }} id="vendor-code-import" />
            <label htmlFor="vendor-code-import" className={styles.dropzoneLabel}>
              <UploadOutlined style={{ fontSize: 32, color: '#1890ff', marginBottom: 16 }} />
              <p>Click or drag Excel/CSV file here</p>
              <p className={styles.dropzoneHint}>Supports .xlsx, .xls, .csv formats</p>
            </label>
            {importFile && (
              <div className={styles.selectedFile}>
                <FileExcelOutlined /> {importFile.name} ({(importFile.size / 1024).toFixed(1)} KB)
              </div>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default VendorCodesPage;