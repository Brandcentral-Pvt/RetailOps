import { useCallback, useEffect, useState } from 'react';
import tasksApi from '../services/retainedTasksApi';

export default function useTemplateStudioStatus(authorized = true) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ loading: true, enabled: false, executionEnabled: false, error: null });
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    if (!authorized) return undefined;
    let active = true;
    // Availability is server-owned; clear the previous answer while revalidating.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState({ loading: true, enabled: false, executionEnabled: false, error: null });
    tasksApi.studioStatus().then(result => {
      if (active) setState({ loading: false, enabled: result.data?.enabled === true, executionEnabled: result.data?.executionEnabled === true, error: null });
    }).catch(error => {
      if (active) setState({ loading: false, enabled: false, executionEnabled: false, error: error.message || 'Template availability could not be checked.' });
    });
    return () => { active = false; };
  }, [authorized, attempt]);
  return authorized ? { ...state, retry } : { loading: false, enabled: false, executionEnabled: false, error: null, retry };
}
