const SYSTEMS = new Set(['versioned', 'existing']);

export function readTaskSystem(params) {
  const value = params.get('taskSystem');
  return SYSTEMS.has(value) ? value : null;
}

// Unqualified historical task links keep their original handler. An explicit
// versioned link stays versioned even when the service is unavailable.
export function initialTaskSystem(params, {
  enabled = false,
  compatibilityKeys = ['task', 'template', 'new', 'sellerId', 'userId'],
} = {}) {
  return readTaskSystem(params)
    || (compatibilityKeys.some(key => params.has(key)) ? 'existing' : enabled ? 'versioned' : 'existing');
}

export function changeTaskSystem(params, system, { clearKeys = ['task', 'template', 'new'] } = {}) {
  if (!SYSTEMS.has(system)) throw new Error('Unknown task experience');
  const next = new URLSearchParams(params);
  next.set('taskSystem', system);
  // IDs and create commands cannot be carried into another generation's API.
  for (const key of clearKeys) next.delete(key);
  return next;
}

export function existingTaskLocation(section, taskId) {
  if (!['operations', 'reviews'].includes(section)) throw new Error('Unknown task destination');
  const params = new URLSearchParams({ taskSystem: 'existing' });
  if (taskId !== undefined && taskId !== null && taskId !== '') params.set('task', String(taskId));
  return `/tasks/${section}?${params}`;
}
