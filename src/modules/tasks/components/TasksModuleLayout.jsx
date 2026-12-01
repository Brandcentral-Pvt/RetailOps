import React from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import { visibleTaskSections } from '../utils/taskNavigation';
import '../task-module.css';

export default function TasksModuleLayout() {
  const { hasPermission } = useAuth();
  return <section className="tasks-module">
    <nav className="tasks-module__navigation" aria-label="Tasks sections">
      {visibleTaskSections(hasPermission).map(item => <NavLink
        key={item.key} to={item.path}
        className={({ isActive }) => `tasks-module__link${isActive ? ' is-active' : ''}`}
      >{item.label}</NavLink>)}
    </nav>
    <div className="tasks-module__content"><Outlet /></div>
  </section>;
}
