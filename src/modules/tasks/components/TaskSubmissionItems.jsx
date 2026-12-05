import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Form, Input, Space, Table, Tag, Typography } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import tasksApi from '../services/retainedTasksApi';

const { Text } = Typography;
const dateTime = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString() : 'Not observed';
const label = value => value ? String(value).replaceAll('_', ' ').toLowerCase().replace(/^./, letter => letter.toUpperCase()) : 'Not recorded';
const colors = { WON: 'green', LOST: 'red', NO_FEATURED_OFFER: 'orange', UNKNOWN: 'default', EXCLUDED: 'default' };

export default function TaskSubmissionItems({ mode, taskId, submissionId, revision, evidence, download, downloading, onAccessLost, review, busy, stale, onDecision, onDirtyChange }) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [selectedItem, setSelectedItem] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [validation, setValidation] = useState('');
  const accessLost = useRef(onAccessLost);
  const dirtyChanged = useRef(onDirtyChange);
  useLayoutEffect(()=>{accessLost.current=onAccessLost;dirtyChanged.current=onDirtyChange;},[onAccessLost,onDirtyChange]);
  const editable = mode === 'reviews' && review?.canDecide === true;
  const blocked = Boolean(busy || stale || !editable);

  useEffect(() => { dirtyChanged.current?.(Object.values(drafts).some(value => value.trim())); }, [drafts]);
  useEffect(() => () => dirtyChanged.current?.(false), []);

  useEffect(() => {
    let active = true;
    setResult(null); setError(''); setLoading(true);
    tasksApi.oversightSubmissionItems(mode, taskId, { page, limit: 25 }).then(response => {
      if (!active) return;
      if (response.data.submissionId !== submissionId) {
        setError('The latest submission changed. Refresh the task details before inspecting its ASINs.');
        return;
      }
      setResult(response.data);
    }).catch(failure => {
      if (!active) return;
      setError(failure.message || 'Submitted ASIN records could not be loaded.');
      if ([401, 403, 404].includes(failure.status)) accessLost.current?.(failure);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [mode, taskId, submissionId, revision, page, retry]);

  async function decideItem(decision) {
    if (!selectedItem || blocked) return;
    const feedback = (drafts[selectedItem.id] || '').trim();
    if (decision === 'RETURN_ITEM' && !feedback) { setValidation('Explain the correction needed for this ASIN.'); return; }
    setValidation('');
    const saved = await onDecision(decision, { itemId: selectedItem.id, ...(feedback ? { feedback } : {}) });
    if (saved) {
      setDrafts(current => { const next = { ...current }; delete next[selectedItem.id]; return next; });
      setSelectedItem(null);
    }
  }

  const files = new Map((evidence || []).map(file => [file.id, file]));
  const columns = [
    { title: 'ASIN and seller', key: 'identity', width: 215, fixed: 'left', render: (_, item) => <div><Text strong>{item.asinCode}</Text><div>{item.brand || 'Brand not recorded'}</div><Text type="secondary">{item.sellerName || item.sellerId}</Text>{editable && !['WON', 'EXCLUDED'].includes(item.outcome) && <div style={{ marginTop: 8 }}><Button size="small" disabled={blocked} onClick={() => { setSelectedItem(item); setValidation(''); }} aria-label={`Review item ${item.asinCode} for ${item.sellerName || item.sellerId}`}>Review item</Button></div>}</div> },
    { title: 'Observed outcome', key: 'outcome', width: 160, render: (_, item) => <Tag color={colors[item.outcome]}>{label(item.outcome)}</Tag> },
    { title: 'Observation', key: 'observed', width: 245, render: (_, item) => <div><Text>{dateTime(item.observedAt)}</Text><div><Text type="secondary">Received: {item.receivedAt ? dateTime(item.receivedAt) : 'Not recorded'}</Text></div>{item.winnerMerchantId && <Text code>{item.winnerMerchantId}</Text>}</div> },
    { title: 'Suspected reason', key: 'reason', width: 150, render: (_, item) => label(item.reason) },
    { title: 'Recorded action', key: 'action', width: 330, render: (_, item) => <div><Tag>{label(item.disposition)}</Tag><div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.note || 'No action recorded'}</div>{item.actionAt && <Text type="secondary">{dateTime(item.actionAt)}</Text>}</div> },
    { title: 'Linked evidence', key: 'evidence', width: 200, render: (_, item) => {
      const file = files.get(item.evidenceId);
      return file ? <Space direction="vertical"><Button size="small" icon={<DownloadOutlined />} loading={downloading === file.id} disabled={Boolean(downloading)} onClick={() => download(file)} style={{ maxWidth: '100%', whiteSpace: 'normal', height: 'auto' }}>{file.name}</Button>{!file.currentEpoch && <Text type="secondary">Earlier attachment cited by submitted action</Text>}</Space>
        : <Text type="secondary">{item.evidenceId ? 'Unavailable' : 'None linked'}</Text>;
    } },
  ];
  if (review?.enabled) columns.splice(2, 0, {
    title: 'Work review', key: 'review', width: 200, render: (_, item) => <div>
      <Tag color={item.reviewDecision === 'ACCEPT_ITEM' ? 'green' : item.reviewDecision === 'RETURN_ITEM' ? 'orange' : 'default'}>
        {item.reviewDecision === 'ACCEPT_ITEM' ? 'Work accepted' : item.reviewDecision === 'RETURN_ITEM' ? 'Correction requested' : ['WON', 'EXCLUDED'].includes(item.outcome) ? 'No exception review needed' : 'Needs acceptance'}
      </Tag>
      {item.reviewFeedback && <Text className="tasks-review-item-feedback" type="secondary">{item.reviewFeedback}</Text>}
    </div>,
  });
  return <Card size="small" title="ASIN records at submission">
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      <Text type="secondary">These observations and actions were sealed with this submission. A won observation here is not a later recovery verification.</Text>
      {error && <Alert type="error" showIcon message={error} action={<Button onClick={() => setRetry(value => value + 1)}>Retry</Button>} />}
      {selectedItem && editable && <Card size="small" title={`Review ${selectedItem.asinCode}`} extra={<Text type="secondary">{selectedItem.sellerName || selectedItem.sellerId}</Text>}>
        <p><Text type="secondary">Accept the recorded work or explain the correction needed. This does not resolve the marketplace issue. Return the whole submission for rework when the review is complete.</Text></p>
        <Form layout="vertical" className="tasks-review-item-form">
          <Form.Item label="Item feedback" validateStatus={validation ? 'error' : undefined} help={validation || 'Required when requesting a correction.'}>
            <Input.TextArea aria-label={`Feedback for ${selectedItem.asinCode}`} value={drafts[selectedItem.id] || ''} disabled={blocked} maxLength={2000} showCount autoSize={{ minRows: 2, maxRows: 6 }} onChange={event => { setDrafts(current => ({ ...current, [selectedItem.id]: event.target.value })); setValidation(''); }} />
          </Form.Item>
          <div className="tasks-review-item-form__actions"><Button type="primary" disabled={blocked} onClick={() => decideItem('ACCEPT_ITEM')}>Accept item work</Button><Button disabled={blocked} onClick={() => decideItem('RETURN_ITEM')}>Request item correction</Button></div>
        </Form>
      </Card>}
      <Table size="small" rowKey="id" dataSource={result?.items || []} columns={columns} loading={loading} scroll={{ x: review?.enabled ? 1500 : 1320 }}
        locale={{ emptyText: error ? 'Submitted ASIN records are unavailable' : 'No ASIN records in this submission' }}
        pagination={{ current: page, pageSize: 25, total: result?.pagination?.total || 0, showSizeChanger: false, disabled: Boolean(busy), showTotal: total => `${total} submitted ASINs`, onChange: setPage }} />
    </Space>
  </Card>;
}
