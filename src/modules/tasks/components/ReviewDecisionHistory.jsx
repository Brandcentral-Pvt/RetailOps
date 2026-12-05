import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Empty, Pagination, Space, Spin, Tag, Typography } from 'antd';
import tasksApi from '../services/retainedTasksApi';

const { Text } = Typography;
const labels = { BEGIN_REVIEW: 'Review started', APPROVE: 'Work approved', REWORK: 'Rework requested', REJECT: 'Submission rejected', ACCEPT_ITEM: 'Item work accepted', RETURN_ITEM: 'Item returned for rework' };
const colors = { APPROVE: 'green', REWORK: 'gold', REJECT: 'red', ACCEPT_ITEM: 'green', RETURN_ITEM: 'gold' };
const dateTime = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString() : 'Time not recorded';

// Optional loadPage returns the server's {history, historyPagination} data.
// No client-owned history cache survives a changed task or submission review.
export default function ReviewDecisionHistory({ review, mode = 'employee', taskId, loadPage, onAccessLost, title = 'Review history' }) {
  const [pageData, setPageData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const historyVersion = [review?.history?.[0]?.id, review?.history?.[0]?.taskRevision, review?.historyPagination?.total].join(':');
  useEffect(() => { sequence.current++; setPageData(null); setLoading(false); setError(''); return () => { sequence.current++; }; }, [taskId, mode, historyVersion]);
  if (!review) return null;
  const fetchPage = loadPage || (taskId ? options => mode === 'employee'
    ? tasksApi.employeeReviewHistory(taskId, options)
    : tasksApi.oversightReviewHistory(mode, taskId, options) : null);
  const history = pageData?.history || review.history || (review.latestDecision ? [review.latestDecision] : []);
  const pagination = pageData?.historyPagination || review.historyPagination || { page: 1, limit: 50, total: history.length };
  async function load(page) {
    if (!fetchPage) return;
    const current = ++sequence.current;
    setLoading(true); setError('');
    try {
      const result = await fetchPage({ page, limit: pagination.limit || 50 });
      if (current === sequence.current) setPageData(result.data || result);
    } catch (failure) {
      if (current !== sequence.current) return;
      if ([401, 403, 404].includes(failure.status)) { setPageData(null); onAccessLost?.(failure); }
      setError(failure.message || 'Review history could not be loaded.');
    } finally { if (current === sequence.current) setLoading(false); }
  }
  return <Card className="tasks-review-history" size="small" title={title}>
    {error && <Alert type="error" showIcon message={error} action={<Button onClick={() => load(pagination.page)}>Retry</Button>} />}
    <Spin spinning={loading}>
      {history.length ? <ol className="tasks-review-history__list" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {history.map(entry => <li key={entry.id} className="tasks-review-history__entry" style={{ paddingBlock: 12 }}>
          <Space wrap><Tag color={colors[entry.decision]}>{labels[entry.decision] || entry.decision}</Tag><Text type="secondary">{entry.itemId ? 'Item decision' : 'Submission decision'} · Submission revision {entry.submissionRevision}</Text></Space>
          {entry.feedback && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '8px 0' }}>{entry.feedback}</p>}
          <Text type="secondary">{entry.reviewerName || entry.reviewerId || 'Assigned reviewer'} · {dateTime(entry.createdAt)}</Text>
          {entry.itemId && <div><Text type="secondary">Item: {entry.asin || entry.itemId}</Text></div>}
        </li>)}
      </ol> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No review decisions yet" />}
      {pagination.total > pagination.limit && (fetchPage
        ? <Pagination simple current={pagination.page} pageSize={pagination.limit} total={pagination.total} onChange={load} style={{ marginTop: 12 }} />
        : <Text type="secondary">Showing the latest {history.length} of {pagination.total} recorded decisions.</Text>)}
    </Spin>
  </Card>;
}
