import React, { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Steps,
  Table,
  Tag,
  Tooltip,
  Typography,
  Upload,
  message,
} from 'antd';
import {
  CheckCircleOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  EyeOutlined,
  InboxOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { useAuth } from '../../../contexts/AuthContext';
import { useRemoteData } from '../hooks/useRemoteData';
import { useMarginRules } from '../hooks/useMarginRules';
import { listSellersWithCodes } from '../services/saleCostMarginApi';
import { PageHeader } from '../components/PageHeader';
import { formatDateTime, formatMoney, formatPercent } from '../components/formatters';
import {
  MARGIN_METRICS,
  MARGIN_METRIC_OPTIONS,
  MARGIN_RULE_TYPES,
  MARGIN_RULE_TYPE_COLORS,
  MARGIN_RULE_TYPE_OPTIONS,
  MARGIN_STAGES,
  MARGIN_STATUS_COLORS,
  MARGIN_STATUS_OPTIONS,
  MARGIN_TEMPLATE_COLUMNS,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '../constants';
import styles from './SaleCostMarginPages.module.css';

const loadSellers = (_query, options) => listSellersWithCodes(options);

let slabUidCounter = 0;
const nextUid = () => `slab-${++slabUidCounter}`;

const emptySlab = (fromPrice = 0) => ({
  uid: nextUid(),
  fromPrice,
  toPrice: null,
  metricType: MARGIN_METRICS.RUPEE,
  marginValue: null,
});

const hydrateSlabs = slabs =>
  Array.isArray(slabs) && slabs.length > 0
    ? slabs.map(s => ({
        uid: s.id || nextUid(),
        fromPrice: Number(s.fromPrice),
        toPrice: Number(s.toPrice),
        metricType: s.metricType === MARGIN_METRICS.PERCENT ? MARGIN_METRICS.PERCENT : MARGIN_METRICS.RUPEE,
        marginValue: Number(s.marginValue),
      }))
    : [emptySlab(0)];

const formatMetricValue = (metricType, value) =>
  metricType === MARGIN_METRICS.PERCENT ? formatPercent(value) : formatMoney(value);

const formatRangeLabel = slab =>
  `${Number(slab.fromPrice)}–${Number(slab.toPrice)}: ${formatMetricValue(slab.metricType, slab.marginValue)}`;

function validateLocalSlabs(slabs, label) {
  if (!slabs.length) return `Add at least one price range for ${label}.`;
  const normalized = [];
  for (let i = 0; i < slabs.length; i++) {
    const row = slabs[i];
    if (row.fromPrice === null || row.fromPrice === undefined || row.fromPrice < 0) {
      return `${label} range #${i + 1}: enter a valid "From" price (>= 0).`;
    }
    if (row.toPrice === null || row.toPrice === undefined || row.toPrice < row.fromPrice) {
      return `${label} range #${i + 1}: "To" price must be greater than or equal to "From" price.`;
    }
    if (row.marginValue === null || row.marginValue === undefined || row.marginValue < 0) {
      return `${label} range #${i + 1}: enter a margin value (>= 0).`;
    }
    normalized.push({ fromPrice: Number(row.fromPrice), toPrice: Number(row.toPrice) });
  }
  normalized.sort((a, b) => a.fromPrice - b.fromPrice || a.toPrice - b.toPrice);
  for (let i = 1; i < normalized.length; i++) {
    if (normalized[i].fromPrice <= normalized[i - 1].toPrice) {
      return `${label}: price ranges ${normalized[i - 1].fromPrice}–${normalized[i - 1].toPrice} and ${normalized[i].fromPrice}–${normalized[i].toPrice} overlap.`;
    }
  }
  return null;
}

const toPayloadSlabs = slabs =>
  slabs.map(s => ({
    fromPrice: Number(s.fromPrice),
    toPrice: Number(s.toPrice),
    metricType: s.metricType,
    marginValue: Number(s.marginValue),
  }));

function SlabEditor({ slabs, onChange, stageLabel, savedAt, disabled }) {
  const updateRow = (uid, patch) => {
    onChange(slabs.map(row => (row.uid === uid ? { ...row, ...patch } : row)));
  };

  const addRow = () => {
    const maxTo = slabs.reduce((max, row) => {
      const val = Number(row.toPrice);
      return Number.isFinite(val) && val > max ? val : max;
    }, -1);
    onChange([...slabs, emptySlab(maxTo >= 0 ? Math.floor(maxTo) + 1 : 0)]);
  };

  const removeRow = uid => {
    if (slabs.length === 1) {
      onChange([emptySlab(0)]);
      return;
    }
    onChange(slabs.filter(row => row.uid !== uid));
  };

  return (
    <div>
      <div className={styles.slabStageBanner}>
        <div>
          <Typography.Text strong>{stageLabel}</Typography.Text>
          <br />
          <Typography.Text type="secondary">
            Define price ranges (From – To) and choose either ₹ Rupee or % Percent per range (not both together).
          </Typography.Text>
        </div>
        {savedAt && <Tag color="green">Saved {formatDateTime(savedAt)}</Tag>}
      </div>

      <div className={styles.slabList}>
        <div className={styles.slabHeaderRow}>
          <span>From Price (₹)</span>
          <span>To Price (₹)</span>
          <span>Metric</span>
          <span>Margin Value</span>
          <span />
        </div>
        {slabs.map(row => (
          <div key={row.uid} className={styles.slabRow}>
            <InputNumber
              min={0}
              precision={2}
              placeholder="From"
              value={row.fromPrice}
              onChange={val => updateRow(row.uid, { fromPrice: val })}
              disabled={disabled}
              className={styles.fullWidth}
            />
            <InputNumber
              min={0}
              precision={2}
              placeholder="To"
              value={row.toPrice}
              onChange={val => updateRow(row.uid, { toPrice: val })}
              disabled={disabled}
              className={styles.fullWidth}
            />
            <Segmented
              block
              options={MARGIN_METRIC_OPTIONS}
              value={row.metricType}
              onChange={metricType => updateRow(row.uid, { metricType })}
              disabled={disabled}
            />
            <InputNumber
              min={0}
              max={row.metricType === MARGIN_METRICS.PERCENT ? 9999.9999 : undefined}
              precision={row.metricType === MARGIN_METRICS.PERCENT ? 2 : 2}
              prefix={row.metricType === MARGIN_METRICS.RUPEE ? '₹' : undefined}
              suffix={row.metricType === MARGIN_METRICS.PERCENT ? '%' : undefined}
              placeholder={row.metricType === MARGIN_METRICS.PERCENT ? 'e.g. 12' : 'e.g. 50'}
              value={row.marginValue}
              onChange={val => updateRow(row.uid, { marginValue: val })}
              disabled={disabled}
              className={styles.fullWidth}
            />
            <Tooltip title="Remove range">
              <Button
                type="text"
                danger
                icon={<DeleteOutlined />}
                disabled={disabled}
                onClick={() => removeRow(row.uid)}
              />
            </Tooltip>
          </div>
        ))}
      </div>

      <Button
        type="dashed"
        icon={<PlusOutlined />}
        onClick={addRow}
        disabled={disabled}
        style={{ marginTop: 12 }}
        block
      >
        Add Range
      </Button>
    </div>
  );
}

function MarginWizardModal({ open, initialRule, sellerOptions, existingRules, onOpenExisting, onSaveStage, onSaveTp, onSubmitFinal, onClose }) {
  const [ruleId, setRuleId] = useState(initialRule?.id || null);
  const [sellerId, setSellerId] = useState(initialRule?.sellerId || null);
  const [ruleType, setRuleType] = useState(
    initialRule?.ruleType === MARGIN_RULE_TYPES.TP ? MARGIN_RULE_TYPES.TP : MARGIN_RULE_TYPES.MANUAL
  );
  const [step, setStep] = useState(() =>
    initialRule?.purchaseSavedAt && !initialRule?.saleSavedAt ? 1 : 0
  );
  const [purchaseSlabs, setPurchaseSlabs] = useState(() => hydrateSlabs(initialRule?.purchaseSlabs));
  const [saleSlabs, setSaleSlabs] = useState(() => hydrateSlabs(initialRule?.saleSlabs));
  const [purchaseSavedAt, setPurchaseSavedAt] = useState(initialRule?.purchaseSavedAt || null);
  const [saleSavedAt, setSaleSavedAt] = useState(initialRule?.saleSavedAt || null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const isTpMode = ruleType === MARGIN_RULE_TYPES.TP;
  const isPurchaseStage = step === 0;
  const existingForSeller = !ruleId && sellerId
    ? (existingRules || []).find(r => r.sellerId === sellerId) || null
    : null;

  const handleSaveTp = async () => {
    setError(null);
    if (!ruleId && !sellerId) {
      setError('Select a seller before saving TP mode.');
      return;
    }
    setBusy(true);
    try {
      const saved = await onSaveTp({
        id: ruleId || undefined,
        sellerId: ruleId ? undefined : sellerId,
      });
      setRuleId(saved.id);
      setSellerId(saved.sellerId);
      setPurchaseSavedAt(saved.purchaseSavedAt);
      if (Array.isArray(saved.saleSlabs) && saved.saleSlabs.length > 0) {
        setSaleSlabs(hydrateSlabs(saved.saleSlabs));
      }
      setSaleSavedAt(saved.saleSavedAt || null);
      message.success('Purchase margin set to TP (auto from cost sheet)');
      setStep(1);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const savePurchaseProgress = async () => {
    setError(null);
    if (!ruleId && !sellerId) {
      setError('Select a seller before saving purchase margin.');
      return;
    }
    const validationError = validateLocalSlabs(purchaseSlabs, 'Purchase margin');
    if (validationError) {
      setError(validationError);
      return;
    }

    setBusy(true);
    try {
      const saved = await onSaveStage({
        id: ruleId || undefined,
        sellerId: ruleId ? undefined : sellerId,
        stage: MARGIN_STAGES.PURCHASE,
        slabs: toPayloadSlabs(purchaseSlabs),
      });
      setRuleId(saved.id);
      setSellerId(saved.sellerId);
      setPurchaseSlabs(hydrateSlabs(saved.purchaseSlabs));
      setPurchaseSavedAt(saved.purchaseSavedAt);
      message.success('Purchase margin progress saved');
      setStep(1);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const saveSaleProgress = async () => {
    setError(null);
    if (!ruleId) {
      setError('Save Purchase margin first before saving Sale margin.');
      return;
    }
    const validationError = validateLocalSlabs(saleSlabs, 'Sale margin');
    if (validationError) {
      setError(validationError);
      return;
    }

    setBusy(true);
    try {
      const saved = await onSaveStage({
        id: ruleId,
        stage: MARGIN_STAGES.SALE,
        slabs: toPayloadSlabs(saleSlabs),
      });
      setSaleSlabs(hydrateSlabs(saved.saleSlabs));
      setSaleSavedAt(saved.saleSavedAt);
      message.success('Sale margin progress saved');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleFinalSubmit = async () => {
    setError(null);
    if (!ruleId) {
      setError('Save Purchase margin first.');
      return;
    }
    if (!isTpMode) {
      const purchaseError = validateLocalSlabs(purchaseSlabs, 'Purchase margin');
      if (purchaseError) {
        setStep(0);
        setError(purchaseError);
        return;
      }
    }
    const saleError = validateLocalSlabs(saleSlabs, 'Sale margin');
    if (saleError) {
      setError(saleError);
      return;
    }

    setBusy(true);
    try {
      const payload = isTpMode
        ? { saleSlabs: toPayloadSlabs(saleSlabs) }
        : {
            purchaseSlabs: toPayloadSlabs(purchaseSlabs),
            saleSlabs: toPayloadSlabs(saleSlabs),
          };
      await onSubmitFinal(ruleId, payload);
      message.success('Margin record submitted');
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const footer = isPurchaseStage
    ? [
        <Button key="cancel" onClick={onClose} disabled={busy}>Cancel</Button>,
        <Button
          key="save-purchase"
          type="primary"
          icon={<SaveOutlined />}
          loading={busy}
          onClick={isTpMode ? handleSaveTp : savePurchaseProgress}
        >
          Save & Next (Sale Margin)
        </Button>,
      ]
    : [
        <Button key="cancel" onClick={onClose} disabled={busy}>Close</Button>,
        <Button key="back" onClick={() => { setError(null); setStep(0); }} disabled={busy}>Back</Button>,
        <Button key="save-sale" icon={<SaveOutlined />} loading={busy} onClick={saveSaleProgress}>
          Save Progress
        </Button>,
        <Button key="submit" type="primary" icon={<CheckCircleOutlined />} loading={busy} onClick={handleFinalSubmit}>
          Final Submit
        </Button>,
      ];

  return (
    <Modal
      open={open}
      title={initialRule?.id ? `Edit Margin — ${initialRule.sellerName}` : 'Add Margin (Manual)'}
      width={780}
      onCancel={busy ? undefined : onClose}
      footer={footer}
      maskClosable={false}
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" className={styles.fullWidth}>
        <div>
          <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
            Seller
          </Typography.Text>
          <Select
            showSearch
            optionFilterProp="label"
            placeholder="Select seller"
            options={sellerOptions}
            value={sellerId || undefined}
            onChange={value => { setSellerId(value); setError(null); }}
            disabled={Boolean(ruleId) || busy}
            className={styles.fullWidth}
          />
          {ruleId && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Draft ID: {ruleId} — progress is saved after each step.
            </Typography.Text>
          )}
          {existingForSeller && (
            <Alert
              type="info"
              showIcon
              style={{ marginTop: 8 }}
              title={`This seller already has a ${existingForSeller.status === 'SUBMITTED' ? 'submitted' : 'draft'} margin record.`}
              action={
                <Button size="small" type="link" onClick={() => onOpenExisting(existingForSeller)}>
                  Open existing
                </Button>
              }
            />
          )}
        </div>

        <Steps
          current={step}
          size="small"
          onChange={nextStep => {
            if (busy) return;
            if (nextStep === 1 && !ruleId) {
              setError('Save Purchase margin progress first to continue to Sale margin.');
              return;
            }
            setError(null);
            setStep(nextStep);
          }}
          items={[
            {
              title: 'Purchase Margin',
              description: purchaseSavedAt ? (isTpMode ? 'TP saved' : 'Saved') : (isTpMode ? 'TP mode' : 'Price ranges'),
            },
            {
              title: 'Sale Margin',
              description: saleSavedAt ? 'Saved' : 'Price ranges & submit',
            },
          ]}
        />

        {error && <Alert type="error" showIcon title={error} />}

        {isPurchaseStage ? (
          <Space orientation="vertical" size="middle" className={styles.fullWidth}>
            <div>
              <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
                Purchase Margin Mode
              </Typography.Text>
              <Segmented
                block
                options={MARGIN_RULE_TYPE_OPTIONS}
                value={ruleType}
                onChange={value => { setRuleType(value); setError(null); }}
                disabled={busy}
              />
            </div>

            {isTpMode ? (
              <Alert
                type="info"
                showIcon
                title="TP (Auto from uploaded cost sheet — Purchase Margin only)"
                description="No manual purchase slabs are needed for this seller. Whenever a cost sheet is uploaded, any ASIN linked to this seller automatically uses Purchase Margin(%) from the uploaded sheet. Sale Margin in Step 2 still uses manual price ranges."
              />
            ) : (
              <SlabEditor
                slabs={purchaseSlabs}
                onChange={setPurchaseSlabs}
                stageLabel="Step 1: Purchase Margin"
                savedAt={purchaseSavedAt}
                disabled={busy}
              />
            )}
          </Space>
        ) : (
          <SlabEditor
            slabs={saleSlabs}
            onChange={setSaleSlabs}
            stageLabel="Step 2: Sale Margin"
            savedAt={saleSavedAt}
            disabled={busy}
          />
        )}
      </Space>
    </Modal>
  );
}

function BulkMarginImportModal({ open, onClose, onImport, onDownloadTemplate }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const close = () => {
    if (busy) return;
    setFile(null);
    setResult(null);
    setError(null);
    onClose();
  };

  const handleTemplate = async () => {
    setDownloading(true);
    try {
      await onDownloadTemplate();
    } catch (err) {
      message.error(err.message);
    } finally {
      setDownloading(false);
    }
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await onImport(file));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Bulk Import Margins"
      width={680}
      onCancel={close}
      destroyOnHidden
      maskClosable={false}
      footer={result
        ? [<Button key="done" type="primary" onClick={close}>Done</Button>]
        : [
            <Button key="template" icon={<DownloadOutlined />} loading={downloading} onClick={handleTemplate} disabled={busy}>
              Download Template
            </Button>,
            <Button key="cancel" onClick={close} disabled={busy}>Cancel</Button>,
            <Button key="import" type="primary" loading={busy} disabled={!file} onClick={run}>
              Import
            </Button>,
          ]}
    >
      <Space orientation="vertical" size="middle" className={styles.fullWidth}>
        {error && <Alert type="error" showIcon title={error} />}
        {!result && (
          <>
            <Upload.Dragger
              accept=".xlsx,.xls,.csv"
              multiple={false}
              maxCount={1}
              fileList={file ? [{ uid: 'selected', name: file.name, status: 'done' }] : []}
              beforeUpload={selected => { setFile(selected); setError(null); return false; }}
              onRemove={() => setFile(null)}
            >
              <p className="ant-upload-drag-icon"><InboxOutlined /></p>
              <p className="ant-upload-text">Click or drag the margin template here</p>
              <p className="ant-upload-hint">Use one row per range. Metric must be either RUPEE or PERCENT (not both).</p>
            </Upload.Dragger>
            <Typography.Text type="secondary">
              Required columns: {MARGIN_TEMPLATE_COLUMNS.required.join(', ')}.
            </Typography.Text>
          </>
        )}
        {result && (
          <>
            <Alert
              type={result.errors?.length ? 'warning' : 'success'}
              showIcon
              title={`${result.created} created, ${result.updated} updated, ${result.slabsSaved || 0} ranges saved, ${result.skipped} blank skipped, ${result.errors?.length || 0} with errors`}
            />
            {result.errors?.length > 0 && (
              <Table
                size="small"
                rowKey={(r, i) => `${r.row}-${i}`}
                pagination={{ pageSize: 8, hideOnSinglePage: true }}
                columns={[
                  { title: 'Row', dataIndex: 'row', width: 70 },
                  { title: 'Problem', dataIndex: 'message' },
                ]}
                dataSource={result.errors}
              />
            )}
          </>
        )}
      </Space>
    </Modal>
  );
}

const VIEW_SLAB_COLUMNS = [
  { title: 'From Price', dataIndex: 'fromPrice', align: 'right', render: v => formatMoney(v) },
  { title: 'To Price', dataIndex: 'toPrice', align: 'right', render: v => formatMoney(v) },
  {
    title: 'Metric',
    dataIndex: 'metricType',
    width: 100,
    render: v => <Tag color={v === MARGIN_METRICS.PERCENT ? 'blue' : 'purple'}>{v === MARGIN_METRICS.PERCENT ? '% Percent' : '₹ Rupee'}</Tag>,
  },
  {
    title: 'Value',
    dataIndex: 'marginValue',
    align: 'right',
    render: (v, row) => formatMetricValue(row.metricType, v),
  },
];

function ViewMarginModal({ record, onClose }) {
  return (
    <Modal
      open={Boolean(record)}
      title={`Margin Details — ${record?.sellerName || ''}`}
      width={780}
      onCancel={onClose}
      footer={<Button onClick={onClose}>Close</Button>}
      destroyOnHidden
    >
      {record && (
        <Space orientation="vertical" size="middle" className={styles.fullWidth}>
          <Descriptions bordered size="small" column={2}>
            <Descriptions.Item label="Seller">{record.sellerName}</Descriptions.Item>
            <Descriptions.Item label="Purchase Mode">
              <Tag color={MARGIN_RULE_TYPE_COLORS[record.ruleType] || 'default'}>
                {record.ruleType === MARGIN_RULE_TYPES.TP ? 'TP (From Cost Sheet)' : 'Manual'}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Status">
              <Tag color={MARGIN_STATUS_COLORS[record.status]}>
                {record.status === 'SUBMITTED' ? 'Submitted' : 'Draft'}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Submitted At">{formatDateTime(record.submittedAt)}</Descriptions.Item>
            <Descriptions.Item label="Purchase Saved">{formatDateTime(record.purchaseSavedAt)}</Descriptions.Item>
            <Descriptions.Item label="Sale Saved">{formatDateTime(record.saleSavedAt)}</Descriptions.Item>
            <Descriptions.Item label="Last Updated" span={2}>{formatDateTime(record.updatedAt)}</Descriptions.Item>
          </Descriptions>

          <div className={styles.costPair}>
            <div>
              <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
                {record.ruleType === MARGIN_RULE_TYPES.TP
                  ? 'Purchase Margin (TP)'
                  : `Purchase Margin (${record.purchaseSlabs?.length || 0} ranges)`}
              </Typography.Text>
              {record.ruleType === MARGIN_RULE_TYPES.TP ? (
                <Alert
                  type="info"
                  showIcon
                  title="TP — Auto from uploaded cost sheet"
                  description="Purchase Margin(%) is automatically taken from uploaded cost sheets for ASINs belonging to this seller."
                />
              ) : (
                <Table
                  size="small"
                  bordered
                  rowKey="id"
                  pagination={false}
                  columns={VIEW_SLAB_COLUMNS}
                  dataSource={record.purchaseSlabs || []}
                  locale={{ emptyText: 'No purchase margin ranges saved yet' }}
                />
              )}
            </div>
            <div>
              <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
                Sale Margin ({record.saleSlabs?.length || 0} ranges)
              </Typography.Text>
              <Table
                size="small"
                bordered
                rowKey="id"
                pagination={false}
                columns={VIEW_SLAB_COLUMNS}
                dataSource={record.saleSlabs || []}
                locale={{ emptyText: 'No sale margin ranges saved yet' }}
              />
            </div>
          </div>
        </Space>
      )}
    </Modal>
  );
}

const renderSlabChips = slabs => {
  if (!Array.isArray(slabs) || slabs.length === 0) {
    return <span className={styles.muted}>Not saved</span>;
  }
  const preview = slabs.slice(0, 3);
  const rest = slabs.length - preview.length;
  return (
    <div className={styles.slabSummaryChips}>
      {preview.map(slab => (
        <Tag key={slab.id || `${slab.fromPrice}-${slab.toPrice}`} color={slab.metricType === MARGIN_METRICS.PERCENT ? 'blue' : 'purple'}>
          {formatRangeLabel(slab)}
        </Tag>
      ))}
      {rest > 0 && <Tag>+{rest} more</Tag>}
    </div>
  );
};

export function MarginsPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission(PERMISSIONS.MARGINS_MANAGE);
  const canView = hasPermission(PERMISSIONS.MARGINS_VIEW);
  const canImport = canView && hasPermission(PERMISSIONS.MARGINS_IMPORT);
  const canDelete = hasPermission(PERMISSIONS.MARGINS_DELETE);
  const canDownloadTemplate = canView;
  const sellers = useRemoteData(loadSellers, null);
  const list = useMarginRules();

  const [wizardState, setWizardState] = useState({ open: false, rule: null, key: 0 });
  const [viewing, setViewing] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);

  const sellerOptions = useMemo(() => {
    if (!Array.isArray(sellers.data)) return [];
    return sellers.data.map(s => ({
      value: s.id,
      label: s.sellerId ? `${s.name} (${s.sellerId})` : s.name,
    }));
  }, [sellers.data]);

  const openWizard = (rule = null) => {
    setWizardState(prev => ({ open: true, rule, key: prev.key + 1 }));
  };

  const closeWizard = () => {
    setWizardState(prev => ({ ...prev, open: false, rule: null }));
  };

  const handleDownloadTemplate = async () => {
    setDownloadingTemplate(true);
    try {
      await list.downloadTemplate();
    } catch (err) {
      message.error(err.message);
    } finally {
      setDownloadingTemplate(false);
    }
  };

  const remove = async record => {
    try {
      await list.remove(record.id);
      message.success(`Margin record for ${record.sellerName} deleted`);
    } catch (err) {
      message.error(err.message);
    }
  };

  const columns = [
    {
      title: 'Seller',
      dataIndex: 'sellerName',
      sorter: true,
      width: 200,
    },
    {
      title: 'Type',
      dataIndex: 'ruleType',
      sorter: true,
      width: 100,
      render: value => (
        <Tag color={MARGIN_RULE_TYPE_COLORS[value] || 'default'}>
          {value === MARGIN_RULE_TYPES.TP ? 'TP' : 'Manual'}
        </Tag>
      ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      sorter: true,
      width: 110,
      render: value => (
        <Tag color={MARGIN_STATUS_COLORS[value] || 'default'}>
          {value === 'SUBMITTED' ? 'Submitted' : 'Draft'}
        </Tag>
      ),
    },
    {
      title: 'Purchase Margin Slabs',
      dataIndex: 'purchaseSlabs',
      width: 280,
      render: (slabs, record) =>
        record.ruleType === MARGIN_RULE_TYPES.TP
          ? <Tag color="cyan">Auto from sheet (%)</Tag>
          : renderSlabChips(slabs),
    },
    {
      title: 'Sale Margin Slabs',
      dataIndex: 'saleSlabs',
      width: 280,
      render: renderSlabChips,
    },
    {
      title: 'Updated',
      dataIndex: 'updatedAt',
      sorter: true,
      width: 150,
      render: formatDateTime,
    },
    {
      title: 'Submitted',
      dataIndex: 'submittedAt',
      sorter: true,
      width: 150,
      render: formatDateTime,
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 130,
      fixed: 'right',
      render: (_, record) => (
        <Space size={2}>
          <Tooltip title="View details">
            <Button type="text" icon={<EyeOutlined />} onClick={() => setViewing(record)} />
          </Tooltip>
          {canManage && (
            <Tooltip title={record.status === 'DRAFT' ? 'Resume draft' : 'Edit margins'}>
              <Button type="text" icon={<EditOutlined />} onClick={() => openWizard(record)} />
            </Tooltip>
          )}
          {canDelete && (
            <Popconfirm
              title={`Delete margins for ${record.sellerName}?`}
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
  ];

  return (
    <div className={styles.pageContainer}>
      <PageHeader
        title="Margins"
        description="Configure seller-wise purchase and sale margin ranges in ₹ or % (not both together)."
        error={list.error}
        actions={(
          <>
            <Button icon={<ReloadOutlined />} onClick={list.reload}>Refresh</Button>
            {canDownloadTemplate && (
              <Button icon={<DownloadOutlined />} loading={downloadingTemplate} onClick={handleDownloadTemplate}>
                Download Template
              </Button>
            )}
            {canImport && (
              <Button icon={<UploadOutlined />} onClick={() => setImportOpen(true)}>
                Bulk Import
              </Button>
            )}
            {canManage && (
              <Button type="primary" icon={<PlusOutlined />} onClick={() => openWizard(null)}>
                Add Margin
              </Button>
            )}
          </>
        )}
      />

      <div className={styles.filterRow}>
        <Input.Search
          allowClear
          placeholder="Search seller name"
          className={styles.search}
          onSearch={value => list.setFilters({ search: value.trim() })}
        />
        <Select
          allowClear
          placeholder="Type"
          className={styles.select}
          options={MARGIN_RULE_TYPE_OPTIONS}
          value={list.filters.ruleType}
          onChange={ruleType => list.setFilters({ ruleType })}
        />
        <Select
          allowClear
          placeholder="Status"
          className={styles.select}
          options={MARGIN_STATUS_OPTIONS}
          value={list.filters.status}
          onChange={status => list.setFilters({ status })}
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
        scroll={{ x: 1300 }}
        pagination={{
          current: list.page,
          pageSize: list.pageSize,
          total: list.total,
          showSizeChanger: true,
          pageSizeOptions: PAGE_SIZE_OPTIONS,
          showTotal: total => `${total} margin records`,
        }}
      />

      {wizardState.open && (
        <MarginWizardModal
          key={wizardState.key}
          open={wizardState.open}
          initialRule={wizardState.rule}
          sellerOptions={sellerOptions}
          existingRules={list.items}
          onOpenExisting={existingRule => openWizard(existingRule)}
          onSaveStage={list.saveStage}
          onSaveTp={list.saveTp}
          onSubmitFinal={list.submit}
          onClose={closeWizard}
        />
      )}

      <BulkMarginImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImport={list.bulkImport}
        onDownloadTemplate={handleDownloadTemplate}
      />

      <ViewMarginModal record={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}

export default MarginsPage;
