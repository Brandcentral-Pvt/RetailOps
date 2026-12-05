import { AppstoreOutlined, CalendarOutlined, CheckSquareOutlined, FileTextOutlined, TeamOutlined } from '@ant-design/icons';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import { visibleTaskSections } from '../utils/taskNavigation';
import { dashboardPrincipal } from '../../../utils/dashboardScope.mjs';
import './taskWorkspaceUi.css';
import '../taskWorkspaceR19.css';

const sectionIcons = {
  'my-day': CalendarOutlined,
  'task-templates': AppstoreOutlined,
  operations: TeamOutlined,
  'task-reviews': CheckSquareOutlined,
  'task-reports': FileTextOutlined,
  schedules: CalendarOutlined,
  history: FileTextOutlined,
};

export default function TasksModuleLayout() {
  const { hasPermission, user } = useAuth();
  const items = [...visibleTaskSections(hasPermission)];
  if (hasPermission('tasks_view') && hasPermission('tasks_manage')) items.push({key:'schedules',path:'/tasks/schedules',label:'Schedules'});
  if (hasPermission('tasks_view')) items.push({key:'history',path:'/tasks/archive',label:'History'});
  return <section className="tasks-module tasks-module--clean">
    <nav className="tasks-module__navigation" aria-label="Tasks sections">
      {items.map(item => { const Icon = sectionIcons[item.key]; return <NavLink
        key={item.key} to={item.path}
        className={({ isActive }) => `tasks-module__link${isActive ? ' is-active' : ''}`}
      >{Icon && <Icon aria-hidden="true" />}<span>{item.key==='my-day'?'My Tasks':item.label}</span></NavLink>; })}
    </nav>
    <div className="tasks-module__content" key={dashboardPrincipal(user)}><Outlet /></div>
  </section>;
}
