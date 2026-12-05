import React, { useCallback, useEffect, useLayoutEffect, useImperativeHandle, useRef, useState } from 'react';
import { Alert, Button, Card, Col, Collapse, Descriptions, Drawer, Empty, Input, Progress, Row, Select, Space, Spin, Statistic, Table, Tag, Typography } from 'antd';
import { AuditOutlined, CheckCircleOutlined, ClockCircleOutlined, DownloadOutlined, FileTextOutlined, InfoCircleOutlined, ReloadOutlined, SearchOutlined, TeamOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import tasksApi from '../services/retainedTasksApi';
import { WORKFLOW_STATUSES } from '../constants';
import TaskSubmissionItems from './TaskSubmissionItems';
import TaskReviewDecisionPanel from './TaskReviewDecisionPanel';
import ReviewDecisionHistory from './ReviewDecisionHistory';
import useTaskReviewSync from '../hooks/useTaskReviewSync';

const { Text, Title } = Typography;
const REVIEW_STATES = ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REWORK', 'REJECTED'];
const OPERATION_STATES = ['DRAFT', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', ...REVIEW_STATES, 'CANCELLED'];
const dateTime = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString() : 'Not recorded';
const stateLabel = value => WORKFLOW_STATUSES[value]?.label || String(value || 'Unknown').replaceAll('_', ' ').toLowerCase().replace(/^./, letter => letter.toUpperCase());
const valueText = value => value === null || value === undefined ? 'Not recorded' : typeof value === 'boolean' ? value ? 'Yes' : 'No' : Array.isArray(value) ? value.join(', ') : String(value);

function StatusTag({ status }) {
  return <Tag className="tasks-status-tag" data-status={status}>{stateLabel(status)}</Tag>;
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

function TaskDetail({ detail, mode, download, downloading, onAccessLost, busy, stale, onDecision, onDirtyChange }) {
  const task = detail.task;
  const review = mode === 'reviews';
  const submission = detail.submission;
  const progress = review ? submission?.snapshot?.progress : detail.plan?.progress;
  const buyBox = submission?.snapshot?.buyBox;
  const isBuyBox = detail.plan?.viewKey === 'BUY_BOX_V1';
  const summary = buyBox?.summary;
  return <Space direction="vertical" size="large" className="tasks-review-detail">
    {detail.decisionsEnabled !== true && detail.review?.enabled !== true ? <Alert showIcon type="info" message={review ? 'Submission inspection' : 'Task monitoring'}
      description={isBuyBox ? 'Review decisions and automated recovery verification are not enabled for these template workflows. Submitting work does not mark marketplace issues as resolved.' : 'Review decisions are not enabled for this workflow. Submitted work and evidence are available for inspection.'} />
      : <div className="tasks-review-note"><InfoCircleOutlined /><p>{isBuyBox ? 'Employee work and marketplace outcomes are tracked separately. Review decisions do not verify Buy Box recovery.' : 'Decisions apply to the submitted employee work. Feedback and recorded decisions remain available in the task history.'}</p></div>}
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
    {review && submission && <TaskReviewDecisionPanel key={submission.id} detail={detail} busy={busy} stale={stale} onDecision={onDecision} onDirtyChange={dirty => onDirtyChange('submission', dirty)} />}
    {submission && detail.plan?.viewKey === 'BUY_BOX_V1' && <TaskSubmissionItems key={submission.id} mode={mode} taskId={task.id} submissionId={submission.id} revision={task.revision} evidence={detail.evidence} download={download} downloading={downloading} onAccessLost={onAccessLost}
      review={detail.review} busy={busy} stale={stale} onDecision={onDecision} onDirtyChange={dirty => onDirtyChange('items', dirty)} />}
    <Card size="small" title="Included seller portfolios">
      <Table size="small" rowKey="sellerId" pagination={false} scroll={{ x: 560 }} dataSource={detail.portfolios || []} columns={[
        { title: 'Seller', key: 'seller', render: (_, seller) => <span>{seller.name || seller.sellerId}</span> },
        { title: 'Marketplace', dataIndex: 'marketplace', key: 'marketplace' },
      ]} />
    </Card>
    <div><Title level={5}>{review ? 'Submitted activity outputs and evidence' : 'Activity outputs and evidence'}</Title>
      <SnapshotActivities detail={detail} review={review} download={download} downloading={downloading} />
    </div>
    {detail.review && <ReviewDecisionHistory review={detail.review} mode={mode} taskId={task.id} onAccessLost={onAccessLost} />}
  </Space>;
}

const requestId = () => Array.from(window.crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
const routeIdentity = () => window.location.pathname + window.location.search;
const privateAccessLost = failure => [401, 403, 404].includes(failure.status);
const decisionMessages = {
  BEGIN_REVIEW: 'Review started.', APPROVE: 'Work approved.',
  REWORK: 'Submission returned for rework. The employee can now see your feedback.',
  REJECT: 'Submission rejected. The employee can correct the work and submit a new revision.',
  ACCEPT_ITEM: 'Item work accepted. The marketplace outcome is unchanged.',
  RETURN_ITEM: 'Item correction recorded. Return the submission for rework when your review is complete.',
};

export default function TaskOversightPanel({ mode, leaveGuardRef, searchParams }) {
  const [routeParams, setParams] = useSearchParams();
  const params = searchParams || routeParams;
  const [taskId, setTaskId] = useState(params.get('task'));
  const acceptedQuery = useRef(params.toString());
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
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const [commandError, setCommandError] = useState('');
  const [success, setSuccess] = useState('');
  const [stale, setStale] = useState(false);
  const [dirty, setDirty] = useState({});
  const [syncDenied, setSyncDenied] = useState(false);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const taskGeneration = useRef(0);
  const commandLock = useRef(false);
  const currentDetail = useRef(detail);
  const localWork = useRef(false);
  useLayoutEffect(()=>{currentDetail.current=detail;localWork.current=Boolean(Object.values(dirty).some(Boolean)||pending);},[detail,dirty,pending]);
  const review = mode === 'reviews';
  const reports = mode === 'reports';
  const title = review ? 'Review Queue' : reports ? 'Task Reports' : 'Operations Center';

  const canLeave = useCallback(() => !commandLock.current && (!localWork.current || window.confirm('Leave this review and discard local feedback or an unconfirmed decision?')), []);
  useImperativeHandle(leaveGuardRef, () => ({ canLeave }), [canLeave]);
  useEffect(() => {
    const preventUnload = event => {
      if (!commandLock.current && !localWork.current) return;
      event.preventDefault(); event.returnValue = '';
    };
    window.addEventListener('beforeunload', preventUnload);
    return () => { window.removeEventListener('beforeunload', preventUnload); taskGeneration.current++; listRequest.current++; detailRequest.current++; };
  }, []);
  useEffect(() => {
    const requested = params.get('task');
    if (requested === taskId) { acceptedQuery.current = params.toString(); return; }
    if (!canLeave()) { setParams(new URLSearchParams(acceptedQuery.current), { replace: true }); return; }
    acceptedQuery.current = params.toString();
    taskGeneration.current++;
    setTaskId(requested); setDirty({}); setPending(null); setCommandError(''); setSuccess(''); setStale(false);
  }, [params, taskId, canLeave, setParams]);
  useEffect(() => {
    const timer = setTimeout(() => { setSearch(searchInput.trim()); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const clearAccess = useCallback(failure => {
    taskGeneration.current++; detailRequest.current++; listRequest.current++;
    commandLock.current = false;
    setDetail(null); setData(null); setLoading(false); setDetailLoading(false); setBusy(false);
    setPending(null); setDirty({}); setSuccess(''); setCommandError(''); setDownloading(null); setDownloadError('');
    setSyncDenied(true);
    setDetailError(failure.message || 'Access to this task is no longer available.');
    setError('Your access or the task may have changed. Refresh the task list.');
  }, []);

  const load = useCallback(async ({ quiet = false } = {}) => {
    const sequence = ++listRequest.current;
    if (!quiet) { setLoading(true); setError(''); }
    try {
      const result = await tasksApi.oversightTasks(mode, { page, limit, ...(search ? { search } : {}), ...(status ? { status } : {}), ...(sellerId ? { sellerId } : {}) });
      if (sequence === listRequest.current) { setData(result.data); setError(''); setSyncDenied(false); }
    } catch (failure) {
      if (sequence === listRequest.current) {
        if (privateAccessLost(failure)) clearAccess(failure);
        else { setError(failure.message || 'Task records could not be loaded.'); if (!quiet) setData(null); }
      }
    } finally { if (sequence === listRequest.current) setLoading(false); }
  }, [mode, page, limit, search, status, sellerId, clearAccess]);

  const loadDetail = useCallback(async ({ quiet = false } = {}) => {
    if (!taskId) return;
    const sequence = ++detailRequest.current;
    const generation = taskGeneration.current;
    if (!quiet) { setDetailLoading(true); setDetailError(''); setDownloadError(''); }
    try {
      const result = await tasksApi.oversightTask(mode, taskId);
      if (sequence !== detailRequest.current || generation !== taskGeneration.current) return;
      const previous = currentDetail.current;
      const changed = previous && (previous.task.revision !== result.data.task.revision || previous.submission?.id !== result.data.submission?.id);
      if (quiet && commandLock.current) return;
      if (quiet && localWork.current && changed) { setStale(true); return; }
      if (!quiet || changed || !previous || previous.review?.canDecide !== result.data.review?.canDecide || previous.decisionsEnabled !== result.data.decisionsEnabled) setDetail(result.data);
      setDetailError(''); setStale(false); setSyncDenied(false);
    } catch (failure) {
      if (sequence !== detailRequest.current || generation !== taskGeneration.current) return;
      if (privateAccessLost(failure)) clearAccess(failure);
      else setDetailError(failure.message || 'This task could not be opened.');
    } finally { if (sequence === detailRequest.current) setDetailLoading(false); }
  }, [mode, taskId, clearAccess]);

  useEffect(() => { load(); return () => { listRequest.current++; }; }, [load]);
  useEffect(() => {
    setDetail(null); setDetailError(''); setDownloadError(''); setDownloading(null);
    if (!taskId) { setDetailLoading(false); return undefined; }
    loadDetail();
    return () => { detailRequest.current++; };
  }, [taskId, loadDetail]);

  const sync = useTaskReviewSync({
    enabled: !syncDenied && (data?.decisionsEnabled === true || detail?.review?.enabled === true), mode, taskId,
    onAccessLost: clearAccess,
    onInvalidate: async ({ events, reconcile }) => {
      const jobs = [load({ quiet: true })];
      if (taskId && !commandLock.current && (reconcile || events.some(event => event.taskId === taskId))) jobs.push(loadDetail({ quiet: true }));
      await Promise.allSettled(jobs);
    },
  });

  function selectTask(id) {
    if ((id || null) === taskId) return;
    const next = new URLSearchParams(params);
    if (id) next.set('task', id); else next.delete('task');
    next.set('taskSystem', 'versioned');
    setParams(next);
  }

  async function send(command) {
    if (commandLock.current || !taskId) return false;
    const id = taskId, generation = taskGeneration.current, route = routeIdentity();
    commandLock.current = true; setBusy(true); setCommandError(''); setSuccess('');
    try {
      const response = await tasksApi.reviewDecision(id, command);
      if (generation !== taskGeneration.current || route !== routeIdentity()) return false;
      if (!response?.data?.taskId || response.data.taskId !== id) throw new Error('The review receipt could not be verified. Retry the same decision.');
      const message = command.decision === 'APPROVE' && currentDetail.current?.plan?.viewKey === 'BUY_BOX_V1'
        ? 'Work approved. Marketplace recovery remains unverified.' : decisionMessages[command.decision] || 'Decision recorded.';
      setPending(null); setSuccess(message); setStale(false);
      await Promise.allSettled([load({ quiet: true }), loadDetail()]);
      return true;
    } catch (failure) {
      if (generation !== taskGeneration.current || route !== routeIdentity()) return false;
      if (privateAccessLost(failure)) { clearAccess(failure); return false; }
      const uncertain = !failure.status || failure.status >= 500 || failure.status === 408;
      setPending(uncertain ? command : null);
      setCommandError(uncertain ? 'The decision outcome is not confirmed. Retry the same decision to obtain its saved receipt.' : failure.message || 'The decision could not be recorded.');
      if (failure.status === 409) setStale(true);
      return false;
    } finally {
      if (generation === taskGeneration.current) { commandLock.current = false; setBusy(false); }
    }
  }

  function decide(decision, fields = {}) {
    if (!detail?.review?.canDecide || commandLock.current || pending || stale) return Promise.resolve(false);
    const command = { requestId: requestId(), expectedRevision: detail.task.revision,
      submissionId: detail.submission.id, submissionRevision: detail.submission.revision, decision, ...fields };
    setPending(command);
    return send(command);
  }

  async function download(file) {
    if (downloading || !taskId) return;
    const generation = taskGeneration.current;
    setDownloading(file.id); setDownloadError('');
    try {
      const blob = await tasksApi.oversightEvidence(mode, taskId, file.id);
      if (generation !== taskGeneration.current) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = file.name; document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      if (generation !== taskGeneration.current) return;
      if (privateAccessLost(failure)) clearAccess(failure);
      else setDownloadError(failure.message || 'Evidence could not be downloaded.');
    } finally { if (generation === taskGeneration.current) setDownloading(null); }
  }

  const summary = data?.summary;
  const cards = reports
    ? [['Tasks', summary?.total, FileTextOutlined], ['Draft', summary?.draft, FileTextOutlined], ['Assigned', summary?.assigned, TeamOutlined], ['Accepted', summary?.accepted, CheckCircleOutlined], ['In progress', summary?.inProgress, ClockCircleOutlined], ['Submitted', summary?.submitted, AuditOutlined], ['Under review', summary?.underReview, AuditOutlined], ['Approved', summary?.approved, CheckCircleOutlined], ['Rework', summary?.rework, FileTextOutlined], ['Rejected', summary?.rejected, FileTextOutlined], ['Cancelled', summary?.cancelled, FileTextOutlined], ['Overdue', summary?.overdue, ClockCircleOutlined]]
    : review
      ? [['Submissions', summary?.total, FileTextOutlined], ['Submitted', summary?.submitted, AuditOutlined], ['Under review', summary?.underReview, CheckCircleOutlined], ['Overdue', summary?.overdue, ClockCircleOutlined]]
      : [['Tasks', summary?.total, FileTextOutlined], ['Assigned', summary?.assigned, TeamOutlined], ['In progress', summary?.inProgress, ClockCircleOutlined], ['Submitted', summary?.submitted, AuditOutlined], ['Overdue', summary?.overdue, ClockCircleOutlined]];
  const columns = [
    { title: 'Task', key: 'title', width: 280, fixed: 'left', render: (_, task) => <div><Button type="link" className="tasks-task-link" onClick={() => selectTask(task.id)}>{task.title}</Button><div className="tasks-task-meta">{task.portfolioCount} portfolios · {task.itemCount} ASINs</div></div> },
    { title: 'Assigned to', key: 'assignee', width: 165, render: (_, task) => task.assigneeName || task.assignedTo || 'Not assigned' },
    ...(!review ? [{ title: 'Reviewer', key: 'reviewer', width: 165, render: (_, task) => task.reviewerName || task.reviewerId || 'Not assigned' }] : []),
    { title: 'Status', key: 'status', width: 145, render: (_, task) => <StatusTag status={task.status} /> },
    { title: review ? 'Submitted' : 'Due', key: 'when', width: 185, render: (_, task) => dateTime(review ? task.submittedAt : task.dueDate) },
    { title: 'Review', key: 'readiness', width: 190, render: (_, task) => <Text type="secondary">{task.submissionId ? ['APPROVED', 'REWORK', 'REJECTED'].includes(task.status) ? 'Decision recorded' : data?.decisionsEnabled ? 'Ready for review' : 'Available for inspection' : 'Not submitted'}</Text> },
    { title: 'Details', key: 'details', width: 110, render: (_, task) => <Button size="small" onClick={() => selectTask(task.id)}>{review && data?.decisionsEnabled ? 'Review' : review ? 'Inspect' : 'Open'}</Button> },
  ];

  return <div className="tasks-page"><div className="tasks-page-inner" style={{ paddingTop: 12 }}>
    <div className="tasks-page-heading">
      <div><span className="tasks-page-heading__eyebrow">{review ? 'Review workspace' : reports ? 'Task activity' : 'Operations workspace'}</span><Title level={3}>{title}</Title><Text type="secondary">{review ? 'Review submitted work, give clear feedback, and follow each decision.' : reports ? 'Execution totals for template workflows in your authorized seller portfolios.' : 'Monitor assignments across your authorized seller portfolios.'}</Text></div>
      <div className="tasks-page-heading__actions">{sync.lastSyncedAt && <span className="tasks-sync-status">Updates checked {sync.lastSyncedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}<Button icon={<ReloadOutlined />} onClick={() => { load(); sync.syncNow(); }} loading={loading}>Refresh</Button></div>
    </div>
    {data && data.decisionsEnabled !== true && <Alert showIcon type="info" message={review ? 'Submission inspection is available' : reports ? 'Execution reporting' : 'Template workflow monitoring'}
      description="Review decisions are not enabled for these tasks. Submitted work and its evidence remain available for inspection." style={{ marginBottom: 20 }} />}
    {sync.error && <Alert type="warning" showIcon message={sync.error} action={<Button onClick={sync.syncNow}>Retry updates</Button>} style={{ marginBottom: 16 }} />}
    {(search || status || sellerId) && <p><Text type="secondary">Totals reflect the current task filters.</Text></p>}
    <div className={`tasks-summary-grid${reports ? ' tasks-summary-grid--reports' : !review ? ' tasks-summary-grid--operations' : ''}`}>
      {cards.map(([label, count, Icon]) => <Card key={label} className="tasks-summary-card" size="small"><div className="tasks-summary-card__label"><span className="tasks-summary-card__icon"><Icon aria-hidden="true" /></span><span>{label}</span></div><Statistic value={count ?? 'Not loaded'} /><span className="tasks-summary-card__hint">{label === 'Overdue' ? 'Past the task due date' : 'Within your current scope'}</span></Card>)}
    </div>
    {sellerId && <div style={{ marginBottom: 12 }}><Tag closable onClose={() => { const next = new URLSearchParams(params); next.delete('sellerId'); setPage(1); setParams(next); }}>Includes seller {sellerId}</Tag></div>}
    {error && <Alert showIcon type="error" message={error} action={<Button onClick={() => load()}>Retry</Button>} style={{ marginBottom: 12 }} />}
    <Card className="tasks-queue-card" title={review ? status ? 'Submission history' : 'Awaiting review' : reports ? 'Task records' : 'Team assignments'} size="small" styles={{ body: { padding: 0 } }}>
      <div className="tasks-queue-toolbar">
        <Input className="tasks-queue-toolbar__search" prefix={<SearchOutlined />} allowClear aria-label="Search template workflow tasks" placeholder="Search task title or code" value={searchInput} onChange={event => setSearchInput(event.target.value)} maxLength={150} />
        <Select className="tasks-queue-toolbar__filter" allowClear aria-label="Filter template workflow status" placeholder={review ? 'Pending review' : 'All statuses'} value={status || undefined} options={(review ? REVIEW_STATES : OPERATION_STATES).map(value => ({ value, label: stateLabel(value) }))} onChange={value => { setStatus(value || ''); setPage(1); }} />
      </div>
      <Table rowKey="id" loading={loading} dataSource={data?.tasks || []} columns={columns} scroll={{ x: review ? 1075 : 1240 }}
        locale={{ emptyText: error ? 'Task records are unavailable' : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={review ? 'No submitted tasks match your authorized review queue' : 'No template workflow tasks match these filters'} /> }}
        pagination={{ current: page, pageSize: limit, total: data?.pagination?.total || 0, showSizeChanger: true, pageSizeOptions: [10, 25, 50, 100], showTotal: total => `${total} tasks`, onChange: (nextPage, nextLimit) => { setPage(nextLimit !== limit ? 1 : nextPage); setLimit(nextLimit); } }} />
    </Card>
    <Drawer rootClassName="tasks-review-drawer" title={review ? 'Submission details' : 'Task details'} open={Boolean(taskId)} width="min(1080px, 100vw)" onClose={() => selectTask(null)} destroyOnHidden
      extra={<Button icon={<ReloadOutlined />} disabled={detailLoading || busy || Boolean(pending)} onClick={() => loadDetail()}>Refresh</Button>}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {downloadError && <Alert showIcon type="error" message={downloadError} />}
        {success && <Alert showIcon type="success" message={success} />}
        {commandError && <Alert showIcon type="error" message={commandError} action={pending && <Button loading={busy} onClick={() => send(pending)}>Retry pending decision</Button>} />}
        {stale && <Alert showIcon type="warning" message="This submission changed while you were reviewing it" description="Your local feedback is preserved. Load the latest submission and check the recorded decisions before continuing."
          action={<Button disabled={busy || Boolean(pending)} onClick={() => loadDetail()}>Load latest submission</Button>} />}
        {detailError && <Alert showIcon type="error" message={detailError} action={<Button disabled={busy || Boolean(pending)} onClick={() => loadDetail()}>Retry</Button>} />}
        {detail ? <TaskDetail detail={detail} mode={mode} download={download} downloading={downloading} onAccessLost={clearAccess} busy={busy || Boolean(pending)} stale={stale || Boolean(detailError)} onDecision={decide} onDirtyChange={(key, value) => setDirty(previous => previous[key] === value ? previous : { ...previous, [key]: value })} />
          : detailLoading ? <div role="status" aria-label="Loading task details"><Spin /></div> : !detailError && <Empty />}
      </Space>
    </Drawer>
  </div></div>;
}
