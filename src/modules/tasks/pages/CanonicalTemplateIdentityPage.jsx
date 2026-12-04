import React,{useEffect,useState} from 'react';
import {Alert,Button} from 'antd';
import {useLocation,useNavigate,useParams,useSearchParams} from 'react-router-dom';
import tasksApi from '../services/tasksApi';
import CanonicalTemplateEditor from '../components/canonical/CanonicalTemplateEditor';
import {Button as CanonicalButton} from '@/components/ui/button';
import {Loading as CanonicalLoading,Notice as CanonicalNotice} from '../components/canonical/StudioUi';
import {isAccessLoss} from '../utils/canonicalStudio';
export default function CanonicalTemplateIdentityPage({renderRetained=null}={}) {
  const { id } = useParams();
  const [params] = useSearchParams();
  const requestedVersionId = params.get('version');
  const location = useLocation();
  const navigate = useNavigate();
  const [identity, setIdentity] = useState(null);
  const [loadingIdentity, setLoadingIdentity] = useState(true);
  const [identityError, setIdentityError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [resolvedIdentity, setResolvedIdentity] = useState(null);
  const identityKey = `${id}:${requestedVersionId || ''}`;
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const load = async () => {
      setLoadingIdentity(true); setIdentity(null); setIdentityError(null);
      try {
        const response = await tasksApi.canonicalTemplate(id, { versionId: requestedVersionId, signal: controller.signal });
        if (typeof response.data?.isCanonical !== 'boolean') throw new Error('The server did not confirm this template format.');
        if (active) { setIdentity(response.data); setResolvedIdentity(identityKey); }
      } catch (failure) {
        if (active && failure.name !== 'AbortError') { setIdentityError({ message: failure.message, denied: isAccessLoss(failure) }); setResolvedIdentity(identityKey); }
      } finally { if (active) setLoadingIdentity(false); }
    };
    load();
    return () => { active = false; controller.abort(); };
  }, [id, requestedVersionId, identityKey, attempt]);
  if (loadingIdentity || resolvedIdentity !== identityKey) return <div className="cts"><CanonicalLoading>Resolving this template identity</CanonicalLoading></div>;
  if (identityError || !identity) return <div className="cts"><div className="cts-shell"><CanonicalNotice title={identityError?.denied ? 'Template access is no longer available' : 'This template could not be opened'} tone="error" action={!identityError?.denied && <CanonicalButton variant="outline" onClick={() => setAttempt(value => value + 1)}>Retry</CanonicalButton>}>{identityError?.message || 'The server did not return a template identity.'}</CanonicalNotice><CanonicalButton variant="outline" onClick={() => navigate('/tasks/templates')}>Template library</CanonicalButton></div></div>;
  if (identity.isCanonical) return <CanonicalTemplateEditor key={`${id}:${requestedVersionId || identity.latestCanonicalVersionId || 'new'}:${location.key}`} templateId={id} versionId={requestedVersionId || identity.latestCanonicalVersionId || null} initialProfileKey={identity.canonicalProfileKey} retiredAt={identity.retiredAt} />;
  if(renderRetained)return renderRetained(id);
  return <div className="r19-workspace"><Alert showIcon type="info" message="Historical template is not part of the operational workspace" description="The original template and task records remain retained. Open the read-only history or return to current workflow definitions." action={<div style={{display:'flex',gap:8,flexWrap:'wrap'}}><Button onClick={()=>navigate('/tasks/templates')}>Template library</Button><Button onClick={()=>navigate('/tasks/archive')}>Historical archive</Button></div>}/></div>;
}
