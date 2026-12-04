import { useEffect, useRef, useState } from 'react';
import { Tabs } from 'antd';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, BarChart3, Boxes, ChevronRight, CircleDollarSign, ClipboardList, FileSpreadsheet, FileText, History, Layers3, ListChecks, LockKeyhole, MessageSquare, PackageCheck, Plus, RefreshCw, Search, ShoppingCart, Truck, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import tasksApi from '../../services/tasksApi';
import { canonicalLocation, humanize, isAccessLoss, profileName } from '../../utils/canonicalStudio';
import { EmptyState, Loading, Notice, Pill, SectionHeader, TextLink } from './StudioUi';
import CanonicalImport from './CanonicalImport';
import MasterTemplateSetup from './MasterTemplateSetup';
import './canonicalStudio.css';

const ICONS = { TOP_ASIN_MONITORING: BarChart3, BUY_BOX_RECOVERY: ShoppingCart, ASP_RECONCILIATION: CircleDollarSign, OOS_REPLENISHMENT: Boxes,
  DF_ORDER_OPERATIONS: Truck, PO_LIFECYCLE: PackageCheck, SUPPORT_CASES: MessageSquare, SELLER_COMMUNICATION: MessageSquare,
  MANAGEMENT_REQUEST: ClipboardList, LISTING_MANUAL: FileText, LISTING_BULK: Layers3, GMS_ANALYSIS: BarChart3,
  ADS_WALLET_REPORT: CircleDollarSign, GMS_DAILY_REPORT: FileSpreadsheet };
const DESCRIPTIONS = {
  TOP_ASIN_MONITORING: 'Review portfolio signals and record material exceptions.', BUY_BOX_RECOVERY: 'Define investigation, corrective action and recovery evidence.',
  ASP_RECONCILIATION: 'Compare observed prices with reviewed approved baselines.', OOS_REPLENISHMENT: 'Track availability, seller commitments and replenishment.',
  DF_ORDER_OPERATIONS: 'Define order, label, manifest and pickup checkpoints.', PO_LIFECYCLE: 'Prepare purchase order lines and accountable handoffs.',
  SUPPORT_CASES: 'Keep issue links, provider cases and follow-up requirements.', SELLER_COMMUNICATION: 'Record seller requests, responses and next actions.',
  MANAGEMENT_REQUEST: 'Set a clear brief, deliverables and acceptance criteria.', LISTING_MANUAL: 'Prepare scoped content changes and verification requirements.',
  LISTING_BULK: 'Define batch changes with row-level identities and results.', GMS_ANALYSIS: 'Set the reporting basis, target references and analysis outputs.',
  ADS_WALLET_REPORT: 'Prepare advertising and wallet reporting requirements.', GMS_DAILY_REPORT: 'Define daily sales coverage, comparisons and report evidence.',
};

export default function CanonicalTemplateLibrary({clean=false}) {
  const navigate = useNavigate(), [params] = useSearchParams();
  const preparingMaster=params.get('master')==='1';
  const [status, setStatus] = useState(null), [profiles, setProfiles] = useState([]), [versions, setVersions] = useState([]);
  const [loading, setLoading] = useState(true), [error, setError] = useState(null), [denied, setDenied] = useState(false), [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState(''), [priority, setPriority] = useState(''), [page, setPage] = useState(1), [total, setTotal] = useState(0);
  const [libraryView,setLibraryView]=useState('saved');
  const generation = useRef(0), importing = params.get('import') === '1';
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') setAttempt(value => value + 1); };
    window.addEventListener('focus', refresh); return () => window.removeEventListener('focus', refresh);
  }, []);
  useEffect(() => {
    const ticket = ++generation.current, controller = new AbortController();
    let active = true;
    async function load() {
      setLoading(true); setError(null);
      try {
        const availability = await tasksApi.canonicalStatus({ signal: controller.signal });
        if (!active || ticket !== generation.current) return;
        setStatus(availability.data);
        if (!availability.data.enabled) { setProfiles([]); setVersions([]); setTotal(0); return; }
        const [registered, saved] = await Promise.all([
          tasksApi.canonicalProfiles({ signal: controller.signal }),
          tasksApi.canonicalVersions({ page, limit: 10, latestOnly: true }, { signal: controller.signal }),
        ]);
        if (!active || ticket !== generation.current) return;
        setDenied(false);setProfiles(registered.data.profiles || []); setVersions(saved.data.versions || []); setTotal(saved.data.pagination?.total || 0);
      } catch (failure) {
        if (!active || ticket !== generation.current || failure.name === 'AbortError') return;
        if (isAccessLoss(failure)) { setDenied(true); setProfiles([]); setVersions([]); setStatus(null); setTotal(0); }
        else if(clean){setProfiles([]);setVersions([]);setStatus(null);setTotal(0);}
        setError(failure.message || 'The template library could not be loaded.');
      } finally { if (active && ticket === generation.current) setLoading(false); }
    }
    load();
    return () => { active = false; controller.abort(); };
  }, [page, attempt, clean]);
  const visible = profiles.filter(profile => (!priority || profile.sourcePriority === priority)
    && [profileName(profile), profile.name, profile.sourceTaskId, profile.profileKey].some(value => String(value || '').toLowerCase().includes(search.trim().toLowerCase())));
  function create(profile) { navigate(`/tasks/templates?${new URLSearchParams({ new: '1', profile: profile.profileKey })}`); }
  function closeImport() { navigate('/tasks/templates'); setAttempt(value => value + 1); }
  const profileSection=<>
<SectionHeader title="Choose a workflow profile">Each profile preserves its source identity. Missing policy stays visible until you make an explicit decision.</SectionHeader>
      <div className="cts-toolbar"><div className="cts-search"><Search size={16} /><Input className="cts-input px-[11px]" aria-label="Search workflow profiles" placeholder="Search profiles or source codes" value={search} onChange={event => setSearch(event.target.value)} /></div><select className="cts-select" style={{ width: 150 }} aria-label="Filter profiles by source priority" value={priority} onChange={event => setPriority(event.target.value)}><option value="">All priorities</option>{['P1', 'P2', 'P3', 'P4'].map(value => <option key={value} value={value}>{value} priority</option>)}</select></div>
      {visible.length ? <div className="cts-profile-grid">{visible.map(profile => {
        const Icon = ICONS[profile.profileKey] || ListChecks;
        return <article className="cts-profile-card" key={profile.profileKey} data-testid={`profile-${profile.profileKey}`}><div className="cts-profile-top"><span className="cts-profile-icon"><Icon size={18} /></span><Pill tone={profile.sourcePriority === 'P1' ? 'amber' : 'neutral'}>{profile.sourcePriority}</Pill></div><div><h3>{profileName(profile)}</h3><p>{DESCRIPTIONS[profile.profileKey] || profile.description}</p></div><div className="cts-profile-footer"><span>{profile.sourceTaskId}</span><TextLink onClick={() => create(profile)}>Create draft</TextLink></div></article>;
      })}</div> : <EmptyState icon={Search} title="No profiles match this search">Try a workflow name or source task code.</EmptyState>}
</>;
  const savedSection=<>
<SectionHeader title="Saved templates" action={<Button variant="outline" onClick={() => setAttempt(value => value + 1)}><RefreshCw size={14} />Refresh</Button>}>The latest saved version of each template. Earlier versions stay available in its history.</SectionHeader>
      {versions.length ? <><div className="cts-table-wrap"><table className="cts-table"><thead><tr><th>Template</th><th>Workflow</th><th>Priority</th><th>{clean?'Work settings':'Policy readiness'}</th>{clean&&<th>Activities</th>}<th>Version</th><th><span className="sr-only">Open</span></th></tr></thead><tbody>{versions.map(version => <tr key={version.id}><td><span className="cts-row-title">{version.name || profileName(version)}</span><span className="cts-row-meta">{version.source?.fileName || 'Created in Studio'}{version.retiredAt ? ' · Retired' : ''}</span></td><td>{profileName(version)}</td><td><Pill>{version.priority || 'Unresolved'}</Pill></td><td><Pill tone={version.readiness?.policyComplete ? 'green' : 'amber'}>{version.readiness?.policyComplete ? (clean?'Settings ready':'Policy complete') : version.readiness ? `${version.readiness.missingPolicy?.length || 0} ${clean?'settings needed':'unresolved'}` : clean?'Check settings':'Validation required'}</Pill></td>{clean&&<td>{version.activityCount??'Not counted'}</td>}<td>v{version.version} <span className="cts-row-meta">{humanize(version.status)}</span></td><td><Button variant="ghost" onClick={() => navigate(canonicalLocation(version.templateId, version.id))}>{clean&&version.status!=='DRAFT'?'Open version':'Open draft'}<ChevronRight size={14} /></Button></td></tr>)}</tbody></table></div><div className="cts-pagination"><span>Page {page} · {total} saved templates</span><div className="cts-actions"><Button variant="outline" disabled={page === 1} onClick={() => setPage(value => value - 1)}><ArrowLeft size={14} />Previous</Button><Button variant="outline" disabled={page * 10 >= total} onClick={() => setPage(value => value + 1)}>Next<ArrowRight size={14} /></Button></div></div></>
        : <EmptyState icon={ClipboardList} title="Your first draft starts here">{clean?<>Choose a workflow profile or import the reviewed workbook. No draft is created automatically.<Button variant="outline" onClick={()=>setLibraryView('profiles')}>Choose workflow</Button></>:'Choose a workflow profile above, or import the reviewed workbook to prepare all 14 profiles. No draft is created automatically.'}</EmptyState>}
</>;
  if (denied) return <div className="cts"><div className="cts-shell"><Notice title="Template management access is no longer available" tone="error">{error} Private template data has been cleared.{clean&&<Button variant="outline" onClick={()=>{setDenied(false);setAttempt(v=>v+1);}}>Recheck access</Button>}</Notice></div></div>;
  return <div className="cts" data-testid="canonical-library"><div className="cts-shell">
    {(!preparingMaster&&(!importing || status?.importReady === false)) && <header className="cts-hero"><div><p className="cts-eyebrow">RetailOps / Tasks</p><h1>{clean?'Task Templates':'Template Studio'}</h1><p>{clean?'Create templates, review the activities and set up work.':'Turn operational work into clear, reviewable definitions. Start from a workflow profile or review the daily operations workbook.'}</p></div><div className="cts-actions">{!clean&&<Button variant="outline" onClick={() => navigate('/tasks/templates?taskSystem=existing')}><History size={15} />Existing templates</Button>}<Button disabled={loading||!status?.enabled||status.importReady===false} onClick={()=>navigate('/tasks/templates?master=1')}>Prepare all 14 templates</Button><Button variant="outline" disabled={loading || !status?.enabled || status.importReady === false} onClick={() => navigate('/tasks/templates?import=1')}><Upload size={15} />Import workbook</Button></div></header>}
    {error && <Notice title="Template Studio could not be refreshed" tone="error" action={<Button variant="outline" onClick={() => setAttempt(value => value + 1)}>Retry</Button>}>{error}</Notice>}
    {preparingMaster&&status?.enabled&&status.importReady!==false&&!denied?<MasterTemplateSetup onClose={closeImport}/>:importing && status?.enabled && status.importReady !== false && !denied ? <CanonicalImport onClose={closeImport} /> : loading ? <Loading>Loading workflow profiles and saved drafts</Loading> : !status?.enabled ? <EmptyState icon={LockKeyhole} title="Template Studio is unavailable">Draft governance is disabled or its required migration is unavailable.{!clean&&<Button variant="outline" onClick={() => navigate('/tasks/templates?taskSystem=existing')}>Open existing templates and history</Button>}</EmptyState> : <>
      <div className="cts-summary"><div className="cts-summary-item"><strong>{profiles.length}</strong><span>workflow profiles</span></div><div className="cts-summary-item"><strong>{total}</strong><span>saved templates</span></div><div className="cts-summary-note"><LockKeyhole size={14} />{clean?'Drafts require approved workflow policy before publication.':'Draft preparation is available. Execution remains inactive.'}</div></div>
      {status.importReady === false && <Notice title="Workbook import is not available yet" tone="locked">The import migration must be available before a workbook can be reviewed and committed. Manual draft editing remains available.</Notice>}
      {clean?<Tabs className="cts-r19-tabs" activeKey={libraryView} onChange={setLibraryView} items={[{key:'saved',label:'Saved templates',children:savedSection},{key:'profiles',label:'Workflow catalogue',children:profileSection}]}/>:<>{profileSection}{savedSection}<div className="cts-editor-footer"><p className="cts-help">Need a historical definition or its existing workflow?</p><Button variant="ghost" onClick={() => navigate('/tasks/templates?taskSystem=versioned')}><History size={14} />Earlier versioned templates</Button></div></>}

    </>}
  </div></div>;
}
