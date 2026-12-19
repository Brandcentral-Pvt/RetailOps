import React, { useState } from 'react';
import { Alert, Button, Modal, Result, Select, Space, Statistic, Steps, Table, Tabs, Tag, Typography, Upload, message } from 'antd';
import { InboxOutlined } from '@ant-design/icons';
import { cancelUploadPreview } from '../services/saleCostMarginApi';
import styles from '../pages/SaleCostMarginPages.module.css';

const { Text, Paragraph } = Typography;

const ISSUE_COLUMNS = [
  { title: 'Row', dataIndex: 'row', width: 70 },
  { title: 'Column', dataIndex: 'field', width: 170 },
  { title: 'Problem', dataIndex: 'message' },
];

const withKeys = rows => (rows || []).map((row, index) => ({ ...row, key: index }));

/** `columns` maps the importer's field names to the header text used in the uploaded sheet. */
function IssueTable({ issues, total, columns = {} }) {
  const rows = withKeys(issues).map(issue => ({ ...issue, field: columns[issue.field] || issue.field }));
  return (
    <>
      <Table size="small" columns={ISSUE_COLUMNS} dataSource={rows} pagination={{ pageSize: 8, hideOnSinglePage: true, showSizeChanger: false }} />
      {total > issues.length && <Text type="secondary">Showing the first {issues.length} of {total}.</Text>}
    </>
  );
}

/**
 * Two-step upload: validate the sheet (nothing is saved), review the result,
 * then confirm to import the valid rows.
 *
 * Props:
 *  - onPreview(file, options) -> preview response
 *  - onConfirm(batchId) -> import result
 *  - sampleColumns: antd columns for the valid-row sample
 *  - summaryItems(preview) / resultItems(result): [{ label, value }]
 *  - codeTypeOptions: when given, a selector whose value is passed as options.codeType
 */
export function UploadWizard({
  open, title, hint, expectedColumns, sampleColumns, summaryItems, resultItems, codeTypeOptions,
  onPreview, onConfirm, onClose, onImported,
}) {
  const [step, setStep] = useState(0);
  const [file, setFile] = useState(null);
  const [codeType, setCodeType] = useState(codeTypeOptions?.[0]?.value);
  const [response, setResponse] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const preview = response?.preview;

  const reset = () => {
    setStep(0); setFile(null); setResponse(null); setResult(null); setError(null); setBusy(false);
    setCodeType(codeTypeOptions?.[0]?.value);
  };

  const discardPreview = () => {
    // A validated but unconfirmed upload holds the parsed sheet on the server.
    if (response?.batchId && !result) cancelUploadPreview(response.batchId).catch(() => {});
  };

  const close = () => {
    if (busy) return;
    discardPreview();
    reset();
    onClose();
  };

  const validate = async () => {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      setResponse(await onPreview(file, { codeType }));
      setStep(1);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    setBusy(true); setError(null);
    try {
      const imported = await onConfirm(response.batchId);
      setResult(imported);
      setStep(2);
      message.success(`${imported.processed} rows imported`);
      onImported?.(imported);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const back = () => {
    discardPreview();
    setResponse(null); setError(null); setStep(0);
  };

  const footer = [
    step === 1 && <Button key="back" onClick={back} disabled={busy}>Choose another file</Button>,
    step < 2 && <Button key="cancel" onClick={close} disabled={busy}>Cancel</Button>,
    step === 0 && <Button key="validate" type="primary" onClick={validate} loading={busy} disabled={!file}>Validate file</Button>,
    step === 1 && (
      <Button key="confirm" type="primary" onClick={confirm} loading={busy} disabled={!preview?.validRows}>
        Import {preview?.validRows || 0} valid rows
      </Button>
    ),
    step === 2 && <Button key="done" type="primary" onClick={close}>Done</Button>,
  ].filter(Boolean);

  return (
    <Modal open={open} title={title} width={960} onCancel={close} footer={footer} maskClosable={false} destroyOnHidden>
      <Steps
        size="small"
        current={step}
        className={styles.wizardSteps}
        items={[{ title: 'Choose file' }, { title: 'Review validation' }, { title: 'Imported' }]}
      />
      {error && <Alert type="error" showIcon title={error} className={styles.block} />}

      {step === 0 && (
        <Space orientation="vertical" size="middle" className={styles.fullWidth}>
          {codeTypeOptions && (
            <div>
              <Text strong>PO or DF</Text>
              <Paragraph type="secondary" className={styles.tightParagraph}>
                A vendor code registered for both PO and DF cannot be detected automatically; choose the type for such files.
              </Paragraph>
              <Select value={codeType} onChange={setCodeType} options={codeTypeOptions} className={styles.selectWide} />
            </div>
          )}
          <Upload.Dragger
            accept=".xlsx,.xls,.csv"
            multiple={false}
            maxCount={1}
            fileList={file ? [{ uid: 'selected', name: file.name, status: 'done' }] : []}
            beforeUpload={selected => { setFile(selected); setError(null); return false; }}
            onRemove={() => setFile(null)}
          >
            <p className="ant-upload-drag-icon"><InboxOutlined /></p>
            <p className="ant-upload-text">Click or drag the sheet here</p>
            <p className="ant-upload-hint">{hint}</p>
          </Upload.Dragger>
          <Alert
            type="info"
            title="Columns"
            description={(
              <>
                <div><Text strong>Required: </Text>{expectedColumns.required.join(', ')}</div>
                <div><Text strong>Also read: </Text>{expectedColumns.optional.join(', ')}</div>
                <div>Any other column is kept with the row but not used.</div>
              </>
            )}
          />
        </Space>
      )}

      {step === 1 && preview && (
        <Space orientation="vertical" size="middle" className={styles.fullWidth}>
          <Text type="secondary">
            {response.fileName} · sheet “{response.sheetName}” · headers found on row {response.headerRowNumber}. Nothing has been saved yet.
          </Text>
          <div className={styles.statRow}>
            {summaryItems(preview).map(item => <Statistic key={item.label} title={item.label} value={item.value ?? 0} />)}
          </div>
          {preview.validRows === 0 && <Alert type="error" showIcon title="No row in this file can be imported. Fix the errors below and upload it again." />}
          {preview.validRows > 0 && preview.invalidRows > 0 && (
            <Alert type="warning" showIcon title={`${preview.invalidRows} row(s) have errors and will be skipped. The other ${preview.validRows} can be imported.`} />
          )}
          <Tabs
            size="small"
            defaultActiveKey={preview.errorCount > 0 ? 'errors' : 'sample'}
            items={[
              {
                key: 'errors',
                label: <>Errors <Tag color={preview.errorCount ? 'error' : 'default'}>{preview.errorCount}</Tag></>,
                children: <IssueTable issues={preview.errors} total={preview.errorCount} columns={response.mappedColumns} />,
              },
              {
                key: 'warnings',
                label: <>Warnings <Tag color={preview.warningCount ? 'warning' : 'default'}>{preview.warningCount}</Tag></>,
                children: <IssueTable issues={preview.warnings} total={preview.warningCount} columns={response.mappedColumns} />,
              },
              {
                key: 'sample',
                label: 'Valid rows (sample)',
                children: (
                  <Table size="small" rowKey="rowNumber" columns={sampleColumns} dataSource={preview.sampleValidRows} pagination={false} scroll={{ x: 'max-content', y: 280 }} />
                ),
              },
            ]}
          />
          {response.unmappedHeaders?.length > 0 && (
            <Text type="secondary">Columns kept but not used: {response.unmappedHeaders.join(', ')}</Text>
          )}
        </Space>
      )}

      {step === 2 && result && (
        <Result
          status="success"
          title={`${result.processed} rows imported`}
          subTitle={result.skipped > 0 ? `${result.skipped} row(s) were skipped (errors or duplicates within the file).` : undefined}
          extra={(
            <div className={styles.statRow}>
              {resultItems(result).map(item => <Statistic key={item.label} title={item.label} value={item.value ?? 0} />)}
            </div>
          )}
        />
      )}
    </Modal>
  );
}

export default UploadWizard;
