import React,{useEffect,useState} from 'react';
import {Alert,Button} from 'antd';
import {useLocation,useNavigate,useParams,useSearchParams} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import tasksApi from '../services/tasksApi';
import CanonicalTemplateEditor from '../components/canonical/CanonicalTemplateEditor';
import {Button as CanonicalButton} from '@/components/ui/button';
import {Loading as CanonicalLoading,Notice as CanonicalNotice} from '../components/canonical/StudioUi';
import {isAccessLoss} from '../utils/canonicalStudio';
export default function CanonicalTemplateIdentityPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const requestedVersionId = params.get('version');
  const location = useLocation();
  const navigate = useNavigate();
  const {user} = useAuth();
  const actorId = user?.Id || user?.id || user?._id || '';
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const identityKey = JSON.stringify([actorId, id, requestedVersionId, attempt]);
  const identity = result?.key === identityKey ? result.data : null;
  const identityError = result?.key === identityKey ? result.error : null;
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await tasksApi.canonicalTemplate(id, { versionId: requestedVersionId, signal: controller.signal });
        if (typeof response.data?.isCanonical !== 'boolean') throw new Error('The server did not confirm this template format.');
        if (active) setResult({key: identityKey, data: response.data});
      } catch (failure) {
        if (active && !controller.signal.aborted) setResult({key: identityKey, error: {message: failure.message, denied: isAccessLoss(failure)}});
      }
    };
    void load();
    return () => { active = false; controller.abort(); };
  }, [id, requestedVersionId, identityKey]);
  if (result?.key !== identityKey) return <div className="cts"><CanonicalLoading>Resolving this template identity</CanonicalLoading></div>;
  if (identityError || !identity) return <div className="cts"><div className="cts-shell"><CanonicalNotice title={identityError?.denied ? 'Template access is no longer available' : 'This template could not be opened'} tone="error" action={!identityError?.denied && <CanonicalButton variant="outline" onClick={() => setAttempt(value => value + 1)}>Retry</CanonicalButton>}>{identityError?.message || 'The server did not return a template identity.'}</CanonicalNotice><CanonicalButton variant="outline" onClick={() => navigate('/tasks/templates')}>Template library</CanonicalButton></div></div>;
  if (identity.isCanonical) return <CanonicalTemplateEditor key={`${id}:${requestedVersionId || identity.latestCanonicalVersionId || 'new'}:${location.key}`} templateId={id} versionId={requestedVersionId || identity.latestCanonicalVersionId || null} initialProfileKey={identity.canonicalProfileKey} retiredAt={identity.retiredAt} />;
  return <div className="r19-workspace"><Alert showIcon type="info" message="Historical template is not part of the operational workspace" description="The original template and task records remain retained. Open the read-only history or return to current workflow definitions." action={<div style={{display:'flex',gap:8,flexWrap:'wrap'}}><Button onClick={()=>navigate('/tasks/templates')}>Template library</Button><Button onClick={()=>navigate('/tasks/archive')}>Historical archive</Button></div>}/></div>;
}
