import {createContext,useContext} from 'react';
import liveTasksApi from '../services/tasksApi';

// Null means the existing production transport. Demo mounts supply a complete,
// isolated adapter; a missing demo method must never fall back to liveTasksApi.
export const WorkflowApiContext=createContext(null);
export const useWorkflowApi=()=>useContext(WorkflowApiContext)?.api??liveTasksApi;
export const useWorkflowDemo=()=>Boolean(useContext(WorkflowApiContext));
