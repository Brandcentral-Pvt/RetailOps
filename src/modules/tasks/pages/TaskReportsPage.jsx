import OperationalR14Console from '../components/OperationalR14Console';
import React, { lazy, Suspense } from 'react';
import { Alert, Spin, Tabs } from 'antd';
import { useSearchParams } from 'react-router-dom';
import TaskOversightPage from '../components/TaskOversightPage';

const Performance = lazy(() => import('./TaskPerformanceDashboard'));
const Analytics = lazy(() => import('./TaskAnalyticsPage'));

function ExistingTaskReports() {
  const [params, setParams] = useSearchParams();
  const report = params.get('report') === 'analytics' ? 'analytics' : 'overview';
  return <div>
    <header className="tasks-module__heading"><h1>Task Reports</h1><p>Execution, review performance, and workload across your permitted task records.</p></header>
    <Alert className="tasks-module__notice" type="info" showIcon message="Existing task reports"
      description="These reports cover records that use their original workflow. Completion and approval measure task execution; they do not establish Buy Box recovery." />
    <Tabs activeKey={report} onChange={key => {
      const next = new URLSearchParams(params); next.set('report', key); setParams(next);
    }} items={[
      { key: 'overview', label: 'Overview', children: <Suspense fallback={<Spin />}><Performance /></Suspense> },
      { key: 'analytics', label: 'Detailed analytics', children: <Suspense fallback={<Spin />}><Analytics /></Suspense> },
    ]} destroyOnHidden />
  </div>;
}

export default function TaskReportsPage() {
  return <OperationalR14Console mode="management" retained={<TaskOversightPage mode="reports"><ExistingTaskReports /></TaskOversightPage>} />;
}
