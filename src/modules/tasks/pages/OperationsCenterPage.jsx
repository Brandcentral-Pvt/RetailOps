import React from 'react';
import TaskInstancesPage from './TaskInstancesPage';
import TaskOversightPage from '../components/TaskOversightPage';

// One operations route owns both migrated workflows and retained task records.
// TaskInstancesPage keeps the existing seller scope, OOS and create flows.
export default function OperationsCenterPage() {
  return <TaskOversightPage mode="operations"><TaskInstancesPage /></TaskOversightPage>;
}
