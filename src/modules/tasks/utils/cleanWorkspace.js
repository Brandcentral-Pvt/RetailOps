// Staged release switch; no implicit activation of older workflows.
export const cleanTasksWorkspace = import.meta.env?.VITE_TASKS_CLEAN_WORKSPACE === 'true';
