import {cleanTasksWorkspace} from '../utils/cleanWorkspace';
import React from 'react';
import { ConfigProvider } from 'antd';
import { AppstoreOutlined, CalendarOutlined, CheckSquareOutlined, FileTextOutlined, TeamOutlined } from '@ant-design/icons';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import { visibleTaskSections } from '../utils/taskNavigation';
import {dashboardPrincipal} from '../../../utils/dashboardScope.mjs';
import './taskWorkspaceUi.css';
import '../taskWorkspaceR19.css';
import '../task-module.css';

const sectionIcons = {
  'my-day': CalendarOutlined,
  'task-templates': AppstoreOutlined,
  operations: TeamOutlined,
  'task-reviews': CheckSquareOutlined,
  'task-reports': FileTextOutlined,
};

// This palette belongs to the task workspace, including its portal dialogs.
// Semantic status colours remain available for decisions and exceptions.
const taskTheme = {
  token: {
    colorPrimary: '#303236', colorLink: '#303236', colorLinkHover: '#101114',
    colorText: '#292b30', colorTextSecondary: '#686d75', colorTextTertiary: '#686d75',
    colorTextDescription: '#686d75', colorTextLabel: '#555b63', colorBorder: '#e3e5e8',
    colorBorderSecondary: '#eceef0', colorBgLayout: '#f7f8f9', colorBgContainer: '#ffffff',
    borderRadius: 9, borderRadiusLG: 14, controlHeight: 38,
  },
  components: {
    Card: { headerBg: '#ffffff' },
    Table: { headerBg: '#f8f9fa', headerColor: '#686d75', rowHoverBg: '#fafbfc', cellPaddingBlock: 15 },
    Tabs: { inkBarColor: '#303236' },
    Progress: { defaultColor: '#3a7463' },
  },
};

export default function TasksModuleLayout() {
  const { hasPermission, user } = useAuth();
  const principal=cleanTasksWorkspace?dashboardPrincipal(user):'legacy';
  return <ConfigProvider theme={cleanTasksWorkspace?undefined:taskTheme}><section className={cleanTasksWorkspace?'tasks-module tasks-module--clean':'tasks-module'}>
    <nav className="tasks-module__navigation" aria-label="Tasks sections">
      {visibleTaskSections(hasPermission).map(item => { const Icon = sectionIcons[item.key]; return <NavLink
        key={item.key} to={item.path}
        className={({ isActive }) => `tasks-module__link${isActive ? ' is-active' : ''}`}
      >{Icon && <Icon aria-hidden="true" />}<span>{cleanTasksWorkspace&&item.key==='my-day'?'My Tasks':item.label}</span></NavLink>; })}
      {cleanTasksWorkspace&&hasPermission('tasks_view')&&hasPermission('tasks_manage')&&<NavLink to="/tasks/schedules" className={({isActive})=>`tasks-module__link${isActive?' is-active':''}`}><CalendarOutlined aria-hidden="true"/><span>Schedules</span></NavLink>}
      {cleanTasksWorkspace&&hasPermission('tasks_view')&&<NavLink to="/tasks/archive" className={({isActive})=>`tasks-module__link${isActive?' is-active':''}`}><FileTextOutlined aria-hidden="true"/><span>History</span></NavLink>}
    </nav>
    <div className="tasks-module__content" key={principal}><Outlet /></div>
  </section></ConfigProvider>;
}
