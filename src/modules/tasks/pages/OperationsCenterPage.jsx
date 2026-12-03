import OperationalR14Console from '../components/OperationalR14Console';
import BuyBoxR5Entry from '../components/BuyBoxR5Entry';
import OosR6Entry from '../components/OosR6Entry';
import AspR7Entry from '../components/AspR7Entry';
import R8CoordinationEntry from '../components/R8CoordinationEntry';
import DfR9Entry from '../components/DfR9Entry';
import PoR10Entry from '../components/PoR10Entry';
import ListingR11Entry from '../components/ListingR11Entry';
import PerformanceR12Entry from '../components/PerformanceR12Entry';
import ReportsR13Entry from '../components/ReportsR13Entry';
import ManagementR4Entry from '../components/ManagementR4Entry';
import React from 'react';
import TaskInstancesPage from './TaskInstancesPage';
import TaskOversightPage from '../components/TaskOversightPage';

// One operations route owns both migrated workflows and retained task records.
// TaskInstancesPage keeps the existing seller scope, OOS and create flows.
export default function OperationsCenterPage() {
  return <OperationalR14Console mode="management" fallback={<><ManagementR4Entry mode="manager" /><BuyBoxR5Entry mode="manager" /><OosR6Entry mode="management" /><AspR7Entry mode="management" /><R8CoordinationEntry mode="management" /><DfR9Entry mode="management" /><PoR10Entry mode="management" /><ListingR11Entry mode="management" /><PerformanceR12Entry mode="management" /><ReportsR13Entry mode="management" /></>} retained={<TaskOversightPage mode="operations"><TaskInstancesPage /></TaskOversightPage>} />;
}
