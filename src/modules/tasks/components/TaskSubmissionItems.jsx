import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Space, Table, Tag, Typography } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import tasksApi from '../services/tasksApi';

const { Text } = Typography;
const dateTime = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString() : 'Not observed';
const label = value => value ? String(value).replaceAll('_', ' ').toLowerCase().replace(/^./, letter => letter.toUpperCase()) : 'Not recorded';
const colors = { WON: 'green', LOST: 'red', NO_FEATURED_OFFER: 'orange', UNKNOWN: 'default', EXCLUDED: 'default' };

export default function TaskSubmissionItems({ mode, taskId, submissionId, evidence, download, downloading, onAccessLost }) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const accessLost = useRef(onAccessLost);
  accessLost.current = onAccessLost;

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
      if (failure.status === 403 || failure.status === 404) accessLost.current?.(failure);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [mode, taskId, submissionId, page, retry]);

  const files = new Map((evidence || []).map(file => [file.id, file]));
  const columns = [
    { title: 'ASIN and seller', key: 'identity', width: 235, fixed: 'left', render: (_, item) => <div><Text strong>{item.asinCode}</Text><div>{item.brand || 'Brand not recorded'}</div><Text type="secondary">{item.sellerName || item.sellerId}</Text></div> },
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
  return <Card size="small" title="ASIN records at submission">
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      <Text type="secondary">These observations and actions were sealed with this submission. A won observation here is not a later recovery verification.</Text>
      {error && <Alert type="error" showIcon message={error} action={<Button onClick={() => setRetry(value => value + 1)}>Retry</Button>} />}
      <Table size="small" rowKey="id" dataSource={result?.items || []} columns={columns} loading={loading} scroll={{ x: 1320 }}
        locale={{ emptyText: error ? 'Submitted ASIN records are unavailable' : 'No ASIN records in this submission' }}
        pagination={{ current: page, pageSize: 25, total: result?.pagination?.total || 0, showSizeChanger: false, showTotal: total => `${total} submitted ASINs`, onChange: setPage }} />
    </Space>
  </Card>;
}
