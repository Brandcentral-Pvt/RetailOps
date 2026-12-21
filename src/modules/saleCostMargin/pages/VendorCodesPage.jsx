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
  Select,
  Tooltip,
  Pagination,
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
import { useVendorCodes } from '../hooks/useVendorCodes';
import { CODE_TYPES } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const { Option } = Select;

export function VendorCodesPage() {
  const {
    vendorCodes,
    loading,
    importing,
    error,
    pagination,
    filters,
    codeTypes,
    fetchVendorCodes,
    addVendorCode,
    editVendorCode,
    removeVendorCode,
    bulkImport,
    downloadExport,
    updateFilters,
    updatePagination,
  } = useVendorCodes();

  const [modalVisible, setModalVisible] = useState(false);
  const [modalMode, setModalMode] = useState('create');
  const [editingRecord, setEditingRecord] = useState(null);
  const [form] = Form.useForm();
  const [importModalVisible, setImportModalVisible] = useState(false);
  const [importFile, setImportFile] = useState(null);
  const [searchInput, setSearchInput] = useState(filters.search);

  const columns = [
    {
      title: 'Vendor Code',
      dataIndex: 'VendorCode',
      key: 'VendorCode',
      width: 150,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Code Type',
      dataIndex: 'CodeType',
      key: 'CodeType',
      width: 110,
      sorter: true,
      render: (value) => (
        <Tag color={value === CODE_TYPES.PO ? 'blue' : value === CODE_TYPES.DF ? 'purple' : 'default'}>
          {value}
        </Tag>
      ),
    },
    {
      title: 'Vendor Name',
      dataIndex: 'VendorName',
      key: 'VendorName',
      width: 200,
      sorter: true,
      ellipsis: true,
      render: (value) => value || '-',
    },
    {
      title: 'Description',
      dataIndex: 'Description',
      key: 'Description',
      width: 240,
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
            title="Delete this Vendor Code?"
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

  const handleCodeTypeChange = useCallback(
    (value) => {
      updateFilters({ codeType: value || '' });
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
      vendorCode: record.VendorCode,
      codeType: record.CodeType,
      vendorName: record.VendorName || '',
      description: record.Description || '',
      isActive: record.IsActive !== false,
    });
    setModalVisible(true);
  };

  const handleDelete = async (record) => {
    try {
      await removeVendorCode(record.Id);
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
        await editVendorCode(editingRecord.Id, {
          vendorName: values.vendorName,
          description: values.description,
          isActive: values.isActive,
        });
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
      message.success(
        `Imported Vendor Codes: ${result?.created || 0} created, ${result?.updated || 0} updated, ${result?.skipped || 0} skipped`
      );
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

      {error && (
        <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} closable />
      )}

      <div className={styles.searchBar}>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
          <Input.Search
            placeholder="Search Vendor Code, Vendor Name..."
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              if (!e.target.value) handleSearch('');
            }}
            onSearch={handleSearch}
            allowClear
            enterButton
            style={{ width: 300 }}
          />
          <Select
            placeholder="Filter by Code Type"
            value={filters.codeType || undefined}
            onChange={handleCodeTypeChange}
            style={{ width: 190 }}
            allowClear
          >
            {codeTypes.map((type) => (
              <Option key={type} value={type}>
                {type === CODE_TYPES.PO ? 'PO (Purchase Order)' : 'DF (Direct Fulfillment)'}
              </Option>
            ))}
          </Select>
        </div>
      </div>

      <Card className={styles.tableCard} variant="borderless">
        <Table
          className={styles.table}
          columns={columns}
          dataSource={vendorCodes}
          rowKey="Id"
          loading={loading}
          pagination={false}
          onChange={handleTableChange}
          scroll={{ x: 1050 }}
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
        title={modalMode === 'create' ? 'Create Vendor Code' : 'Edit Vendor Code'}
        open={modalVisible}
        onCancel={() => {
          setModalVisible(false);
          form.resetFields();
        }}
        onOk={() => form.validateFields().then(handleSubmit).catch(() => {})}
        width={550}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="vendorCode" label="Vendor Code" rules={[{ required: true, message: 'Please enter Vendor Code' }]}>
            <Input placeholder="Enter Vendor Code" disabled={modalMode === 'edit'} />
          </Form.Item>
          <Form.Item name="codeType" label="Code Type" rules={[{ required: true, message: 'Please select Code Type' }]}>
            <Select placeholder="Select Code Type" disabled={modalMode === 'edit'}>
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
            <Switch checkedChildren="Active" unCheckedChildren="Inactive" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="Import Vendor Codes"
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
          <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFileChange} style={{ display: 'none' }} id="vendor-code-import" />
          <label htmlFor="vendor-code-import" className={styles.dropzoneLabel}>
            <UploadOutlined style={{ fontSize: 32, color: '#1890ff', marginBottom: 12 }} />
            <p>Click to select Excel/CSV file</p>
            <p className={styles.dropzoneHint}>Supports .xlsx, .xls, .csv formats (columns: VendorCode, VendorName, CodeType)</p>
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

export default VendorCodesPage;
