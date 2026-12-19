import React, { useState, useCallback, useEffect } from 'react';
import {
  Table, Button, Input, Modal, Form, message, Tag, Space, Select, Tooltip,
  Pagination, Divider, Card, Switch, Tabs, Steps, Progress, Alert, Descriptions,
} from 'antd';
import {
  PlusOutlined, EditOutlined, DeleteOutlined, SearchOutlined, DownloadOutlined,
  UploadOutlined, FileExcelOutlined, ReloadOutlined, FilterOutlined,
  CheckCircleOutlined, CloseCircleOutlined, ExclamationCircleOutlined,
  EyeOutlined, StepBackwardOutlined, StepForwardOutlined, BarChartOutlined,
} from '@ant-design/icons';
import { usePoDfCostData } from '../hooks/usePoDfCostData';
import { PO_DF_COST_SHEET_COLUMNS, CODE_TYPES, PAGE_SIZES } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const { Column } = Table;
const { TabPane } = Tabs;
const { Step } = Steps;

export function PoDfCostPage() {
  const {
    poDfCostData,
    loading,
    error,
    pagination,
    filters,
    uploadPreview,
    importing,
    importProgress,
    batches,
    asinDetail,
    fetchPoDfCostData,
    fetchPoDfCostItem,
    removePoDfCostData,
    previewUpload,
    confirmImport,
    fetchBatches,
    fetchPoDfForAsin,
    clearAsinDetail,
    fetchPoDfComparison,
    downloadExport,
    clearPreview,
    updateFilters,
    updatePagination,
    setError,
  } = usePoDfCostData();

  const [wizardVisible, setWizardVisible] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [importFile, setImportFile] = useState(null);
  const [previewData, setPreviewData] = useState(null);
  const [selectedBatchId, setSelectedBatchId] = useState('');
  const [importCodeType, setImportCodeType] = useState('PO');
  const [importErrors, setImportErrors] = useState([]);
  const [asinDetailModalVisible, setAsinDetailModalVisible] = useState(false);
  const [selectedAsin, setSelectedAsin] = useState(null);

  const columns = [
    {
      title: 'ASIN',
      dataIndex: 'asinCode',
      key: 'asinCode',
      width: 130,
      sorter: true,
      ellipsis: true,
      render: (value, record) => (
        <Tooltip title={value || ''}>
          <a onClick={() => handleViewAsin(value)} style={{ fontWeight: 500, color: '#1890ff' }}>
            {value || '-'}
          </a>
        </Tooltip>
      ),
    },
    {
      title: 'Code Type',
      dataIndex: 'codeType',
      key: 'codeType',
      width: 100,
      sorter: true,
      render: (value) => (
        <Tag color={value === CODE_TYPES.PO ? 'blue' : value === CODE_TYPES.DF ? 'purple' : 'default'}>
          {value === CODE_TYPES.PO ? 'PO' : value === CODE_TYPES.DF ? 'DF' : value}
        </Tag>
      ),
    },
    {
      title: 'Vendor Code',
      dataIndex: 'vendorCode',
      key: 'vendorCode',
      width: 130,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Vendor Name',
      dataIndex: 'vendorName',
      key: 'vendorName',
      width: 180,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'EAN/UPC',
      dataIndex: 'eanUpc',
      key: 'eanUpc',
      width: 140,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Model #',
      dataIndex: 'modelNumber',
      key: 'modelNumber',
      width: 140,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Cost',
      dataIndex: 'cost',
      key: 'cost',
      width: 110,
      sorter: true,
      align: 'right',
      render: (value) => value ? `₹${Number(value).toFixed(2)}` : '-',
    },
    {
      title: 'Proposed Effective Date',
      dataIndex: 'proposedEffectiveDate',
      key: 'proposedEffectiveDate',
      width: 160,
      sorter: true,
      render: (value) => value ? new Date(value).toLocaleDateString() : '-',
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
          <Tooltip title="View ASIN Details">
            <a onClick={() => handleViewAsin(record.asinCode)}><EyeOutlined /></a>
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

  const handleBatchChange = useCallback((value) => {
    updateFilters({ batchId: value, page: 1 });
    updatePagination({ page: 1 });
  }, [updateFilters, updatePagination]);

  const handleViewAsin = async (asinCode) => {
    if (!asinCode) return;
    setSelectedAsin(asinCode);
    try {
      await fetchPoDfForAsin(asinCode);
      setAsinDetailModalVisible(true);
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleDelete = async (record) => {
    try {
      await removePoDfCostData(record.id);
      message.success('PO/DF Cost record deleted successfully');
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
      await confirmImport(importFile, batchId, importCodeType);
      message.success('PO/DF Cost data imported successfully');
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
    fetchPoDfCostData();
    fetchBatches();
    message.success('Data refreshed');
  };

  const handleComparison = async () => {
    try {
      const data = await fetchPoDfComparison(filters);
      message.info('Comparison view to be implemented');
      return data;
    } catch (err) {
      message.error(err.message);
    }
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

  const handleAsinDetailClose = () => {
    setAsinDetailModalVisible(false);
    setSelectedAsin(null);
    clearAsinDetail();
  };

  return (
    <div className={styles.pageContainer}>
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <h2 className={styles.title}>PO / DF Cost Data</h2>
          <p className={styles.description}>Upload and manage PO and DF cost sheets from Amazon vendor panel</p>
        </div>
        <div className={styles.headerRight}>
          <Button icon={<BarChartOutlined />} onClick={handleComparison}>PO vs DF Comparison</Button>
          <Button icon={<DownloadOutlined />} onClick={handleExport}>Export</Button>
          <Button type="primary" icon={<UploadOutlined />} onClick={handleUploadClick}>Upload PO/DF Cost Sheet</Button>
          <Button icon={<ReloadOutlined />} onClick={handleRefresh}>Refresh</Button>
        </div>
      </div>

      <Card className={styles.filterCard} bordered={false}>
        <div className={styles.filterRow}>
          <div className={styles.filterItem} style={{ flex: '0 0 250px' }}>
            <Input.Search
              placeholder="Search ASIN, Vendor Code, Model #..."
              value={filters.search}
              onChange={(e) => handleSearch(e.target.value)}
              onSearch={(value) => handleSearch(value)}
              enterButton
              style={{ width: '100%' }}
            />
          </div>
          <div className={styles.filterItem} style={{ flex: '0 0 160px' }}>
            <Select
              placeholder="Filter by Code Type"
              value={filters.codeType}
              onChange={handleCodeTypeChange}
              style={{ width: '100%' }}
              allowClear
              options={[
                { label: 'PO (Purchase Order)', value: CODE_TYPES.PO },
                { label: 'DF (Direct Fulfillment)', value: CODE_TYPES.DF },
              ]}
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
          dataSource={poDfCostData}
          rowKey="id"
          loading={loading}
          pagination={false}
          onChange={handleTableChange}
          scroll={{ x: 1500 }}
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
        title="Upload PO/DF Cost Sheet"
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
          <Step title="Upload File" description="Select and upload your PO/DF Cost Excel file" />
          <Step title="Preview & Validate" description="Review the parsed data and fix any errors" />
          <Step title="Confirm Import" description="Import the validated data into the database" />
        </Steps>

        <div className={styles.wizardStep}>
          {wizardStep === 0 && (
            <div>
              <div className={styles.stepTitle}>Step 1: Upload File</div>
              <label style={{ display: 'block', marginBottom: 12 }}>Cost type for this upload
                <Select value={importCodeType} onChange={setImportCodeType} style={{ width: 180, marginLeft: 12 }} options={[{ value: 'PO', label: 'PO' }, { value: 'DF', label: 'DF' }]} />
              </label>
              <div className={styles.importDropzone}>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleFileChange}
                  style={{ display: 'none' }}
                  id="po-df-cost-import"
                  disabled={importing}
                />
                <label htmlFor="po-df-cost-import" className={styles.dropzoneLabel}>
                  <UploadOutlined style={{ fontSize: 32, color: '#1890ff', marginBottom: 16 }} />
                  <p>Click or drag PO/DF Cost Excel/CSV file here</p>
                  <p className={styles.dropzoneHint}>Supports .xlsx, .xls, .csv formats. Headers expected in row 4 (Amazon format).</p>
                </label>
                {importFile && (
                  <div className={styles.selectedFile}>
                    <FileExcelOutlined /> {importFile.name} ({(importFile.size / 1024).toFixed(1)} KB)
                  </div>
                )}
              </div>

              {importFile && (
                <Alert
                  message="Expected Columns (Amazon Cost Sheet Format)"
                  type="info"
                  showIcon
                  style={{ marginTop: 16 }}
                >
                  <ul style={{ margin: 0, paddingLeft: 20 }}>
                    {Object.entries(PO_DF_COST_SHEET_COLUMNS).map(([key, label]) => (
                      <li key={key}><strong>{label}</strong> ({key})</li>
                    ))}
                  </ul>
                  <p style={{ margin: '8px 0 0' }}><strong>Note:</strong> Same ASIN can appear twice - once for PO and once for DF. Vendor Code determines the type.</p>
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
                      <div className={styles.summaryCardValue}>{previewData.poCount || 0}</div>
                      <div className={styles.summaryCardLabel}>PO Records</div>
                    </div>
                    <div className={styles.summaryCard}>
                      <div className={styles.summaryCardValue}>{previewData.dfCount || 0}</div>
                      <div className={styles.summaryCardLabel}>DF Records</div>
                    </div>
                    <div className={styles.summaryCard}>
                      <div className={styles.summaryCardValue}>{previewData.newVendorCodes || 0}</div>
                      <div className={styles.summaryCardLabel}>New Vendor Codes</div>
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

      {/* ASIN Detail Modal */}
      <Modal
        title={`ASIN Details: ${selectedAsin}`}
        open={asinDetailModalVisible}
        onCancel={handleAsinDetailClose}
        width={800}
        destroyOnClose
      >
        {asinDetail && (
          <div>
            <div className={styles.summaryCards} style={{ marginBottom: 24 }}>
              <div className={styles.summaryCard}>
                <div className={styles.summaryCardValue}>{asinDetail.po ? '✓' : '✗'}</div>
                <div className={styles.summaryCardLabel}>PO Record</div>
              </div>
              <div className={styles.summaryCard}>
                <div className={styles.summaryCardValue}>{asinDetail.df ? '✓' : '✗'}</div>
                <div className={styles.summaryCardLabel}>DF Record</div>
              </div>
              <div className={styles.summaryCard}>
                <div className={styles.summaryCardValue}>
                  {asinDetail.po && asinDetail.df ? '₹' + (Number(asinDetail.df.cost) - Number(asinDetail.po.cost)).toFixed(2) : '-'}
                </div>
                <div className={styles.summaryCardLabel}>DF - PO Diff</div>
              </div>
            </div>

            <Tabs defaultActiveKey="po">
              <TabPane tab="PO Record" key="po">
                {asinDetail.po ? (
                  <Descriptions column={2} bordered layout="vertical" size="small">
                    <Descriptions.Item label="Vendor Code">{asinDetail.po.vendorCode}</Descriptions.Item>
                    <Descriptions.Item label="Vendor Name">{asinDetail.po.vendorName}</Descriptions.Item>
                    <Descriptions.Item label="Cost">₹{Number(asinDetail.po.cost).toFixed(2)}</Descriptions.Item>
                    <Descriptions.Item label="EAN/UPC">{asinDetail.po.eanUpc || '-'}</Descriptions.Item>
                    <Descriptions.Item label="Model #">{asinDetail.po.modelNumber || '-'}</Descriptions.Item>
                    <Descriptions.Item label="Proposed Effective Date">{asinDetail.po.proposedEffectiveDate ? new Date(asinDetail.po.proposedEffectiveDate).toLocaleDateString() : '-'}</Descriptions.Item>
                    <Descriptions.Item label="Batch">{asinDetail.po.batchNumber || '-'}</Descriptions.Item>
                    <Descriptions.Item label="Created At">{asinDetail.po.createdAt ? new Date(asinDetail.po.createdAt).toLocaleString() : '-'}</Descriptions.Item>
                  </Descriptions>
                ) : (
                  <Alert message="No PO record found for this ASIN" type="warning" showIcon style={{ marginTop: 24 }} />
                )}
              </TabPane>
              <TabPane tab="DF Record" key="df">
                {asinDetail.df ? (
                  <Descriptions column={2} bordered layout="vertical" size="small">
                    <Descriptions.Item label="Vendor Code">{asinDetail.df.vendorCode}</Descriptions.Item>
                    <Descriptions.Item label="Vendor Name">{asinDetail.df.vendorName}</Descriptions.Item>
                    <Descriptions.Item label="Cost">₹{Number(asinDetail.df.cost).toFixed(2)}</Descriptions.Item>
                    <Descriptions.Item label="EAN/UPC">{asinDetail.df.eanUpc || '-'}</Descriptions.Item>
                    <Descriptions.Item label="Model #">{asinDetail.df.modelNumber || '-'}</Descriptions.Item>
                    <Descriptions.Item label="Proposed Effective Date">{asinDetail.df.proposedEffectiveDate ? new Date(asinDetail.df.proposedEffectiveDate).toLocaleDateString() : '-'}</Descriptions.Item>
                    <Descriptions.Item label="Batch">{asinDetail.df.batchNumber || '-'}</Descriptions.Item>
                    <Descriptions.Item label="Created At">{asinDetail.df.createdAt ? new Date(asinDetail.df.createdAt).toLocaleString() : '-'}</Descriptions.Item>
                  </Descriptions>
                ) : (
                  <Alert message="No DF record found for this ASIN" type="warning" showIcon style={{ marginTop: 24 }} />
                )}
              </TabPane>
              <TabPane tab="Comparison" key="comparison">
                {asinDetail.po && asinDetail.df ? (
                  <Table
                    columns={[
                      { title: 'Field', dataIndex: 'field', key: 'field', width: 150 },
                      { title: 'PO', dataIndex: 'po', key: 'po', width: 200 },
                      { title: 'DF', dataIndex: 'df', key: 'df', width: 200 },
                      { title: 'Difference', dataIndex: 'diff', key: 'diff', width: 150 },
                    ]}
                    dataSource={[
                      { field: 'Vendor Code', po: asinDetail.po.vendorCode, df: asinDetail.df.vendorCode, diff: asinDetail.po.vendorCode === asinDetail.df.vendorCode ? 'Same' : 'Different' },
                      { field: 'Vendor Name', po: asinDetail.po.vendorName, df: asinDetail.df.vendorName, diff: asinDetail.po.vendorName === asinDetail.df.vendorName ? 'Same' : 'Different' },
                      { field: 'Cost', po: `₹${Number(asinDetail.po.cost).toFixed(2)}`, df: `₹${Number(asinDetail.df.cost).toFixed(2)}`, diff: `₹${(Number(asinDetail.df.cost) - Number(asinDetail.po.cost)).toFixed(2)}` },
                      { field: 'EAN/UPC', po: asinDetail.po.eanUpc || '-', df: asinDetail.df.eanUpc || '-', diff: asinDetail.po.eanUpc === asinDetail.df.eanUpc ? 'Same' : 'Different' },
                      { field: 'Model #', po: asinDetail.po.modelNumber || '-', df: asinDetail.df.modelNumber || '-', diff: asinDetail.po.modelNumber === asinDetail.df.modelNumber ? 'Same' : 'Different' },
                      { field: 'Effective Date', po: asinDetail.po.proposedEffectiveDate ? new Date(asinDetail.po.proposedEffectiveDate).toLocaleDateString() : '-', df: asinDetail.df.proposedEffectiveDate ? new Date(asinDetail.df.proposedEffectiveDate).toLocaleDateString() : '-', diff: asinDetail.po.proposedEffectiveDate === asinDetail.df.proposedEffectiveDate ? 'Same' : 'Different' },
                    ]}
                    pagination={false}
                    bordered
                    size="small"
                  />
                ) : (
                  <Alert message="Both PO and DF records required for comparison" type="info" showIcon style={{ marginTop: 24 }} />
                )}
              </TabPane>
            </Tabs>
          </div>
        )}
        {!asinDetail && selectedAsin && (
          <div className={styles.loadingContainer}>
            Loading ASIN details...
          </div>
        )}
      </Modal>
    </div>
  );
}

export default PoDfCostPage;