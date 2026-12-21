import React, { useState, useCallback } from 'react';
import {
  Table,
  Button,
  Input,
  Modal,
  Form,
  message,
  Tag,
  Space,
  Pagination,
  Tooltip,
  Card,
  Switch,
  Popconfirm,
  Alert,
} from 'antd';
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  DownloadOutlined,
  UploadOutlined,
  FileExcelOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useMasterSkus } from '../hooks/useMasterSkus';
import styles from './SaleCostMarginPages.module.css';

const { TextArea } = Input;

export function MasterSkuPage() {
  const {
    masterSkus,
    loading,
    importing,
    error,
    pagination,
    filters,
    fetchMasterSkus,
    addMasterSku,
    editMasterSku,
    removeMasterSku,
    bulkImport,
    downloadExport,
    updateFilters,
    updatePagination,
  } = useMasterSkus();

  const [modalVisible, setModalVisible] = useState(false);
  const [modalMode, setModalMode] = useState('create');
  const [editingRecord, setEditingRecord] = useState(null);
  const [form] = Form.useForm();
  const [importModalVisible, setImportModalVisible] = useState(false);
  const [importFile, setImportFile] = useState(null);
  const [searchInput, setSearchInput] = useState(filters.search);

  const columns = [
    {
      title: 'Master SKU',
      dataIndex: 'MasterSku',
      key: 'MasterSku',
      width: 180,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Product Name',
      dataIndex: 'ProductName',
      key: 'ProductName',
      width: 220,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Category',
      dataIndex: 'Category',
      key: 'Category',
      width: 150,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Brand',
      dataIndex: 'Brand',
      key: 'Brand',
      width: 150,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Default Marketplace',
      dataIndex: 'DefaultMarketplace',
      key: 'DefaultMarketplace',
      width: 150,
      sorter: true,
      ellipsis: true,
      render: (value) => value || '-',
    },
    {
      title: 'Status',
      dataIndex: 'IsActive',
      key: 'IsActive',
      width: 100,
      render: (value) => (
        <Tag color={value !== false ? 'success' : 'default'}>
          {value !== false ? 'Active' : 'Inactive'}
        </Tag>
      ),
    },
    {
      title: 'Created At',
      dataIndex: 'CreatedAt',
      key: 'CreatedAt',
      width: 170,
      sorter: true,
      render: (value) => (value ? new Date(value).toLocaleString() : '-'),
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 110,
      fixed: 'right',
      render: (_, record) => (
        <Space>
          <Tooltip title="Edit">
            <Button type="link" size="small" icon={<EditOutlined />} onClick={() => handleEdit(record)} />
          </Tooltip>
          <Popconfirm
            title="Delete this Master SKU?"
            onConfirm={() => handleDelete(record)}
            okText="Delete"
            okButtonProps={{ danger: true }}
          >
            <Tooltip title="Delete">
              <Button type="link" size="small" danger icon={<DeleteOutlined />} />
            </Tooltip>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const handleSearch = useCallback(
    (value) => {
      updateFilters({ search: value });
    },
    [updateFilters]
  );

  const handleTableChange = useCallback(
    (_, __, sorter) => {
      if (sorter && sorter.field) {
        updateFilters({
          sortBy: sorter.field,
          sortOrder: sorter.order === 'descend' ? 'desc' : 'asc',
        });
      }
    },
    [updateFilters]
  );

  const handleCreate = () => {
    setModalMode('create');
    setEditingRecord(null);
    form.resetFields();
    form.setFieldsValue({ isActive: true });
    setModalVisible(true);
  };

  const handleEdit = (record) => {
    setModalMode('edit');
    setEditingRecord(record);
    form.setFieldsValue({
      masterSku: record.MasterSku,
      productName: record.ProductName || '',
      category: record.Category || '',
      brand: record.Brand || '',
      defaultMarketplace: record.DefaultMarketplace || '',
      description: record.Description || '',
      isActive: record.IsActive !== false,
    });
    setModalVisible(true);
  };

  const handleDelete = async (record) => {
    try {
      await removeMasterSku(record.Id);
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
        await editMasterSku(editingRecord.Id, values);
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
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) setImportFile(file);
  };

  const handleConfirmImport = async () => {
    if (!importFile) {
      message.warning('Please select a file first');
      return;
    }
    try {
      const result = await bulkImport(importFile);
      message.success(`Imported Master SKUs: ${result?.created || 0} created, ${result?.updated || 0} updated`);
      setImportModalVisible(false);
      setImportFile(null);
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleExport = async () => {
    try {
      await downloadExport();
    } catch (err) {
      message.error(err.message);
    }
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

      {error && (
        <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} closable />
      )}

      <div className={styles.searchBar}>
        <Input.Search
          placeholder="Search Master SKU, Product Name, Category, Brand..."
          value={searchInput}
          onChange={(e) => {
            setSearchInput(e.target.value);
            if (!e.target.value) handleSearch('');
          }}
          onSearch={handleSearch}
          allowClear
          enterButton
          style={{ width: 340 }}
        />
      </div>

      <Card className={styles.tableCard} variant="borderless">
        <Table
          className={styles.table}
          columns={columns}
          dataSource={masterSkus}
          rowKey="Id"
          loading={loading}
          pagination={false}
          onChange={handleTableChange}
          scroll={{ x: 1200 }}
        />
        <div className={styles.paginationBar}>
          <Pagination
            showTotal={(total) => `Total ${total} items`}
            pageSize={pagination.pageSize}
            current={pagination.page}
            total={pagination.total}
            pageSizeOptions={['25', '50', '100', '200']}
            showSizeChanger
            onChange={(page, pageSize) => updatePagination({ page, pageSize })}
          />
        </div>
      </Card>

      <Modal
        title={modalMode === 'create' ? 'Create Master SKU' : 'Edit Master SKU'}
        open={modalVisible}
        onCancel={() => {
          setModalVisible(false);
          form.resetFields();
        }}
        onOk={() => form.validateFields().then(handleSubmit).catch(() => {})}
        width={600}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="masterSku" label="Master SKU Code" rules={[{ required: true, message: 'Please enter Master SKU Code' }]}>
            <Input placeholder="Enter Master SKU Code" disabled={modalMode === 'edit'} />
          </Form.Item>
          <Form.Item name="productName" label="Product Name" rules={[{ required: true, message: 'Please enter Product Name' }]}>
            <Input placeholder="Enter Product Name" />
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
            <Switch checkedChildren="Active" unCheckedChildren="Inactive" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="Import Master SKUs"
        open={importModalVisible}
        onCancel={() => {
          setImportModalVisible(false);
          setImportFile(null);
        }}
        width={650}
        footer={[
          <Button key="back" onClick={() => { setImportModalVisible(false); setImportFile(null); }}>Cancel</Button>,
          <Button key="confirm" type="primary" loading={importing} disabled={!importFile} onClick={handleConfirmImport}>
            Confirm Import
          </Button>,
        ]}
        destroyOnHidden
      >
        <div className={styles.importModal}>
          <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFileChange} style={{ display: 'none' }} id="master-sku-import" />
          <label htmlFor="master-sku-import" className={styles.dropzoneLabel}>
            <UploadOutlined style={{ fontSize: 32, color: '#1890ff', marginBottom: 12 }} />
            <p>Click to select Excel/CSV file</p>
            <p className={styles.dropzoneHint}>Supports .xlsx, .xls, .csv formats (requires Master SKU column)</p>
          </label>
          {importFile && (
            <div className={styles.selectedFile}>
              <FileExcelOutlined /> {importFile.name} ({(importFile.size / 1024).toFixed(1)} KB)
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}

export default MasterSkuPage;
