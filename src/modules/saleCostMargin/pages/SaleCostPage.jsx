import React, { useState, useCallback } from 'react';
import {
  Table,
  Button,
  Input,
  Modal,
  message,
  Space,
  Select,
  Tooltip,
  Pagination,
  Card,
  Steps,
  Progress,
  Alert,
  Popconfirm,
  Descriptions,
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
} from '@ant-design/icons';
import { useSaleCostData } from '../hooks/useSaleCostData';
import { SALE_COST_SHEET_COLUMNS, PAGE_SIZES } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const formatCurrency = (value) =>
  value !== null && value !== undefined && value !== '' ? `₹${Number(value).toFixed(2)}` : '-';

const formatPercent = (value) =>
  value !== null && value !== undefined && value !== '' ? `${Number(value).toFixed(2)}%` : '-';

export function SaleCostPage() {
  const {
    saleCostData,
    loading,
    error,
    pagination,
    filters,
    importing,
    importProgress,
    batches,
    fetchSaleCostData,
    removeSaleCostData,
    previewUpload,
    confirmImport,
    fetchBatches,
    downloadExport,
    clearPreview,
    updateFilters,
    updatePagination,
  } = useSaleCostData();

  const [wizardVisible, setWizardVisible] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [importFile, setImportFile] = useState(null);
  const [previewData, setPreviewData] = useState(null);
  const [importErrors, setImportErrors] = useState([]);
  const [searchInput, setSearchInput] = useState(filters.search);
  const [detailRecord, setDetailRecord] = useState(null);

  const columns = [
    {
      title: 'Master SKU',
      dataIndex: 'MasterSku',
      key: 'MasterSku',
      width: 150,
      sorter: true,
      ellipsis: true,
      render: (value) => (
        <Tooltip title={value || ''}>
          <strong>{value || '-'}</strong>
        </Tooltip>
      ),
    },
    {
      title: 'ASIN',
      dataIndex: 'AsinCode',
      key: 'AsinCode',
      width: 130,
      sorter: true,
      ellipsis: true,
      render: (v) => v || '-',
    },
    {
      title: 'MRP Price',
      dataIndex: 'MrpPrice',
      key: 'MrpPrice',
      width: 105,
      sorter: true,
      align: 'right',
      render: formatCurrency,
    },
    {
      title: 'Channel Price',
      dataIndex: 'ChannelPrice',
      key: 'ChannelPrice',
      width: 115,
      sorter: true,
      align: 'right',
      render: formatCurrency,
    },
    {
      title: 'Purchase Margin %',
      dataIndex: 'PurchaseMarginPct',
      key: 'PurchaseMarginPct',
      width: 130,
      sorter: true,
      align: 'right',
      render: formatPercent,
    },
    {
      title: 'Purchase Cost',
      dataIndex: 'PurchaseCost',
      key: 'PurchaseCost',
      width: 115,
      sorter: true,
      align: 'right',
      render: formatCurrency,
    },
    {
      title: 'Purchase Tax %',
      dataIndex: 'PurchaseTaxPct',
      key: 'PurchaseTaxPct',
      width: 115,
      sorter: true,
      align: 'right',
      render: formatPercent,
    },
    {
      title: 'Final Purchase Cost',
      dataIndex: 'FinalPurchaseCost',
      key: 'FinalPurchaseCost',
      width: 140,
      sorter: true,
      align: 'right',
      render: formatCurrency,
    },
    {
      title: 'Sale Margin %',
      dataIndex: 'SaleMarginPct',
      key: 'SaleMarginPct',
      width: 115,
      sorter: true,
      align: 'right',
      render: formatPercent,
    },
    {
      title: 'Sale Cost',
      dataIndex: 'SaleCost',
      key: 'SaleCost',
      width: 105,
      sorter: true,
      align: 'right',
      render: formatCurrency,
    },
    {
      title: 'Sale Tax %',
      dataIndex: 'SaleTaxPct',
      key: 'SaleTaxPct',
      width: 100,
      sorter: true,
      align: 'right',
      render: formatPercent,
    },
    {
      title: 'Final Sale Cost',
      dataIndex: 'FinalSaleCost',
      key: 'FinalSaleCost',
      width: 125,
      sorter: true,
      align: 'right',
      render: formatCurrency,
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
          <Tooltip title="View Details">
            <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => setDetailRecord(record)} />
          </Tooltip>
          <Popconfirm
            title="Delete this Sale Cost record?"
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

  const handleBatchChange = useCallback(
    (value) => {
      updateFilters({ batchId: value || '' });
    },
    [updateFilters]
  );

  const handleDelete = async (record) => {
    try {
      await removeSaleCostData(record.Id);
      message.success('Sale Cost record deleted successfully');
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
      const data = await previewUpload(importFile);
      setPreviewData(data);
      const errs = Array.isArray(data?.errors) ? data.errors : [];
      setImportErrors(errs);
      setWizardStep(1);
      if (errs.length > 0) {
        message.warning(`Preview generated with ${errs.length} validation notice(s)`);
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
      const result = await confirmImport(importFile, previewData.batchId);
      message.success(
        `Imported Sale Cost data: ${result?.created || 0} created, ${result?.updated || 0} updated`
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
    fetchSaleCostData();
    fetchBatches();
    message.success('Data refreshed');
  };

  const previewRows = previewData?.sampleValidRows || previewData?.preview || [];
  const previewColumns = previewRows.length
    ? Object.keys(previewRows[0])
        .filter((k) => k !== 'dimensions')
        .map((key) => ({
          title: key,
          dataIndex: key,
          key,
          width: 135,
          ellipsis: true,
          render: (val) => (val === null || val === undefined || val === '' ? '-' : String(val)),
        }))
    : [];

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

      {error && (
        <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} closable />
      )}

      <Card className={styles.filterCard} variant="borderless">
        <div className={styles.filterRow}>
          <div className={styles.filterItem} style={{ flex: '0 0 320px' }}>
            <Input.Search
              placeholder="Search Master SKU, ASIN, Seller..."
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
          <div className={styles.filterItem} style={{ flex: '0 0 260px' }}>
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
          dataSource={saleCostData}
          rowKey="Id"
          loading={loading}
          pagination={false}
          onChange={handleTableChange}
          scroll={{ x: 1850 }}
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
        title="Upload Sale Cost Sheet"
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
            disabled={wizardStep === 0 ? !importFile : (wizardStep === 2 && !previewData?.validRows)}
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
            { title: 'Upload File', description: 'Select Excel or CSV' },
            { title: 'Preview & Validate', description: 'Review rows and errors' },
            { title: 'Confirm Import', description: 'Save to database' },
          ]}
        />

        <div className={styles.wizardStep}>
          {wizardStep === 0 && (
            <div>
              <div className={styles.stepTitle}>Step 1: Upload File</div>
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileChange}
                style={{ display: 'none' }}
                id="sale-cost-import"
                disabled={importing}
              />
              <label htmlFor="sale-cost-import" className={styles.dropzoneLabel}>
                <UploadOutlined style={{ fontSize: 32, color: '#1890ff', marginBottom: 12 }} />
                <p>Click to select Sale Cost Excel/CSV file</p>
                <p className={styles.dropzoneHint}>Supports .xlsx, .xls, .csv formats. Headers expected in row 1.</p>
              </label>
              {importFile && (
                <div className={styles.selectedFile}>
                  <FileExcelOutlined /> {importFile.name} ({(importFile.size / 1024).toFixed(1)} KB)
                </div>
              )}

              <Alert
                message="Expected Columns"
                type="info"
                showIcon
                style={{ marginTop: 16 }}
                description={
                  <ul style={{ margin: 0, paddingLeft: 20, columns: 2 }}>
                    {Object.entries(SALE_COST_SHEET_COLUMNS).map(([key, label]) => (
                      <li key={key}>
                        <strong>{label}</strong>
                      </li>
                    ))}
                  </ul>
                }
              />
            </div>
          )}

          {wizardStep === 1 && (
            <div>
              <div className={styles.stepTitle}>Step 2: Preview & Validate</div>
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
                      <div className={styles.summaryCardValue}>
                        {previewData.newMasterSkus ?? previewData.masterSkusToCreate?.length ?? 0}
                      </div>
                      <div className={styles.summaryCardLabel}>New Master SKUs</div>
                    </div>
                  </div>

                  {importErrors.length > 0 && (
                    <Alert
                      message={`Found ${importErrors.length} validation notice(s)`}
                      type="warning"
                      showIcon
                      style={{ marginBottom: 16 }}
                      description={
                        <div style={{ maxHeight: 180, overflow: 'auto' }}>
                          {importErrors.slice(0, 50).map((err, idx) => (
                            <div
                              key={idx}
                              style={{
                                fontSize: 12,
                                color: err.severity === 'warning' ? '#ad6800' : '#cf1322',
                                marginBottom: 4,
                              }}
                            >
                              Row {err.row} ({err.field}): {err.message}
                            </div>
                          ))}
                          {importErrors.length > 50 && (
                            <div style={{ fontSize: 12, color: '#8c8c8c' }}>
                              ... and {importErrors.length - 50} more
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
                      rowKey={(record) => `${record.rowNumber}-${record.masterSku}`}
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
              <div className={styles.stepTitle}>Step 3: Confirm Import</div>
              <Alert
                message="Ready to Import"
                description="Click 'Confirm Import' to save all validated rows to the database. Rows with missing required fields or unknown ASINs will be skipped."
                type="info"
                showIcon
                style={{ marginBottom: 16 }}
              />
              {previewData && (
                <div className={styles.summaryCards}>
                  <div className={styles.summaryCard}>
                    <div className={styles.summaryCardValue}>{previewData.totalRows || 0}</div>
                    <div className={styles.summaryCardLabel}>Total Rows</div>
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
        title={`Sale Cost Details: ${detailRecord?.MasterSku || ''}`}
        open={Boolean(detailRecord)}
        onCancel={() => setDetailRecord(null)}
        footer={<Button onClick={() => setDetailRecord(null)}>Close</Button>}
        width={760}
        destroyOnHidden
      >
        {detailRecord && (
          <Descriptions bordered column={2} size="small">
            <Descriptions.Item label="Master SKU">{detailRecord.MasterSku || '-'}</Descriptions.Item>
            <Descriptions.Item label="ASIN">{detailRecord.AsinCode || '-'}</Descriptions.Item>
            <Descriptions.Item label="Seller">{detailRecord.SellerName || '-'}</Descriptions.Item>
            <Descriptions.Item label="Seller SKU">{detailRecord.SellerSku || '-'}</Descriptions.Item>
            <Descriptions.Item label="MRP Price">{formatCurrency(detailRecord.MrpPrice)}</Descriptions.Item>
            <Descriptions.Item label="Channel Price (ASP)">{formatCurrency(detailRecord.ChannelPrice)}</Descriptions.Item>
            <Descriptions.Item label="Purchase Margin %">{formatPercent(detailRecord.PurchaseMarginPct)}</Descriptions.Item>
            <Descriptions.Item label="Purchase Cost">{formatCurrency(detailRecord.PurchaseCost)}</Descriptions.Item>
            <Descriptions.Item label="Purchase Tax %">{formatPercent(detailRecord.PurchaseTaxPct)}</Descriptions.Item>
            <Descriptions.Item label="Purchase Tax Amt">{formatCurrency(detailRecord.PurchaseTaxAmt)}</Descriptions.Item>
            <Descriptions.Item label="Final Purchase Cost">{formatCurrency(detailRecord.FinalPurchaseCost)}</Descriptions.Item>
            <Descriptions.Item label="Sale Margin %">{formatPercent(detailRecord.SaleMarginPct)}</Descriptions.Item>
            <Descriptions.Item label="Sale Cost">{formatCurrency(detailRecord.SaleCost)}</Descriptions.Item>
            <Descriptions.Item label="Sale Tax %">{formatPercent(detailRecord.SaleTaxPct)}</Descriptions.Item>
            <Descriptions.Item label="Sale Tax Amt">{formatCurrency(detailRecord.SaleTaxAmt)}</Descriptions.Item>
            <Descriptions.Item label="Final Sale Cost">{formatCurrency(detailRecord.FinalSaleCost)}</Descriptions.Item>
            <Descriptions.Item label="Batch">{detailRecord.BatchFileName || detailRecord.UploadBatchId || '-'}</Descriptions.Item>
            <Descriptions.Item label="Created At">
              {detailRecord.CreatedAt ? new Date(detailRecord.CreatedAt).toLocaleString() : '-'}
            </Descriptions.Item>
          </Descriptions>
        )}
      </Modal>
    </div>
  );
}

export default SaleCostPage;
