import React, { useState, useCallback, useEffect } from 'react';
import {
  Table, Button, Input, Modal, Form, message, Tag, Space, Select, Tooltip,
  Pagination, Divider, Card, Switch, Tabs, Steps, Progress, Alert,
} from 'antd';
import {
  PlusOutlined, EditOutlined, DeleteOutlined, SearchOutlined, DownloadOutlined,
  UploadOutlined, FileExcelOutlined, ReloadOutlined, FilterOutlined,
  CheckCircleOutlined, CloseCircleOutlined, ExclamationCircleOutlined,
  EyeOutlined, StepBackwardOutlined, StepForwardOutlined,
} from '@ant-design/icons';
import { useSaleCostData } from '../hooks/useSaleCostData';
import { SALE_COST_SHEET_COLUMNS, PAGE_SIZES } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const { Column } = Table;
const { TabPane } = Tabs;
const { Step } = Steps;
const { TextArea } = Input;

export function SaleCostPage() {
  const {
    saleCostData,
    loading,
    error,
    pagination,
    filters,
    uploadPreview,
    importing,
    importProgress,
    batches,
    fetchSaleCostData,
    fetchSaleCostItem,
    removeSaleCostData,
    previewUpload,
    confirmImport,
    fetchBatches,
    fetchMarginAnalysis,
    fetchMasterSkuProfitability,
    downloadExport,
    clearPreview,
    updateFilters,
    updatePagination,
    setError,
  } = useSaleCostData();

  const [wizardVisible, setWizardVisible] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [importFile, setImportFile] = useState(null);
  const [previewData, setPreviewData] = useState(null);
  const [selectedBatchId, setSelectedBatchId] = useState('');
  const [importErrors, setImportErrors] = useState([]);

  const columns = [
    {
      title: 'Master SKU',
      dataIndex: 'masterSkuCode',
      key: 'masterSkuCode',
      width: 150,
      sorter: true,
      ellipsis: true,
      render: (value, record) => (
        <Tooltip title={value || ''}>
          <strong>{value || '-'}</strong>
        </Tooltip>
      ),
    },
    {
      title: 'ASIN',
      dataIndex: 'asinCode',
      key: 'asinCode',
      width: 130,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'MRP Price',
      dataIndex: 'mrpPrice',
      key: 'mrpPrice',
      width: 100,
      sorter: true,
      align: 'right',
      render: (value) => value ? `₹${Number(value).toFixed(2)}` : '-',
    },
    {
      title: 'Channel Price',
      dataIndex: 'channelPrice',
      key: 'channelPrice',
      width: 110,
      sorter: true,
      align: 'right',
      render: (value) => value ? `₹${Number(value).toFixed(2)}` : '-',
    },
    {
      title: 'Purchase Margin %',
      dataIndex: 'purchaseMarginPercent',
      key: 'purchaseMarginPercent',
      width: 120,
      sorter: true,
      align: 'right',
      render: (value) => value !== null ? `${Number(value).toFixed(2)}%` : '-',
    },
    {
      title: 'Purchase Cost',
      dataIndex: 'purchaseCost',
      key: 'purchaseCost',
      width: 110,
      sorter: true,
      align: 'right',
      render: (value) => value ? `₹${Number(value).toFixed(2)}` : '-',
    },
    {
      title: 'Purchase Tax %',
      dataIndex: 'purchaseTaxPercent',
      key: 'purchaseTaxPercent',
      width: 110,
      sorter: true,
      align: 'right',
      render: (value) => value !== null ? `${Number(value).toFixed(2)}%` : '-',
    },
    {
      title: 'Purchase Landed Cost',
      dataIndex: 'purchaseLandedCost',
      key: 'purchaseLandedCost',
      width: 130,
      sorter: true,
      align: 'right',
      render: (value) => value ? `₹${Number(value).toFixed(2)}` : '-',
    },
    {
      title: 'Sale Margin %',
      dataIndex: 'saleMarginPercent',
      key: 'saleMarginPercent',
      width: 110,
      sorter: true,
      align: 'right',
      render: (value) => value !== null ? `${Number(value).toFixed(2)}%` : '-',
    },
    {
      title: 'Sale Cost',
      dataIndex: 'saleCost',
      key: 'saleCost',
      width: 100,
      sorter: true,
      align: 'right',
      render: (value) => value ? `₹${Number(value).toFixed(2)}` : '-',
    },
    {
      title: 'Sale Tax %',
      dataIndex: 'saleTaxPercent',
      key: 'saleTaxPercent',
      width: 100,
      sorter: true,
      align: 'right',
      render: (value) => value !== null ? `${Number(value).toFixed(2)}%` : '-',
    },
    {
      title: 'Sale Landed Cost',
      dataIndex: 'saleLandedCost',
      key: 'saleLandedCost',
      width: 120,
      sorter: true,
      align: 'right',
      render: (value) => value ? `₹${Number(value).toFixed(2)}` : '-',
    },
    {
      title: 'Batch',
      dataIndex: 'batchNumber',
      key: 'batchNumber',
      width: 120,
      sorter: true,
      ellipsis: true,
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
      width: 100,
      fixed: 'right',
      render: (_, record) => (
        <Space>
          <Tooltip title="View Details">
            <a onClick={() => handleView(record)}><EyeOutlined /></a>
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

  const handleBatchChange = useCallback((value) => {
    updateFilters({ batchId: value, page: 1 });
    updatePagination({ page: 1 });
  }, [updateFilters, updatePagination]);

  const handleView = (record) => {
    // Could open a detail modal
    message.info('Detail view to be implemented');
  };

  const handleDelete = async (record) => {
    try {
      await removeSaleCostData(record.id);
      message.success('Sale Cost record deleted successfully');
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleUploadClick = () => {
    setWizardStep(0);
    setWizardVisible(true);
    setImportFile(null);
    setPreviewData(null);
    setImportErrors([]);
    clearPreview();
  };

  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      setImportFile(file);
      setPreviewData(null);
      setImportErrors([]);
    }
  };

  const handlePreview = async () => {
    if (!importFile) {
      message.warning('Please select a file first');
      return;
    }
    try {
      const data = await previewUpload(importFile);
      setPreviewData(data);
      if (data.errors && data.errors.length > 0) {
        setImportErrors(data.errors);
        message.warning(`Preview generated with ${data.errors.length} validation errors`);
      } else {
        message.success('Preview generated successfully');
      }
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleConfirmImport = async () => {
    if (!importFile || !previewData) {
      message.warning('Please preview the file first');
      return;
    }
    if (importErrors.length > 0) {
      if (!window.confirm(`There are ${importErrors.length} validation errors. Continue anyway?`)) {
        return;
      }
    }
    try {
      const batchId = previewData.batchId || selectedBatchId;
      await confirmImport(importFile, batchId);
      message.success('Sale Cost data imported successfully');
      setWizardVisible(false);
      setImportFile(null);
      setPreviewData(null);
      setImportErrors([]);
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleWizardPrev = () => {
    if (wizardStep > 0) {
      setWizardStep(wizardStep - 1);
    }
  };

  const handleWizardNext = () => {
    if (wizardStep === 0) {
      handlePreview();
    } else if (wizardStep === 1) {
      handleConfirmImport();
    }
  };

  const handleExport = async () => {
    try {
      await downloadExport(filters);
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleRefresh = () => {
    fetchSaleCostData();
    fetchBatches();
    message.success('Data refreshed');
  };

  const getPreviewColumns = () => {
    if (!previewData?.preview) return [];
    const sampleRow = previewData.preview[0];
    return Object.keys(sampleRow || {}).map(key => ({
      title: key,
      dataIndex: key,
      key: key,
      width: 140,
      ellipsis: true,
    }));
  };

  return (
    <div className={styles.pageContainer}>
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <h2 className={styles.title}>Sale Cost Data</h2>
          <p className={styles.description}>Upload and manage sale cost sheets from accounting panel</p>
        </div>
        <div className={styles.headerRight}>
          <Button icon={<DownloadOutlined />} onClick={handleExport}>Export</Button>
          <Button type="primary" icon={<UploadOutlined />} onClick={handleUploadClick}>Upload Sale Cost Sheet</Button>
          <Button icon={<ReloadOutlined />} onClick={handleRefresh}>Refresh</Button>
        </div>
      </div>

      <Card className={styles.filterCard} bordered={false}>
        <div className={styles.filterRow}>
          <div className={styles.filterItem} style={{ flex: '0 0 300px' }}>
            <Input.Search
              placeholder="Search Master SKU, ASIN..."
              value={filters.search}
              onChange={(e) => handleSearch(e.target.value)}
              onSearch={(value) => handleSearch(value)}
              enterButton
              style={{ width: '100%' }}
            />
          </div>
          <div className={styles.filterItem} style={{ flex: '0 0 200px' }}>
            <Select
              placeholder="Filter by Batch"
              value={filters.batchId}
              onChange={handleBatchChange}
              style={{ width: '100%' }}
              allowClear
              options={batches.map(b => ({ label: `Batch ${b.batchNumber} (${b.totalRows} rows)`, value: b.id }))}
            />
          </div>
        </div>
      </Card>

      <Card className={styles.tableCard} bordered={false}>
        <Table
          className={styles.table}
          columns={columns}
          dataSource={saleCostData}
          rowKey="id"
          loading={loading}
          pagination={false}
          onChange={handleTableChange}
          scroll={{ x: 1800 }}
        />
        <Pagination
          showTotal={total => `Total ${total} items`}
          defaultPageSize={pagination.pageSize}
          current={pagination.page}
          total={pagination.total}
          pageSizeOptions={PAGE_SIZES.map(String)}
          showSizeChanger
          onChange={(page) => updatePagination({ page })}
          onShowSizeChange={(current, pageSize) => updatePagination({ page: current, pageSize })}
        />
      </Card>

      {/* Upload Wizard Modal */}
      <Modal
        title="Upload Sale Cost Sheet"
        open={wizardVisible}
        onCancel={() => { setWizardVisible(false); setImportFile(null); setPreviewData(null); setImportErrors([]); clearPreview(); }}
        width={900}
        footer={[
          <Button key="prev" onClick={handleWizardPrev} disabled={wizardStep === 0} icon={<StepBackwardOutlined />}>
            Previous
          </Button>,
          <Button
            key="next"
            type="primary"
            loading={importing}
            onClick={handleWizardNext}
            icon={wizardStep === 1 ? <CheckCircleOutlined /> : <StepForwardOutlined />}
          >
            {wizardStep === 0 ? 'Preview' : 'Confirm Import'}
          </Button>,
        ]}
        destroyOnClose
        maskClosable={false}
      >
        <Steps current={wizardStep} direction="vertical" className={styles.uploadWizard}>
          <Step title="Upload File" description="Select and upload your Sale Cost Excel file" />
          <Step title="Preview & Validate" description="Review the parsed data and fix any errors" />
          <Step title="Confirm Import" description="Import the validated data into the database" />
        </Steps>

        <div className={styles.wizardStep}>
          {wizardStep === 0 && (
            <div>
              <div className={styles.stepTitle}>Step 1: Upload File</div>
              <div className={styles.importDropzone}>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleFileChange}
                  style={{ display: 'none' }}
                  id="sale-cost-import"
                  disabled={importing}
                />
                <label htmlFor="sale-cost-import" className={styles.dropzoneLabel}>
                  <UploadOutlined style={{ fontSize: 32, color: '#1890ff', marginBottom: 16 }} />
                  <p>Click or drag Sale Cost Excel/CSV file here</p>
                  <p className={styles.dropzoneHint}>Supports .xlsx, .xls, .csv formats. Headers expected in row 1.</p>
                </label>
                {importFile && (
                  <div className={styles.selectedFile}>
                    <FileExcelOutlined /> {importFile.name} ({(importFile.size / 1024).toFixed(1)} KB)
                  </div>
                )}
              </div>

              {importFile && (
                <Alert
                  message="Expected Columns"
                  type="info"
                  showIcon
                  style={{ marginTop: 16 }}
                >
                  <ul style={{ margin: 0, paddingLeft: 20 }}>
                    {Object.entries(SALE_COST_SHEET_COLUMNS).map(([key, label]) => (
                      <li key={key}><strong>{label}</strong> ({key})</li>
                    ))}
                  </ul>
                </Alert>
              )}
            </div>
          )}

          {wizardStep === 1 && (
            <div>
              <div className={styles.stepTitle}>Step 2: Preview & Validate</div>
              {previewData && (
                <>
                  <div className={styles.summaryCards}>
                    <div className={styles.summaryCard}>
                      <div className={styles.summaryCardValue}>{previewData.totalRows || 0}</div>
                      <div className={styles.summaryCardLabel}>Total Rows</div>
                    </div>
                    <div className={styles.summaryCard}>
                      <div className={styles.summaryCardValue}>{previewData.validRows || 0}</div>
                      <div className={styles.summaryCardLabel}>Valid Rows</div>
                    </div>
                    <div className={styles.summaryCard}>
                      <div className={styles.summaryCardValue} style={{ color: importErrors.length > 0 ? '#ff4d4f' : '#52c41a' }}>
                        {importErrors.length}
                      </div>
                      <div className={styles.summaryCardLabel}>Errors</div>
                    </div>
                    <div className={styles.summaryCard}>
                      <div className={styles.summaryCardValue}>{previewData.newMasterSkus || 0}</div>
                      <div className={styles.summaryCardLabel}>New Master SKUs</div>
                    </div>
                    <div className={styles.summaryCard}>
                      <div className={styles.summaryCardValue}>{previewData.newAsins || 0}</div>
                      <div className={styles.summaryCardLabel}>New ASINs</div>
                    </div>
                  </div>

                  {importErrors.length > 0 && (
                    <Alert
                      message={`Found ${importErrors.length} validation errors`}
                      type="error"
                      showIcon
                      style={{ marginBottom: 16 }}
                    >
                      <div style={{ maxHeight: 200, overflow: 'auto' }}>
                        {importErrors.slice(0, 50).map((err, idx) => (
                          <div key={idx} style={{ fontSize: 12, color: '#ff4d4f', marginBottom: 4 }}>
                            Row {err.row}: {err.message} - {err.field}
                          </div>
                        ))}
                        {importErrors.length > 50 && (
                          <div style={{ fontSize: 12, color: '#8c8c8c' }}>
                            ... and {importErrors.length - 50} more errors
                          </div>
                        )}
                      </div>
                    </Alert>
                  )}

                  <div className={styles.previewTable}>
                    <Table
                      columns={getPreviewColumns()}
                      dataSource={previewData.preview || []}
                      rowKey={record => record.__rowId || Math.random()}
                      pagination={{ pageSize: 20 }}
                      scroll={{ x: 1200, y: 400 }}
                      bordered
                      size="small"
                    />
                  </div>
                </>
              )}
              {!previewData && importFile && (
                <Alert message="Click Preview to generate preview" type="warning" showIcon />
              )}
              {!importFile && (
                <Alert message="Please go back and select a file first" type="warning" showIcon />
              )}
            </div>
          )}

          {wizardStep === 2 && (
            <div>
              <div className={styles.stepTitle}>Step 3: Confirm Import</div>
              <Alert
                message="Ready to Import"
                description="Click 'Confirm Import' to save the validated data to the database. This action cannot be undone."
                type="info"
                showIcon
                style={{ marginBottom: 16 }}
              />
              {previewData && (
                <div className={styles.summaryCards}>
                  <div className={styles.summaryCard}>
                    <div className={styles.summaryCardValue}>{previewData.totalRows || 0}</div>
                    <div className={styles.summaryCardLabel}>Rows to Import</div>
                  </div>
                  <div className={styles.summaryCard}>
                    <div className={styles.summaryCardValue}>{previewData.validRows || 0}</div>
                    <div className={styles.summaryCardLabel}>Valid Rows</div>
                  </div>
                  <div className={styles.summaryCard}>
                    <div className={styles.summaryCardValue} style={{ color: importErrors.length > 0 ? '#ff4d4f' : '#52c41a' }}>
                      {importErrors.length}
                    </div>
                    <div className={styles.summaryCardLabel}>Errors (will be skipped)</div>
                  </div>
                  <div className={styles.summaryCard}>
                    <div className={styles.summaryCardValue}>{previewData.batchId ? `Batch #${previewData.batchId}` : 'New Batch'}</div>
                    <div className={styles.summaryCardLabel}>Batch</div>
                  </div>
                </div>
              )}
              <Progress
                type="line"
                percent={importProgress}
                strokeColor={importProgress === 100 ? '#52c41a' : '#1890ff'}
                status={importing ? 'active' : importProgress === 100 ? 'success' : undefined}
                showInfo={false}
                style={{ width: '100%', marginTop: 16 }}
              />
              {importing && <p style={{ textAlign: 'center', marginTop: 8 }}>Importing... {importProgress}%</p>}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}

export default SaleCostPage;