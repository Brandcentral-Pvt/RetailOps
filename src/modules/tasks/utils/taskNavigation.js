// Shared destinations keep the sidebar, task tabs, and old bookmarks aligned.
export const TASK_SECTIONS = Object.freeze([
  { key: 'my-day', label: 'My Day', path: '/tasks/my-day', permission: 'tasks_view' },
  { key: 'task-templates', label: 'Task Templates', path: '/tasks/templates', permission: 'tasks_manage' },
  { key: 'operations', label: 'Operations Center', path: '/tasks/operations', permission: 'tasks_view' },
  { key: 'task-reviews', label: 'Review Queue', path: '/tasks/reviews', permission: 'tasks_approve' },
  { key: 'task-reports', label: 'Task Reports', path: '/tasks/reports', permission: 'tasks_view' },
]);

export function visibleTaskSections(hasPermission) {
  return TASK_SECTIONS.filter(item => hasPermission(item.permission)
    && (item.permission === 'tasks_manage' || hasPermission('tasks_view')));
}

export function taskLanding(hasPermission) {
  if (hasPermission('tasks_manage')) return hasPermission('tasks_view') ? '/tasks/operations' : '/tasks/templates';
  if (!hasPermission('tasks_execute') && hasPermission('tasks_approve')) return '/tasks/reviews';
  return '/tasks/my-day';
}

export function taskRedirect(to, search = '', hash = '', defaults = {}) {
  const params = new URLSearchParams(search);
  for (const [key, value] of Object.entries(defaults)) if (!params.has(key)) params.set(key, value);
  const query = params.toString();
  return `${to}${query ? `?${query}` : ''}${hash}`;
}
