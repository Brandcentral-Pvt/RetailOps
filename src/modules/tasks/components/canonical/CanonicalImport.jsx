import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, FileSpreadsheet, RefreshCw, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import tasksApi from '../../services/tasksApi';
import useUnsavedTemplate from '../../hooks/useUnsavedTemplate';
import { canonicalLocation, isAccessLoss, isUncertain, profileName, requestId } from '../../utils/canonicalStudio';
import { EmptyState, Loading, Notice, Pill, SectionHeader, SelectField } from './StudioUi';
import SourceReview from './SourceReview';

export default function CanonicalImport({ onClose, onComplete }) {
  const navigate = useNavigate();
  const [file, setFile] = useState(null), [preview, setPreview] = useState(null), [mappings, setMappings] = useState([]);
  const [selected, setSelected] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(null);
  const [pending, setPending] = useState(null), [result, setResult] = useState(null), [denied, setDenied] = useState(false), [outdated, setOutdated] = useState(false);
  const alive = useRef(true), lock = useRef(false), generation = useRef(0);
  const allowNavigation = useUnsavedTemplate(Boolean(pending), Boolean(pending));
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const deny = useCallback(failure => {
    setFile(null); setPreview(null); setMappings([]); setPending(null); setResult(null); setDenied(true); setError(failure.message || 'Your access is no longer available.');
  }, []);
  async function loadPreview() {
    if (!file || lock.current || pending) return;
    lock.current = true; setBusy(true); setError(null);
    const ticket = ++generation.current, location = window.location.pathname + window.location.search;
    const currentRequest = () => alive.current && ticket === generation.current && location === window.location.pathname + window.location.search;
    try {
      const response = await tasksApi.canonicalImportPreview(file, mappings.length ? mappings : undefined);
      if (!currentRequest()) return;
      setPreview(response.data); setSelected(response.data.profiles?.[0]?.profileKey || null); setOutdated(false);
    } catch (failure) {
      if (currentRequest()) { if (isAccessLoss(failure)) deny(failure); else setError(failure.message || 'The workbook could not be reviewed.'); }
    } finally { lock.current = false; if (currentRequest()) setBusy(false); }
  }
  async function commit(retry = false) {
    if (lock.current || !file || !preview || (!retry && (!preview.canCommit || outdated))) return;
    const command = retry ? pending : { requestId: requestId('import'), expectedRevision: 0, previewHash: preview.previewHash, ...(mappings.length ? { profileMappings: mappings } : {}) };
    if (!command) return;
    lock.current = true; setBusy(true); setError(null); setPending(command);
    const ticket = ++generation.current, location = window.location.pathname + window.location.search;
    const currentRequest = () => alive.current && ticket === generation.current && location === window.location.pathname + window.location.search;
    try {
      const response = await tasksApi.canonicalImportCommit(file, command);
      if (!currentRequest()) return;
      setResult(response.data); setPending(null); setPreview(null); setFile(null);
      onComplete?.(response.data);
    } catch (failure) {
      if (!currentRequest()) return;
      if (isAccessLoss(failure)) deny(failure);
      else {
        if (!isUncertain(failure)) setPending(null);
        if (failure.status === 409) setOutdated(true);
        setError(failure.message || 'The import outcome could not be confirmed. Retry the same import to recover its result.');
      }
    } finally { lock.current = false; if (currentRequest()) setBusy(false); }
  }
  const current = preview?.profiles?.find(profile => profile.profileKey === selected);
  const groups = preview?.groups?.filter(group => group.requiresMapping) || [];
  const disabled = busy || Boolean(pending);
  if (denied) return <Notice title="Template import access is no longer available" tone="error">{error}</Notice>;
  return <section aria-label="Workbook import" data-testid="canonical-import">
    <div className="cts-breadcrumb"><Button variant="ghost" disabled={busy || Boolean(pending)} onClick={onClose}><ArrowLeft size={14} />Template library</Button><span>/</span><span>Workbook import</span></div>
    <SectionHeader eyebrow="Workbook import" title={result ? 'Import completed' : 'Review the source before creating drafts'}>Import the reviewed daily operations workbook. Every profile keeps its source rows, file hash and unresolved policy.</SectionHeader>
    {error && <Notice title={pending ? 'Import outcome is not confirmed' : outdated ? 'The import preview needs to be refreshed' : 'Workbook review needs attention'} tone={pending || outdated ? 'warning' : 'error'} action={pending && <Button variant="outline" disabled={busy} onClick={() => commit(true)}><RefreshCw size={14} />Retry the same import</Button>}>{error}{pending && <p>The file and exact command are retained here. Another import cannot start until this outcome is resolved.</p>}</Notice>}
    {result ? <>
      <Notice title={`${result.createdCount || 0} drafts created · ${result.unchangedCount || 0} profiles reused`} tone="success">Published definitions and existing work were preserved. No task, schedule or external action was started.</Notice>
      {(result.profiles || []).map(profile => <div className="cts-import-result" key={profile.profileKey}><CheckCircle2 size={19} /><div><h3>{profileName(profile)}</h3><p>{profile.outcome === 'UNCHANGED' ? 'Existing source reused' : 'New draft created'}{profile.editedSinceImport ? ' · Your reviewed draft changes were preserved' : ''}</p></div><Button variant="outline" onClick={() => allowNavigation(() => navigate(canonicalLocation(profile.templateId, profile.versionId)))}>Review draft</Button></div>)}
      <Button variant="outline" onClick={onClose}>Return to template library</Button>
    </> : <>
      {!preview && <div className="cts-upload"><Upload size={30} /><h3>Select the daily operations workbook</h3><p>Excel workbook (.xlsx). The source is reviewed on the server before any draft is written.</p><input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" aria-label="Daily operations workbook" disabled={disabled} onChange={event => {
        const chosen = event.target.files?.[0] || null; setFile(chosen); setPreview(null); setMappings([]); setError(null); setResult(null); setOutdated(false);
      }} />{file && <p><strong>{file.name}</strong> · {(file.size / 1024).toFixed(0)} KB</p>}<Button disabled={!file || disabled} onClick={loadPreview}><FileSpreadsheet size={15} />{busy ? 'Reviewing workbook...' : 'Review workbook'}</Button></div>}
      {busy && !preview && <Loading>Validating source identities and current draft versions</Loading>}
      {preview && <>
        <div className="cts-summary"><div className="cts-summary-item"><strong>{preview.summary?.profileCount ?? preview.profiles?.length ?? 0}</strong><span>profiles</span></div><div className="cts-summary-item"><strong>{preview.summary?.rowCount ?? 0}</strong><span>source rows</span></div><div className="cts-summary-note"><FileSpreadsheet size={14} />{preview.file?.fileName}</div></div>
        {(preview.warnings || []).length > 0 && <Notice title="Source review notes" tone="warning"><ul className="cts-note-list">{preview.warnings.map((warning, index) => <li key={index}>{typeof warning === 'string' ? warning : warning.message}</li>)}</ul></Notice>}
        {groups.length > 0 && <div className="cts-editor-card" style={{ marginBottom: 20 }}><h3 className="cts-subheading">Resolve the report identities</h3><p className="cts-help" style={{ marginBottom: 16 }}>Both report workflows use source code DLY-0012. Choose the exact profile for each unrecognized source label; row order is never used to guess.</p>{groups.map(group => <SelectField key={group.groupKey} label={group.sourceMainTask} value={mappings.find(mapping => mapping.groupKey === group.groupKey)?.profileKey} options={[
          { value: 'ADS_WALLET_REPORT', label: 'Ads and wallet report' }, { value: 'GMS_DAILY_REPORT', label: 'Daily GMS report' },
        ]} disabled={disabled} onChange={profileKey => { setMappings(old => [...old.filter(mapping => mapping.groupKey !== group.groupKey), ...(profileKey ? [{ groupKey: group.groupKey, profileKey }] : [])]); setOutdated(true); }} />)}<Button variant="outline" disabled={disabled} onClick={loadPreview}>Review the mapped workbook</Button></div>}
        <div className="cts-import-grid"><nav className="cts-import-profiles" aria-label="Imported profiles">{(preview.profiles || []).map(profile => <button key={profile.profileKey} type="button" aria-current={selected === profile.profileKey} onClick={() => setSelected(profile.profileKey)}><span>{profileName(profile)}<small className="cts-inline-label" style={{ display: 'block' }}>{profile.sourceTaskId} · {profile.sourceRows?.length || 0} rows</small></span><Pill tone={profile.diff?.status === 'UNCHANGED' ? 'green' : 'amber'}>{profile.diff?.status === 'UNCHANGED' ? 'Unchanged' : profile.diff?.status === 'CHANGED' ? 'Changed' : 'New'}</Pill></button>)}</nav>
          <div className="cts-editor-card">{current ? <><SectionHeader title={profileName(current)}>{current.definition?.name || current.name}</SectionHeader><SourceReview key={current.profileKey} profile={current} file={preview.file} /></> : <EmptyState icon={FileSpreadsheet} title="Profile mapping is required">Resolve the source identity before reviewing a profile.</EmptyState>}</div>
        </div>
        <div className="cts-editor-footer"><div><p className="cts-help">All 14 profiles are imported together. Unchanged sources reuse their existing binding.</p><p className="cts-help">The exact reviewed file is checked again against current versions at commit.</p></div><div className="cts-actions"><Button variant="outline" disabled={disabled} onClick={loadPreview}><RefreshCw size={14} />Refresh preview</Button><Button disabled={disabled || !preview.canCommit || outdated} onClick={() => commit()}><Upload size={15} />{busy ? 'Importing...' : 'Import all 14 drafts'}</Button></div></div>
      </>}
    </>}
  </section>;
}
