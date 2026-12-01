import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Col, Collapse, Descriptions, Drawer, Empty, Input, Progress, Row, Select, Space, Spin, Statistic, Table, Tag, Typography } from 'antd';
import { DownloadOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import tasksApi from '../services/tasksApi';
import { WORKFLOW_STATUSES } from '../constants';
import TaskSubmissionItems from './TaskSubmissionItems';

const { Text, Title } = Typography;
const REVIEW_STATES = ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REWORK', 'REJECTED'];
const OPERATION_STATES = ['DRAFT', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', ...REVIEW_STATES, 'CANCELLED'];
const dateTime = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString() : 'Not recorded';
const stateLabel = value => WORKFLOW_STATUSES[value]?.label || String(value || 'Unknown').replaceAll('_', ' ').toLowerCase().replace(/^./, letter => letter.toUpperCase());
const valueText = value => value === null || value === undefined ? 'Not recorded' : typeof value === 'boolean' ? value ? 'Yes' : 'No' : Array.isArray(value) ? value.join(', ') : String(value);

function StatusTag({ status }) {
  return <Tag color={WORKFLOW_STATUSES[status]?.color}>{stateLabel(status)}</Tag>;
}

function SnapshotActivities({ detail, review, download, downloading }) {
  const sealed = review ? detail.submission?.snapshot?.activities || [] : null;
  const sealedById = new Map((sealed || []).map(activity => [activity.id, activity]));
  const sections = (detail.plan?.phases || []).map(phase => ({
    key: phase.key,
    label: phase.title,
    children: <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {phase.activities.map(current => {
        const recorded = sealed ? sealedById.get(current.activityId) : current;
        if (!recorded) return null;
        const evidenceIds = sealed ? new Set((recorded.evidence || []).map(file => file.id)) : null;
        const files = (detail.evidence || []).filter(file => file.activityId === current.activityId && (!evidenceIds || evidenceIds.has(file.id)));
        return <Card key={current.activityId} size="small" title={current.title}
          extra={<Space wrap><Tag>{stateLabel(recorded.visibility)}</Tag><Tag color={recorded.completed ? 'green' : 'default'}>{recorded.completed ? 'Completed' : 'Not completed'}</Tag></Space>}>
          {current.instructions && <p><Text type="secondary">{current.instructions}</Text></p>}
          {recorded.visibility === 'VISIBLE' && <Descriptions size="small" column={1} items={(current.fields || []).map(field => ({ key: field.key, label: field.label, children: <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{valueText(recorded.output?.[field.key])}</span> }))} />}
          {files.length > 0 && <Space direction="vertical" style={{ marginTop: 12 }}>
            {files.map(file => <Space key={file.id} wrap>
              <Button icon={<DownloadOutlined />} size="small" onClick={() => download(file)} loading={downloading === file.id} disabled={Boolean(downloading)}>{file.name}</Button>
              <Text type="secondary">{Math.ceil(Number(file.size || 0) / 1024)} KiB</Text>
              {!review && !file.currentEpoch && <Tag>Historical</Tag>}
            </Space>)}
          </Space>}
        </Card>;
      })}
    </Space>,
  }));
  return sections.length ? <Collapse items={sections} defaultActiveKey={[sections[0].key]} /> : <Empty description="No recorded activities are available" image={Empty.PRESENTED_IMAGE_SIMPLE} />;
}

function TaskDetail({ detail, mode, download, downloading, onAccessLost }) {
  const task = detail.task;
  const review = mode === 'reviews';
  const submission = detail.submission;
  const progress = review ? submission?.snapshot?.progress : detail.plan?.progress;
  const buyBox = submission?.snapshot?.buyBox;
  const summary = buyBox?.summary;
  return <Space direction="vertical" size="middle" style={{ width: '100%' }}>
    <Alert showIcon type="info" message={review ? 'Submission inspection' : 'Task monitoring'}
      description="Review decisions and automated recovery verification are not enabled for these template workflows. Submitting work does not mark marketplace issues as resolved." />
    <Card size="small" title={<span style={{ overflowWrap: 'anywhere' }}>{task.title}</span>} extra={<StatusTag status={task.status} />}>
      {task.description && <p style={{ whiteSpace: 'pre-wrap' }}>{task.description}</p>}
      <Descriptions size="small" column={{ xs: 1, sm: 2 }} items={[
        { key: 'assignee', label: 'Assigned to', children: task.assigneeName || task.assignedTo || 'Not assigned' },
        { key: 'reviewer', label: 'Reviewer', children: task.reviewerName || task.reviewerId || 'Not assigned' },
        { key: 'due', label: 'Due', children: dateTime(task.dueDate) },
        { key: 'version', label: 'Template version', children: detail.plan?.definitionVersion || task.versionId },
        { key: 'portfolios', label: 'Seller portfolios', children: (detail.portfolios || []).length },
        { key: 'revision', label: 'Task revision', children: task.revision },
      ]} />
      {progress && <div style={{ marginTop: 12 }}>
        <Text type="secondary">{review ? 'Work recorded at submission' : 'Current employee work'}: {progress.completed} of {progress.required} required activities completed</Text>
        <Progress percent={Number(progress.percent || 0)} />
        <Text type="secondary">{progress.skipped || 0} not applicable · {progress.waiting || 0} waiting for prerequisites</Text>
      </div>}
    </Card>
    {submission ? <Card size="small" title="Sealed submission">
      <Descriptions size="small" column={{ xs: 1, sm: 2 }} items={[
        { key: 'submittedAt', label: 'Submitted', children: dateTime(submission.submittedAt) },
        { key: 'submissionRevision', label: 'Recorded revision', children: submission.revision },
        { key: 'receipt', label: 'Receipt', children: <Text code style={{ overflowWrap: 'anywhere' }}>{submission.id}</Text> },
      ]} />
      {summary && <>
        <p><Text type="secondary">Buy Box observations recorded at {dateTime(buyBox.asOf)}. These are submission observations, not a recovery verification result.</Text></p>
        <Row gutter={[12, 12]}>{[['Eligible ASINs', summary.totalEligible], ['Won', summary.won], ['Lost', summary.lost], ['No featured offer', summary.noFeaturedOffer], ['Unknown', summary.unknown], ['Actions recorded', summary.actionsRecorded]].map(([label, value]) => <Col key={label} xs={12} sm={8}><Statistic title={label} value={Number(value || 0)} /></Col>)}</Row>
      </>}
    </Card> : <Alert type="info" showIcon message="This task has not been submitted" />}
    {submission && detail.plan?.viewKey === 'BUY_BOX_V1' && <TaskSubmissionItems key={submission.id} mode={mode} taskId={task.id} submissionId={submission.id} evidence={detail.evidence} download={download} downloading={downloading} onAccessLost={onAccessLost} />}
    <Card size="small" title="Included seller portfolios">
      <Table size="small" rowKey="sellerId" pagination={false} scroll={{ x: 560 }} dataSource={detail.portfolios || []} columns={[
        { title: 'Seller', key: 'seller', render: (_, seller) => <span>{seller.name || seller.sellerId}</span> },
        { title: 'Marketplace', dataIndex: 'marketplace', key: 'marketplace' },
      ]} />
    </Card>
    <div><Title level={5}>{review ? 'Submitted activity outputs and evidence' : 'Activity outputs and evidence'}</Title>
      <SnapshotActivities detail={detail} review={review} download={download} downloading={downloading} />
    </div>
  </Space>;
}

export default function TaskOversightPanel({ mode }) {
  const [params, setParams] = useSearchParams();
  const taskId = params.get('task');
  const sellerId = params.get('sellerId') || '';
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const [downloading, setDownloading] = useState(null);
  const [detailRefresh, setDetailRefresh] = useState(0);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const review = mode === 'reviews';
  const reports = mode === 'reports';
  const title = review ? 'Review Queue' : reports ? 'Task Reports' : 'Operations Center';

  useEffect(() => {
    const timer = setTimeout(() => { setSearch(searchInput.trim()); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const load = useCallback(async () => {
    const sequence = ++listRequest.current;
    setLoading(true); setError(''); setData(null);
    try {
      const result = await tasksApi.oversightTasks(mode, { page, limit, ...(search ? { search } : {}), ...(status ? { status } : {}), ...(sellerId ? { sellerId } : {}) });
      if (sequence === listRequest.current) setData(result.data);
    } catch (failure) {
      if (sequence === listRequest.current) {
        setError(failure.message || 'Task records could not be loaded.');
        if (failure.status === 403 || failure.status === 404) { detailRequest.current++; setDetail(null); setDetailError('Access to these records is no longer available.'); }
      }
    } finally { if (sequence === listRequest.current) setLoading(false); }
  }, [mode, page, limit, search, status, sellerId]);

  useEffect(() => { load(); return () => { listRequest.current++; }; }, [load]);
  useEffect(() => {
    const sequence = ++detailRequest.current;
    setDetail(null); setDetailError(''); setDownloadError(''); setDownloading(null);
    if (!taskId) { setDetailLoading(false); return; }
    setDetailLoading(true);
    tasksApi.oversightTask(mode, taskId).then(result => {
      if (sequence === detailRequest.current) setDetail(result.data);
    }).catch(failure => {
      if (sequence === detailRequest.current) {
        setDetailError(failure.message || 'This task could not be opened.');
        if (failure.status === 403 || failure.status === 404) { listRequest.current++; setData(null); setLoading(false); setError('Your access or the task may have changed. Refresh the task list.'); }
      }
    }).finally(() => { if (sequence === detailRequest.current) setDetailLoading(false); });
    return () => { detailRequest.current++; };
  }, [mode, taskId, detailRefresh]);

  function selectTask(id) {
    const next = new URLSearchParams(params);
    if (id) next.set('task', id); else next.delete('task');
    next.set('taskSystem', 'versioned');
    setParams(next);
  }

  async function download(file) {
    if (downloading || !taskId) return;
    const sequence = detailRequest.current;
    setDownloading(file.id); setDownloadError('');
    try {
      const blob = await tasksApi.oversightEvidence(mode, taskId, file.id);
      if (sequence !== detailRequest.current) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = file.name; document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      if (sequence === detailRequest.current) {
        setDownloadError(failure.message || 'Evidence could not be downloaded.');
        if (failure.status === 403 || failure.status === 404) { setDetail(null); setDetailError('This evidence or task is no longer available under your current access.'); load(); }
      }
    } finally { if (sequence === detailRequest.current) setDownloading(null); }
  }

  const summary = data?.summary;
  const cards = reports
    ? [['Tasks', summary?.total], ['Draft', summary?.draft], ['Assigned', summary?.assigned], ['Accepted', summary?.accepted], ['In progress', summary?.inProgress], ['Submitted', summary?.submitted], ['Under review', summary?.underReview], ['Approved', summary?.approved], ['Rework', summary?.rework], ['Rejected', summary?.rejected], ['Cancelled', summary?.cancelled], ['Overdue', summary?.overdue]]
    : review
      ? [['Submissions', summary?.total], ['Submitted', summary?.submitted], ['Under review', summary?.underReview], ['Overdue', summary?.overdue]]
      : [['Tasks', summary?.total], ['Assigned', summary?.assigned], ['In progress', summary?.inProgress], ['Submitted', summary?.submitted], ['Overdue', summary?.overdue]];
  const columns = [
    { title: 'Task', key: 'title', width: 270, fixed: 'left', render: (_, task) => <div><Button type="link" onClick={() => selectTask(task.id)} style={{ padding: 0, height: 'auto', textAlign: 'left', whiteSpace: 'normal' }}>{task.title}</Button><div><Text type="secondary">{task.portfolioCount} portfolios · {task.itemCount} ASINs</Text></div></div> },
    { title: 'Assigned to', key: 'assignee', width: 170, render: (_, task) => task.assigneeName || task.assignedTo || 'Not assigned' },
    { title: 'Reviewer', key: 'reviewer', width: 170, render: (_, task) => task.reviewerName || task.reviewerId || 'Not assigned' },
    { title: 'Status', key: 'status', width: 140, render: (_, task) => <StatusTag status={task.status} /> },
    { title: review ? 'Submitted' : 'Due', key: 'when', width: 190, render: (_, task) => dateTime(review ? task.submittedAt : task.dueDate) },
    { title: 'Review', key: 'readiness', width: 190, render: (_, task) => <Text type="secondary">{task.submissionId ? 'Available for inspection' : 'Not submitted'}</Text> },
    { title: 'Details', key: 'details', width: 110, render: (_, task) => <Button size="small" onClick={() => selectTask(task.id)}>{review ? 'Inspect' : 'Open'}</Button> },
  ];

  return <div className="tasks-page"><div className="tasks-page-inner" style={{ paddingTop: 12 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
      <div><Title level={3} style={{ marginBottom: 4 }}>{title}</Title><Text type="secondary">{review ? 'Inspect the sealed submissions assigned to you.' : reports ? 'Execution totals for template workflows in your authorized seller portfolios.' : 'Monitor template workflow assignments across your authorized seller portfolios.'}</Text></div>
      <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>Refresh</Button>
    </div>
    <Alert showIcon type="info" message={review ? 'Submission inspection is available' : reports ? 'Business outcome verification is unavailable' : 'Template workflow monitoring'}
      description="Review decisions and automated recovery verification are not enabled for these tasks. Employee submission and marketplace recovery are tracked separately."
      style={{ marginBottom: 16 }} />
    {(search || status || sellerId) && <p><Text type="secondary">Totals reflect the current task filters.</Text></p>}
    <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>{cards.map(([label, count]) => <Col key={label} xs={12} sm={8} lg={review ? 6 : 4}><Card size="small"><Statistic title={label} value={count ?? 'Not loaded'} /></Card></Col>)}</Row>
    {sellerId && <div style={{ marginBottom: 12 }}><Tag closable onClose={() => { const next = new URLSearchParams(params); next.delete('sellerId'); setPage(1); setParams(next); }}>Includes seller {sellerId}</Tag></div>}
    <Space wrap style={{ marginBottom: 12 }}>
      <Input prefix={<SearchOutlined />} allowClear aria-label="Search template workflow tasks" placeholder="Search task title or code" value={searchInput} onChange={event => setSearchInput(event.target.value)} maxLength={150} style={{ width: 260, maxWidth: '100%' }} />
      <Select allowClear aria-label="Filter template workflow status" placeholder="All statuses" value={status || undefined} options={(review ? REVIEW_STATES : OPERATION_STATES).map(value => ({ value, label: stateLabel(value) }))} onChange={value => { setStatus(value || ''); setPage(1); }} style={{ width: 200 }} />
    </Space>
    {error && <Alert showIcon type="error" message={error} action={<Button onClick={load}>Retry</Button>} style={{ marginBottom: 12 }} />}
    <Card size="small" styles={{ body: { padding: 0 } }}>
      <Table rowKey="id" loading={loading} dataSource={data?.tasks || []} columns={columns} scroll={{ x: 1240 }}
        locale={{ emptyText: error ? 'Task records are unavailable' : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={review ? 'No submitted tasks match your authorized review queue' : 'No template workflow tasks match these filters'} /> }}
        pagination={{ current: page, pageSize: limit, total: data?.pagination?.total || 0, showSizeChanger: true, pageSizeOptions: [10, 25, 50, 100], showTotal: total => `${total} tasks`, onChange: (nextPage, nextLimit) => { setPage(nextLimit !== limit ? 1 : nextPage); setLimit(nextLimit); } }} />
    </Card>
    <Drawer title={review ? 'Submission details' : 'Task details'} open={Boolean(taskId)} width="min(1080px, 100vw)" onClose={() => selectTask(null)} destroyOnHidden
      extra={<Button icon={<ReloadOutlined />} disabled={detailLoading} onClick={() => setDetailRefresh(value => value + 1)}>Refresh</Button>}>
      {downloadError && <Alert showIcon type="error" message={downloadError} style={{ marginBottom: 12 }} />}
      {detailError ? <Alert showIcon type="error" message={detailError} action={<Button onClick={() => setDetailRefresh(value => value + 1)}>Retry</Button>} />
        : detailLoading ? <div role="status" aria-label="Loading task details"><Spin /></div> : detail ? <TaskDetail detail={detail} mode={mode} download={download} downloading={downloading} onAccessLost={failure => { detailRequest.current++; listRequest.current++; setDetail(null); setDetailError(failure.message); setData(null); setLoading(false); setError('Your access or the task may have changed. Refresh the task list.'); }} /> : <Empty />}
    </Drawer>
  </div></div>;
}
