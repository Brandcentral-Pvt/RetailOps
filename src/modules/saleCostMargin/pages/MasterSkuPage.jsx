import React, { useState, useCallback } from 'react';
import {
  Table, Button, Input, Modal, Form, message, Tag, Space, Dropdown, Menu,
  Pagination, Icon, Tooltip, Divider, Row, Col, Card, Switch,
} from 'antd';
import {
  PlusOutlined, EditOutlined, DeleteOutlined, SearchOutlined, DownloadOutlined,
  UploadOutlined, FileExcelOutlined, ReloadOutlined, EllipsisOutlined,
} from '@ant-design/icons';
import { useMasterSkus } from '../hooks/useMasterSkus';
import { TABS } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const { Column } = Table;
const { TextArea } = Input;

export function MasterSkuPage() {
  const {
    masterSkus,
    loading,
    error,
    pagination,
    filters,
    fetchMasterSkus,
    fetchMasterSku,
    addMasterSku,
    editMasterSku,
    removeMasterSku,
    bulkImport,
    updateFilters,
    updatePagination,
    setError,
  } = useMasterSkus();

  const [modalVisible, setModalVisible] = useState(false);
  const [modalMode, setModalMode] = useState('create');
  const [editingRecord, setEditingRecord] = useState(null);
  const [form] = Form.useForm();
  const [importModalVisible, setImportModalVisible] = useState(false);
  const [importFile, setImportFile] = useState(null);
  const [importPreview, setImportPreview] = useState(null);

  const columns = [
    {
      title: 'Master SKU',
      dataIndex: 'masterSkuCode',
      key: 'masterSkuCode',
      width: 180,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Display Name',
      dataIndex: 'displayName',
      key: 'displayName',
      width: 200,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Category',
      dataIndex: 'category',
      key: 'category',
      width: 150,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Brand',
      dataIndex: 'brand',
      key: 'brand',
      width: 150,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Default Marketplace',
      dataIndex: 'defaultMarketplace',
      key: 'defaultMarketplace',
      width: 150,
      sorter: true,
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
      masterSkuCode: record.masterSkuCode,
      displayName: record.displayName || '',
      category: record.category || '',
      brand: record.brand || '',
      defaultMarketplace: record.defaultMarketplace || '',
      description: record.description || '',
      isActive: record.isActive !== false,
    });
    setModalVisible(true);
  };

  const handleDelete = async (record) => {
    try {
      await removeMasterSku(record.id);
      message.success('Master SKU deleted successfully');
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleSubmit = async (values) => {
    try {
      if (modalMode === 'create') {
        await addMasterSku(values);
        message.success('Master SKU created successfully');
      } else {
        await editMasterSku(editingRecord.id, values);
        message.success('Master SKU updated successfully');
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
    setImportPreview(null);
  };

  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      setImportFile(file);
    }
  };

  const handlePreviewImport = async () => {
    if (!importFile) {
      message.warning('Please select a file first');
      return;
    }
    try {
      // This would call the bulk import preview endpoint
      // For now we'll just simulate
      message.info('Preview functionality to be implemented');
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleConfirmImport = async () => {
    if (!importFile) {
      message.warning('Please select a file first');
      return;
    }
    try {
      await bulkImport({ file: importFile });
      message.success('Master SKUs imported successfully');
      setImportModalVisible(false);
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleExport = async () => {
    message.info('Export functionality to be implemented');
  };

  const handleRefresh = () => {
    fetchMasterSkus();
    message.success('Data refreshed');
  };

  return (
    <div className={styles.pageContainer}>
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <h2 className={styles.title}>Master SKU Management</h2>
          <p className={styles.description}>Manage master SKU codes for cross-marketplace product mapping</p>
        </div>
        <div className={styles.headerRight}>
          <Button icon={<DownloadOutlined />} onClick={handleExport}>Export</Button>
          <Button icon={<UploadOutlined />} onClick={handleImport}>Import</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>Add Master SKU</Button>
          <Button icon={<ReloadOutlined />} onClick={handleRefresh}>Refresh</Button>
        </div>
      </div>

      <div className={styles.searchBar}>
        <Input.Search
          placeholder="Search Master SKU, Display Name, Category, Brand..."
          value={filters.search}
          onChange={(e) => handleSearch(e.target.value)}
          onSearch={(value) => handleSearch(value)}
          enterButton
          style={{ width: 300 }}
        />
      </div>

      <Card className={styles.tableCard} bordered={false}>
        <Table
          className={styles.table}
          columns={columns}
          dataSource={masterSkus}
          rowKey="id"
          loading={loading}
          pagination={false}
          onChange={handleTableChange}
          scroll={{ x: 1300 }}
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
        title={modalMode === 'create' ? 'Create Master SKU' : 'Edit Master SKU'}
        open={modalVisible}
        onCancel={() => { setModalVisible(false); form.resetFields(); }}
        onOk={() => form.validateFields().then(handleSubmit).catch(() => {})}
        width={600}
        destroyOnClose
      >
        <Form form={form} layout="vertical">
          <Form.Item name="masterSkuCode" label="Master SKU Code" rules={[{ required: true, message: 'Please enter Master SKU Code' }]}>
            <Input placeholder="Enter Master SKU Code" disabled={modalMode === 'edit'} />
          </Form.Item>
          <Form.Item name="displayName" label="Display Name" rules={[{ required: true, message: 'Please enter Display Name' }]}>
            <Input placeholder="Enter Display Name" />
          </Form.Item>
          <Form.Item name="category" label="Category">
            <Input placeholder="Enter Category" />
          </Form.Item>
          <Form.Item name="brand" label="Brand">
            <Input placeholder="Enter Brand" />
          </Form.Item>
          <Form.Item name="defaultMarketplace" label="Default Marketplace">
            <Input placeholder="Enter Default Marketplace" />
          </Form.Item>
          <Form.Item name="description" label="Description">
            <TextArea placeholder="Enter Description" rows={3} />
          </Form.Item>
          <Form.Item name="isActive" label="Status" valuePropName="checked">
            <Switch checkedChildren="Active" unCheckedChildren="Inactive" defaultChecked />
          </Form.Item>
        </Form>
      </Modal>

      {/* Import Modal */}
      <Modal
        title="Import Master SKUs"
        open={importModalVisible}
        onCancel={() => { setImportModalVisible(false); setImportFile(null); setImportPreview(null); }}
        width={700}
        footer={[
          <Button key="back" onClick={() => { setImportModalVisible(false); setImportFile(null); setImportPreview(null); }}>Cancel</Button>,
          <Button key="confirm" type="primary" loading={importing} onClick={handleConfirmImport}>Confirm Import</Button>,
        ]}
        destroyOnClose
      >
        <div className={styles.importModal}>
          <div className={styles.importDropzone}>
            <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFileChange} style={{ display: 'none' }} id="master-sku-import" />
            <label htmlFor="master-sku-import" className={styles.dropzoneLabel}>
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
          {importPreview && (
            <div className={styles.previewSection}>
              <Divider>Preview</Divider>
              <p>Preview functionality to be implemented</p>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}

export default MasterSkuPage;