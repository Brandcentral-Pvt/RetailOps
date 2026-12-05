import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, Spin, Typography } from 'antd';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import tasksApi from '../services/retainedTasksApi';
import { changeTaskSystem, initialTaskSystem, readTaskSystem } from '../utils/taskExperience';
import TaskExperienceSwitch from './TaskExperienceSwitch';
import TaskOversightPanel from './TaskOversightPanel';

export default function TaskOversightPage({ mode, children }) {
  const { user, hasPermission } = useAuth();
  const [params, setParams] = useSearchParams();
  const requestedSearch = params.toString();
  const [renderedSearch, setRenderedSearch] = useState(requestedSearch);
  const renderedParams = useMemo(() => new URLSearchParams(renderedSearch), [renderedSearch]);
  const workspaceLeaveGuard = useRef(null);
  const [availability, setAvailability] = useState({ state: 'loading', enabled: false });
  const [retry, setRetry] = useState(0);
  const mayRead = hasPermission(mode === 'reviews' ? 'tasks_approve' : 'tasks_manage');
  const identity = user?.Id || user?.id || user?._id || '';
  const enabled = availability.state === 'ready' && availability.enabled;
  const system = initialTaskSystem(renderedParams, { enabled });
  const requestedSystem = initialTaskSystem(params, { enabled });
  const explicit = readTaskSystem(renderedParams);

  useEffect(() => {
    if (requestedSearch === renderedSearch) return;
    if (system === 'versioned' && requestedSystem !== system && workspaceLeaveGuard.current?.canLeave() === false) {
      setParams(new URLSearchParams(renderedSearch), { replace: true });
      return;
    }
    setRenderedSearch(requestedSearch);
  }, [requestedSearch, renderedSearch, system, requestedSystem, setParams]);

  useEffect(() => {
    let active = true;
    setAvailability({ state: 'loading', enabled: false });
    if (!mayRead) {
      setAvailability({ state: 'denied', enabled: false });
      return () => { active = false; };
    }
    tasksApi.oversightStatus(mode).then(response => {
      if (active) setAvailability({ state: 'ready', enabled: response.data.enabled === true });
    }).catch(error => {
      if (active) setAvailability({ state: error.status === 403 ? 'denied' : 'error', enabled: false, error: error.message });
    });
    return () => { active = false; };
  }, [mode, mayRead, identity, user, retry]);

  // Pin an existing deep link before its child consumes ?template=...&new=1.
  // Otherwise removing those parameters could switch the screen mid-action.
  useEffect(() => {
    if (requestedSearch !== renderedSearch || explicit || availability.state === 'loading') return;
    const next = new URLSearchParams(renderedParams);
    next.set('taskSystem', system);
    setParams(next, { replace: true });
  }, [explicit, availability.state, renderedParams, renderedSearch, requestedSearch, setParams, system]);

  const select = value => setParams(changeTaskSystem(renderedParams, value));
  const blocked = system === 'versioned' && !enabled;
  const canSwitch = mayRead || explicit === 'versioned';
  const title = mode === 'reviews' ? 'Review Queue' : mode === 'reports' ? 'Task Reports' : 'Operations Center';

  if (availability.state === 'loading') return <Card title={title} style={{ margin: 20 }}><div role="status" aria-label="Checking task workflow availability"><Spin /></div></Card>;

  return <>
    {canSwitch && <div className="tasks-page-inner" style={{ paddingTop: 16, paddingBottom: 12 }}>
      <TaskExperienceSwitch value={system} onChange={select} existingLabel={mode === 'reviews' ? 'Existing reviews' : 'Existing tasks'} />
      {system === 'existing' && enabled && <div style={{ marginTop: 8 }}><Typography.Text type="secondary">These records use their original task workflow. Template workflow totals are shown in the other view.</Typography.Text></div>}
      {availability.state === 'error' && <Alert type="error" showIcon style={{ marginTop: 12 }}
        message="Template workflow availability could not be verified"
        description="Existing records can still be opened. Their totals do not include template workflow tasks."
        action={<Button onClick={() => setRetry(value => value + 1)}>Retry</Button>} />}
    </div>}
    {blocked ? <div className="tasks-page-inner"><Alert showIcon type={availability.state === 'error' ? 'error' : 'info'}
      message={availability.state === 'denied' ? 'You do not have access to this task workflow view' : 'Template workflows are not available in this environment'}
      description="This link has not been sent to the existing task workflow. You can return to existing records or retry availability."
      action={<Button onClick={() => setRetry(value => value + 1)}>Retry</Button>} /></div>
      : system === 'versioned' ? <TaskOversightPanel key={`${identity}:${mode}`} mode={mode} searchParams={renderedParams} leaveGuardRef={workspaceLeaveGuard} /> : children}
  </>;
}
