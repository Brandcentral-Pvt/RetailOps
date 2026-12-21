import React, { useState, useCallback } from 'react';
import {
  Table,
  Button,
  Input,
  Modal,
  message,
  Tag,
  Space,
  Select,
  Tooltip,
  Pagination,
  Card,
  Tabs,
  Steps,
  Progress,
  Alert,
  Popconfirm,
} from 'antd';
import {
  DeleteOutlined,
  DownloadOutlined,
  UploadOutlined,
  FileExcelOutlined,
  ReloadOutlined,
  CheckCircleOutlined,
  EyeOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
  BarChartOutlined,
} from '@ant-design/icons';
import { usePoDfCostData } from '../hooks/usePoDfCostData';
import { PO_DF_COST_SHEET_COLUMNS, CODE_TYPES, PAGE_SIZES } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const formatCurrency = (value) =>
  value !== null && value !== undefined && value !== '' ? `₹${Number(value).toFixed(2)}` : '-';

const avgCost = (records) => {
  const nums = (records || []).map((r) => Number(r.CostPrice)).filter((v) => Number.isFinite(v));
  return nums.length > 0 ? nums.reduce((s, v) => s + v, 0) / nums.length : null;
};

export function PoDfCostPage() {
  const {
    poDfCostData,
    loading,
    error,
    pagination,
    filters,
    importing,
    importProgress,
    batches,
    asinDetail,
    fetchPoDfCostData,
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
  } = usePoDfCostData();

  const [wizardVisible, setWizardVisible] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [importFile, setImportFile] = useState(null);
  const [uploadCodeType, setUploadCodeType] = useState(CODE_TYPES.PO);
  const [previewData, setPreviewData] = useState(null);
  const [importErrors, setImportErrors] = useState([]);
  const [searchInput, setSearchInput] = useState(filters.search);
  const [asinDetailModalVisible, setAsinDetailModalVisible] = useState(false);
  const [selectedAsin, setSelectedAsin] = useState(null);
  const [comparisonModalVisible, setComparisonModalVisible] = useState(false);
  const [comparisonData, setComparisonData] = useState([]);
  const [comparisonLoading, setComparisonLoading] = useState(false);

  const columns = [
    {
      title: 'ASIN',
      dataIndex: 'AsinCode',
      key: 'AsinCode',
      width: 130,
      sorter: true,
      ellipsis: true,
      render: (value) => (
        <Tooltip title="View PO & DF records for this ASIN">
          <Button type="link" size="small" style={{ padding: 0, fontWeight: 500 }} onClick={() => handleViewAsin(value)}>
            {value || '-'}
          </Button>
        </Tooltip>
      ),
    },
    {
      title: 'Code Type',
      dataIndex: 'CodeType',
      key: 'CodeType',
      width: 100,
      sorter: true,
      render: (value) => (
        <Tag color={value === CODE_TYPES.PO ? 'blue' : value === CODE_TYPES.DF ? 'purple' : 'default'}>
          {value}
        </Tag>
      ),
    },
    {
      title: 'Vendor Code',
      dataIndex: 'VendorCode',
      key: 'VendorCode',
      width: 130,
      sorter: true,
      ellipsis: true,
    },
    {
      title: 'Vendor Name',
      dataIndex: 'VendorName',
      key: 'VendorName',
      width: 180,
      sorter: true,
      ellipsis: true,
      render: (v) => v || '-',
    },
    {
      title: 'EAN/UPC',
      dataIndex: 'ExternalId',
      key: 'ExternalId',
      width: 140,
      sorter: true,
      ellipsis: true,
      render: (v) => v || '-',
    },
    {
      title: 'Model #',
      dataIndex: 'ModelNumber',
      key: 'ModelNumber',
      width: 140,
      sorter: true,
      ellipsis: true,
      render: (v) => v || '-',
    },
    {
      title: 'Cost',
      dataIndex: 'CostPrice',
      key: 'CostPrice',
      width: 110,
      sorter: true,
      align: 'right',
      render: formatCurrency,
    },
    {
      title: 'Proposed Effective Date',
      dataIndex: 'ProposedEffectiveDate',
      key: 'ProposedEffectiveDate',
      width: 165,
      sorter: true,
      render: (value) => (value ? new Date(value).toLocaleDateString() : '-'),
    },
    {
      title: 'Batch',
      dataIndex: 'BatchFileName',
      key: 'UploadBatchId',
      width: 150,
      ellipsis: true,
      render: (val, record) => val || record.UploadBatchId || '-',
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
      width: 100,
      fixed: 'right',
      render: (_, record) => (
        <Space>
          <Tooltip title="View ASIN Details">
            <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => handleViewAsin(record.AsinCode)} />
          </Tooltip>
          <Popconfirm
            title="Delete this PO/DF Cost record?"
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

  const handleSearch = useCallback((value) => updateFilters({ search: value }), [updateFilters]);
  const handleCodeTypeChange = useCallback((value) => updateFilters({ codeType: value || '' }), [updateFilters]);
  const handleBatchChange = useCallback((value) => updateFilters({ batchId: value || '' }), [updateFilters]);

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

  const handleViewAsin = async (asinCode) => {
    if (!asinCode) return;
    setSelectedAsin(asinCode);
    setAsinDetailModalVisible(true);
    try {
      await fetchPoDfForAsin(asinCode);
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleDelete = async (record) => {
    try {
      await removePoDfCostData(record.Id);
      message.success('PO/DF Cost record deleted successfully');
    } catch (err) {
      message.error(err.message);
    }
  };

  const resetWizard = () => {
    setWizardVisible(false);
    setWizardStep(0);
    setImportFile(null);
    setPreviewData(null);
    setImportErrors([]);
    clearPreview();
  };

  const handleUploadClick = () => {
    setWizardStep(0);
    setImportFile(null);
    setPreviewData(null);
    setImportErrors([]);
    clearPreview();
    setWizardVisible(true);
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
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
      const data = await previewUpload(importFile, uploadCodeType);
      setPreviewData(data);
      const errs = Array.isArray(data?.errors) ? data.errors : [];
      setImportErrors(errs);
      setWizardStep(1);
      if (errs.length > 0) {
        message.warning(`Preview generated with ${errs.length} validation error(s)`);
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
    try {
      const result = await confirmImport(importFile, uploadCodeType, previewData.batchId);
      message.success(
        `Imported ${uploadCodeType} cost data: ${result?.created || 0} created, ${result?.updated || 0} updated`
      );
      resetWizard();
    } catch (err) {
      message.error(err.message);
    }
  };

  const handleWizardNext = () => {
    if (wizardStep === 0) {
      handlePreview();
    } else if (wizardStep === 1) {
      setWizardStep(2);
    } else {
      handleConfirmImport();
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
    fetchPoDfCostData();
    fetchBatches();
    message.success('Data refreshed');
  };

  const handleComparison = async () => {
    setComparisonModalVisible(true);
    setComparisonLoading(true);
    try {
      const rows = await fetchPoDfComparison({
        asinCode: filters.asinCode,
        vendorCode: filters.vendorCode,
        codeType: filters.codeType,
        dateFrom: filters.dateFrom,
        dateTo: filters.dateTo,
      });
      setComparisonData(rows);
    } catch (err) {
      message.error(err.message);
      setComparisonData([]);
    } finally {
      setComparisonLoading(false);
    }
  };

  const handleAsinDetailClose = () => {
    setAsinDetailModalVisible(false);
    setSelectedAsin(null);
    clearAsinDetail();
  };

  const previewRows = previewData?.sampleValidRows || previewData?.preview || [];
  const previewColumns = previewRows.length
    ? Object.keys(previewRows[0]).map((key) => ({
        title: key,
        dataIndex: key,
        key,
        width: 135,
        ellipsis: true,
        render: (val) => (val === null || val === undefined || val === '' ? '-' : String(val)),
      }))
    : [];

  const poRecords = Array.isArray(asinDetail?.po) ? asinDetail.po : [];
  const dfRecords = Array.isArray(asinDetail?.df) ? asinDetail.df : [];
  const avgPo = avgCost(poRecords);
  const avgDf = avgCost(dfRecords);
  const diffPoDf = avgPo !== null && avgDf !== null ? avgDf - avgPo : null;

  const detailRecordColumns = [
    { title: 'Vendor Code', dataIndex: 'VendorCode', key: 'VendorCode', width: 120 },
    { title: 'Vendor Name', dataIndex: 'VendorName', key: 'VendorName', width: 170, render: (v) => v || '-' },
    { title: 'Cost', dataIndex: 'CostPrice', key: 'CostPrice', width: 100, align: 'right', render: formatCurrency },
    { title: 'EAN/UPC', dataIndex: 'ExternalId', key: 'ExternalId', width: 130, render: (v) => v || '-' },
    { title: 'Model #', dataIndex: 'ModelNumber', key: 'ModelNumber', width: 120, render: (v) => v || '-' },
    {
      title: 'Effective Date',
      dataIndex: 'ProposedEffectiveDate',
      key: 'ProposedEffectiveDate',
      width: 130,
      render: (v) => (v ? new Date(v).toLocaleDateString() : '-'),
    },
  ];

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

      {error && (
        <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} closable />
      )}

      <Card className={styles.filterCard} variant="borderless">
        <div className={styles.filterRow}>
          <div className={styles.filterItem} style={{ flex: '0 0 280px' }}>
            <Input.Search
              placeholder="Search ASIN, Vendor Code, Model #..."
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                if (!e.target.value) handleSearch('');
              }}
              onSearch={handleSearch}
              allowClear
              enterButton
              style={{ width: '100%' }}
            />
          </div>
          <div className={styles.filterItem} style={{ flex: '0 0 190px' }}>
            <Select
              placeholder="Filter by Code Type"
              value={filters.codeType || undefined}
              onChange={handleCodeTypeChange}
              style={{ width: '100%' }}
              allowClear
              options={[
                { label: 'PO (Purchase Order)', value: CODE_TYPES.PO },
                { label: 'DF (Direct Fulfillment)', value: CODE_TYPES.DF },
              ]}
            />
          </div>
          <div className={styles.filterItem} style={{ flex: '0 0 250px' }}>
            <Select
              placeholder="Filter by Batch"
              value={filters.batchId || undefined}
              onChange={handleBatchChange}
              style={{ width: '100%' }}
              allowClear
              options={batches.map((b) => ({
                label: `${b.FileName || b.Id} (${b.TotalRows || 0} rows)`,
                value: b.Id,
              }))}
            />
          </div>
        </div>
      </Card>

      <Card className={styles.tableCard} variant="borderless">
        <Table
          className={styles.table}
          columns={columns}
          dataSource={poDfCostData}
          rowKey="Id"
          loading={loading}
          pagination={false}
          onChange={handleTableChange}
          scroll={{ x: 1550 }}
        />
        <div className={styles.paginationBar}>
          <Pagination
            showTotal={(total) => `Total ${total} items`}
            pageSize={pagination.pageSize}
            current={pagination.page}
            total={pagination.total}
            pageSizeOptions={PAGE_SIZES.map(String)}
            showSizeChanger
            onChange={(page, pageSize) => updatePagination({ page, pageSize })}
          />
        </div>
      </Card>

      <Modal
        title="Upload PO/DF Cost Sheet"
        open={wizardVisible}
        onCancel={resetWizard}
        width={920}
        footer={[
          <Button
            key="prev"
            onClick={() => setWizardStep((s) => Math.max(0, s - 1))}
            disabled={wizardStep === 0 || importing}
            icon={<StepBackwardOutlined />}
          >
            Previous
          </Button>,
          <Button
            key="next"
            type="primary"
            loading={wizardStep === 2 ? importing : loading}
            disabled={wizardStep === 0 ? (!importFile || !uploadCodeType) : (wizardStep === 2 && !previewData?.validRows)}
            onClick={handleWizardNext}
            icon={wizardStep === 2 ? <CheckCircleOutlined /> : <StepForwardOutlined />}
          >
            {wizardStep === 0 ? 'Preview' : wizardStep === 1 ? 'Next' : 'Confirm Import'}
          </Button>,
        ]}
        destroyOnHidden
        maskClosable={false}
      >
        <Steps
          current={wizardStep}
          className={styles.uploadWizard}
          items={[
            { title: 'Upload File', description: 'Choose type & file' },
            { title: 'Preview & Validate', description: 'Review rows and errors' },
            { title: 'Confirm Import', description: 'Save to database' },
          ]}
        />

        <div className={styles.wizardStep}>
          {wizardStep === 0 && (
            <div>
              <div className={styles.stepTitle}>Step 1: Select Sheet Type & Upload File</div>
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', marginBottom: 6, fontWeight: 500 }}>Cost Sheet Type (Required)</label>
                <Select
                  value={uploadCodeType}
                  onChange={(val) => {
                    setUploadCodeType(val);
                    setPreviewData(null);
                    setImportErrors([]);
                  }}
                  style={{ width: 260 }}
                  options={[
                    { label: 'PO (Purchase Order)', value: CODE_TYPES.PO },
                    { label: 'DF (Direct Fulfillment)', value: CODE_TYPES.DF },
                  ]}
                />
              </div>

              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileChange}
                style={{ display: 'none' }}
                id="po-df-cost-import"
                disabled={importing}
              />
              <label htmlFor="po-df-cost-import" className={styles.dropzoneLabel}>
                <UploadOutlined style={{ fontSize: 32, color: '#1890ff', marginBottom: 12 }} />
                <p>Click to select PO/DF Cost Excel/CSV file</p>
                <p className={styles.dropzoneHint}>Supports Amazon Cost sheets (headers auto-detected) and flat CSV/XLSX files.</p>
              </label>
              {importFile && (
                <div className={styles.selectedFile}>
                  <FileExcelOutlined /> {importFile.name} ({(importFile.size / 1024).toFixed(1)} KB)
                </div>
              )}

              <Alert
                message="Expected Columns (Amazon Cost Sheet Format)"
                type="info"
                showIcon
                style={{ marginTop: 16 }}
                description={
                  <div>
                    <ul style={{ margin: 0, paddingLeft: 20, columns: 2 }}>
                      {Object.entries(PO_DF_COST_SHEET_COLUMNS).map(([key, label]) => (
                        <li key={key}>
                          <strong>{label}</strong>
                        </li>
                      ))}
                    </ul>
                    <p style={{ margin: '8px 0 0' }}>
                      <strong>Note:</strong> Same ASIN can exist in both PO and DF. Vendor codes must be registered under the selected type.
                    </p>
                  </div>
                }
              />
            </div>
          )}

          {wizardStep === 1 && (
            <div>
              <div className={styles.stepTitle}>Step 2: Preview & Validate ({uploadCodeType})</div>
              {previewData ? (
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
                      <div
                        className={styles.summaryCardValue}
                        style={{ color: (previewData.invalidRows || 0) > 0 ? '#ff4d4f' : '#52c41a' }}
                      >
                        {previewData.invalidRows || 0}
                      </div>
                      <div className={styles.summaryCardLabel}>Skipped Rows</div>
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
                      <div className={styles.summaryCardLabel}>Unregistered Vendors</div>
                    </div>
                  </div>

                  {importErrors.length > 0 && (
                    <Alert
                      message={`Found ${importErrors.length} validation error(s)`}
                      type="error"
                      showIcon
                      style={{ marginBottom: 16 }}
                      description={
                        <div style={{ maxHeight: 180, overflow: 'auto' }}>
                          {importErrors.slice(0, 50).map((err, idx) => (
                            <div key={idx} style={{ fontSize: 12, color: '#cf1322', marginBottom: 4 }}>
                              Row {err.row} ({err.field}): {err.message}
                            </div>
                          ))}
                          {importErrors.length > 50 && (
                            <div style={{ fontSize: 12, color: '#8c8c8c' }}>
                              ... and {importErrors.length - 50} more errors
                            </div>
                          )}
                        </div>
                      }
                    />
                  )}

                  <div className={styles.previewTable}>
                    <Table
                      columns={previewColumns}
                      dataSource={previewRows}
                      rowKey={(record) => `${record.rowNumber}-${record.asinCode}-${record.vendorCode}`}
                      pagination={{ pageSize: 10 }}
                      scroll={{ x: 1200, y: 320 }}
                      bordered
                      size="small"
                    />
                  </div>
                </>
              ) : (
                <Alert message="Go back and click Preview first" type="warning" showIcon />
              )}
            </div>
          )}

          {wizardStep === 2 && (
            <div>
              <div className={styles.stepTitle}>Step 3: Confirm Import ({uploadCodeType})</div>
              <Alert
                message="Ready to Import"
                description={`Click 'Confirm Import' to save all validated ${uploadCodeType} cost rows to the database.`}
                type="info"
                showIcon
                style={{ marginBottom: 16 }}
              />
              {previewData && (
                <div className={styles.summaryCards}>
                  <div className={styles.summaryCard}>
                    <div className={styles.summaryCardValue}>{uploadCodeType}</div>
                    <div className={styles.summaryCardLabel}>Code Type</div>
                  </div>
                  <div className={styles.summaryCard}>
                    <div className={styles.summaryCardValue}>{previewData.validRows || 0}</div>
                    <div className={styles.summaryCardLabel}>Valid Rows to Import</div>
                  </div>
                  <div className={styles.summaryCard}>
                    <div
                      className={styles.summaryCardValue}
                      style={{ color: (previewData.invalidRows || 0) > 0 ? '#ff4d4f' : '#52c41a' }}
                    >
                      {previewData.invalidRows || 0}
                    </div>
                    <div className={styles.summaryCardLabel}>Skipped</div>
                  </div>
                </div>
              )}
              {(importing || importProgress > 0) && (
                <>
                  <Progress
                    percent={importProgress}
                    strokeColor={importProgress === 100 ? '#52c41a' : '#1890ff'}
                    status={importing ? 'active' : importProgress === 100 ? 'success' : undefined}
                    style={{ marginTop: 12 }}
                  />
                  {importing && <p style={{ textAlign: 'center', marginTop: 8 }}>Uploading & importing... {importProgress}%</p>}
                </>
              )}
            </div>
          )}
        </div>
      </Modal>

      <Modal
        title={`ASIN Details: ${selectedAsin || ''}`}
        open={asinDetailModalVisible}
        onCancel={handleAsinDetailClose}
        footer={<Button onClick={handleAsinDetailClose}>Close</Button>}
        width={880}
        destroyOnHidden
      >
        {asinDetail ? (
          <div>
            <div className={styles.summaryCards}>
              <div className={styles.summaryCard}>
                <div className={styles.summaryCardValue}>{poRecords.length}</div>
                <div className={styles.summaryCardLabel}>PO Record(s)</div>
              </div>
              <div className={styles.summaryCard}>
                <div className={styles.summaryCardValue}>{dfRecords.length}</div>
                <div className={styles.summaryCardLabel}>DF Record(s)</div>
              </div>
              <div className={styles.summaryCard}>
                <div className={styles.summaryCardValue}>{formatCurrency(diffPoDf)}</div>
                <div className={styles.summaryCardLabel}>Avg DF - Avg PO</div>
              </div>
            </div>

            <Tabs
              defaultActiveKey="po"
              items={[
                {
                  key: 'po',
                  label: `PO Records (${poRecords.length})`,
                  children: poRecords.length > 0 ? (
                    <Table columns={detailRecordColumns} dataSource={poRecords} rowKey="Id" pagination={false} size="small" bordered scroll={{ x: 760 }} />
                  ) : (
                    <Alert message="No PO records found for this ASIN" type="warning" showIcon />
                  ),
                },
                {
                  key: 'df',
                  label: `DF Records (${dfRecords.length})`,
                  children: dfRecords.length > 0 ? (
                    <Table columns={detailRecordColumns} dataSource={dfRecords} rowKey="Id" pagination={false} size="small" bordered scroll={{ x: 760 }} />
                  ) : (
                    <Alert message="No DF records found for this ASIN" type="warning" showIcon />
                  ),
                },
                {
                  key: 'comparison',
                  label: 'Comparison',
                  children: avgPo !== null && avgDf !== null ? (
                    <Table
                      rowKey="metric"
                      pagination={false}
                      size="small"
                      bordered
                      columns={[
                        { title: 'Metric', dataIndex: 'metric', key: 'metric' },
                        { title: 'PO', dataIndex: 'po', key: 'po', align: 'right' },
                        { title: 'DF', dataIndex: 'df', key: 'df', align: 'right' },
                        { title: 'Diff (DF - PO)', dataIndex: 'diff', key: 'diff', align: 'right' },
                      ]}
                      dataSource={[
                        {
                          metric: 'Record Count',
                          po: poRecords.length,
                          df: dfRecords.length,
                          diff: dfRecords.length - poRecords.length,
                        },
                        {
                          metric: 'Average Cost',
                          po: formatCurrency(avgPo),
                          df: formatCurrency(avgDf),
                          diff: formatCurrency(diffPoDf),
                        },
                        {
                          metric: 'Difference %',
                          po: '-',
                          df: '-',
                          diff: avgPo > 0 ? `${(((avgDf - avgPo) / avgPo) * 100).toFixed(2)}%` : '-',
                        },
                      ]}
                    />
                  ) : (
                    <Alert message="Both PO and DF records are required for comparison" type="info" showIcon />
                  ),
                },
              ]}
            />
          </div>
        ) : (
          <div className={styles.loadingContainer}>Loading ASIN details...</div>
        )}
      </Modal>

      <Modal
        title="PO vs DF Cost Comparison"
        open={comparisonModalVisible}
        onCancel={() => setComparisonModalVisible(false)}
        footer={<Button onClick={() => setComparisonModalVisible(false)}>Close</Button>}
        width={920}
        destroyOnHidden
      >
        <Table
          loading={comparisonLoading}
          dataSource={comparisonData}
          rowKey="asinCode"
          size="small"
          bordered
          pagination={{ pageSize: 15 }}
          scroll={{ x: 780 }}
          columns={[
            { title: 'ASIN', dataIndex: 'asinCode', key: 'asinCode', width: 130 },
            { title: 'Avg PO Cost', dataIndex: 'avgPoCost', key: 'avgPoCost', align: 'right', width: 120, render: formatCurrency },
            { title: 'Avg DF Cost', dataIndex: 'avgDfCost', key: 'avgDfCost', align: 'right', width: 120, render: formatCurrency },
            {
              title: 'DF - PO',
              dataIndex: 'costDifference',
              key: 'costDifference',
              align: 'right',
              width: 120,
              render: (v) => {
                if (v === null || v === undefined) return '-';
                const num = Number(v);
                return <span style={{ color: num > 0 ? '#ff4d4f' : num < 0 ? '#52c41a' : '#8c8c8c' }}>{num >= 0 ? '+' : ''}₹{num.toFixed(2)}</span>;
              },
            },
            {
              title: 'Diff %',
              dataIndex: 'costDifferencePct',
              key: 'costDifferencePct',
              align: 'right',
              width: 110,
              render: (v) => {
                if (v === null || v === undefined) return '-';
                const num = Number(v);
                return <span style={{ color: num > 0 ? '#ff4d4f' : num < 0 ? '#52c41a' : '#8c8c8c' }}>{num >= 0 ? '+' : ''}{num.toFixed(2)}%</span>;
              },
            },
            {
              title: 'Coverage',
              key: 'coverage',
              width: 140,
              render: (_, r) => (
                <Space size={4}>
                  <Tag color={r.hasPo ? 'blue' : 'default'}>PO: {r.po?.length || 0}</Tag>
                  <Tag color={r.hasDf ? 'purple' : 'default'}>DF: {r.df?.length || 0}</Tag>
                </Space>
              ),
            },
          ]}
        />
      </Modal>
    </div>
  );
}

export default PoDfCostPage;
