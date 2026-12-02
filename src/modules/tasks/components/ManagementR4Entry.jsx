import './managementR4Entry.css';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ClipboardCheck, ChevronRight } from 'lucide-react';
import tasksApi from '../services/tasksApi';

// A subordinate link inside the five existing Tasks destinations. It is not
// another top-level module, and never advertises the feature when unavailable.
export default function ManagementR4Entry({ mode = 'employee' }) {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    tasksApi.r4Status({ signal: controller.signal })
      .then(response => { if (active) setEnabled(response.data?.enabled === true); })
      .catch(() => { if (active) setEnabled(false); });
    return () => { active = false; controller.abort(); };
  }, []);
  if (!enabled) return null;
  return <div className="r4-entry"><div className="r4-entry__icon"><ClipboardCheck size={17} /></div>
    <div><strong>Management requests</strong><p>{mode === 'review' ? 'Review assigned DLY-009 submissions and send corrections' : mode === 'manager'
      ? 'Assign and manage scoped priority work' : 'Open your assigned priority work and deliverables'}</p></div>
    <Link to={`/tasks/management?mode=${mode}`} className="r4-entry__link">Open <ChevronRight size={14} /></Link>
  </div>;
}
