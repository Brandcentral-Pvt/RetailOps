import { useState } from 'react';
import { FileSpreadsheet, ShieldCheck } from 'lucide-react';
import { displayValue, gapLabel, humanize } from '../../utils/canonicalStudio';
import { Notice, Pill } from './StudioUi';

const text = value => typeof value === 'string' ? value : value?.message || value?.text || humanize(value?.code);
const rowsLabel = rows => Array.isArray(rows) && rows.length ? `Rows ${rows[0]}${rows.length > 1 ? ` to ${rows.at(-1)}` : ''}` : 'Source row not specified';

export default function SourceReview({ profile, file, compact = false }) {
  const [tab, setTab] = useState('gaps');
  if (!profile) return null;
  const gaps = profile.unresolvedFields || profile.unresolved || [];
  const rules = profile.proseRules || [];
  const fields = profile.importedFields || [];
  const changes = profile.diff?.changes || [];
  const totalChanges = profile.diff?.totalChanges ?? changes.length;
  return <div className="cts-source-review">
    {file && <div className="cts-file-meta"><FileSpreadsheet size={22} /><div><strong>{file.fileName}</strong><span className="cts-help">{file.sheet} · {rowsLabel(profile.sourceRows)}</span></div></div>}
    <div className="cts-source-tabs" aria-label="Source review sections">
      {[['gaps', 'Unresolved fields', gaps.length], ['facts', 'Workbook values', fields.length], ['rules', 'Source instructions', rules.length], ['suggestions', 'Suggestions', (profile.suggestions || []).length], ...(!compact ? [['diff', 'Import changes', totalChanges]] : [])].map(([key, label, count]) => <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>{label} <span aria-hidden="true">({count})</span></button>)}
    </div>
    {tab === 'gaps' && <>
      <Notice title="Source gaps stay unresolved" tone="warning">An empty workbook field remains empty. The draft editor records reviewed policy separately from these source values.</Notice>
      {gaps.length ? <ul className="cts-note-list">{gaps.map((gap, index) => <li key={index}><strong>{gap.message || gapLabel(gap.field || gap)}</strong>{gap.sourceRows?.length > 0 && <div className="cts-inline-label">{rowsLabel(gap.sourceRows)}</div>}</li>)}</ul>
        : <p className="cts-help">No source-specific gaps were returned. Review the draft validation result for remaining policy requirements.</p>}
    </>}
    {tab === 'facts' && <>
      <p className="cts-help">Exact workbook values are retained for review. Owner and reviewer labels do not assign users.</p>
      <div className="cts-source-fields">{fields.length ? fields.map((field, index) => <details className="cts-source-details" key={field.column || index}><summary>{field.column ? `${field.column} · ` : ''}{humanize(field.field || field.label)} <span className="cts-help">{(field.values || []).length} source values</span></summary><div>
        <table className="cts-table"><thead><tr><th>Source row</th><th>Original value</th></tr></thead><tbody>{(field.values || []).map((value, rowIndex) => <tr key={`${value.row}-${rowIndex}`}><td>{value.row}</td><td>{value.value === '' || value.value === null ? 'Blank in source' : String(value.value)}</td></tr>)}</tbody></table>
      </div></details>) : <p className="cts-help">No field ledger is available for this manually created draft.</p>}</div>
      {profile.sourceRowsDetail?.length > 0 && <details className="cts-source-details"><summary>Row grouping and merged cells</summary><div className="cts-table-wrap"><table className="cts-table"><thead><tr><th>Source row</th><th>Resolved subtask</th><th>Continuation source</th></tr></thead><tbody>{profile.sourceRowsDetail.map(row => <tr key={row.row}><td>{row.row}</td><td>{row.resolvedSubTask || 'Blank in source'}</td><td>{row.mergedFrom ? `Merged from ${row.mergedFrom}` : 'Own cell'}</td></tr>)}</tbody></table></div></details>}
    </>}
    {tab === 'rules' && <>
      <Notice title="Instructions require an explicit policy decision" tone="info">These excerpts preserve the source. They do not set a live schedule, choose a person or execute an external action.</Notice>
      {rules.map((rule, index) => <div className="cts-source-rule" key={index}><Pill>{humanize(rule.kind)}</Pill><p style={{ marginTop: 7 }}>{rule.text}</p><small>Row {rule.row}{rule.column ? ` · Column ${rule.column}` : ''}</small></div>)}
      {!rules.length && <p className="cts-help">No separate prose rules were returned.</p>}
    </>}
    {tab === 'suggestions' && <>
      <Notice title="Suggestions have not been applied" tone="info">Review each suggestion before entering a policy value. Suggestions never resolve missing source policy automatically.</Notice>
      <ul className="cts-note-list">{(profile.suggestions || []).map((suggestion, index) => <li key={index}>{text(suggestion)}{suggestion.sourceRows && <div className="cts-inline-label">{rowsLabel(suggestion.sourceRows)}</div>}</li>)}</ul>
      {!profile.suggestions?.length && <p className="cts-help">No suggestions were generated.</p>}
    </>}
    {tab === 'diff' && <>
      {totalChanges > changes.length && <Notice title={`Showing ${changes.length} of ${totalChanges} source changes`} tone="warning">The comparison is limited to its first changes. Review the full uploaded fields in Workbook values and the earlier version's source history before importing.</Notice>}
      {changes.some(change => change.truncated) && <p className="cts-help">Long fields show an excerpt around the change. The full values remain in Workbook values and the earlier version's source history.</p>}
      {changes.length ? <div className="cts-table-wrap"><table className="cts-table"><thead><tr><th>Field</th><th>Previous source</th><th>Uploaded source</th></tr></thead><tbody>{changes.map((change, index) => <tr key={index}><td>{humanize(change.field || change.path)}{change.sourceRows && <div className="cts-inline-label">{rowsLabel(change.sourceRows)}</div>}</td><td>{displayValue(change.before)}</td><td>{displayValue(change.after)}</td></tr>)}</tbody></table></div>
        : <Notice title={profile.diff?.status === 'UNCHANGED' ? 'This source is unchanged' : 'No earlier imported source to compare'} tone={profile.diff?.status === 'UNCHANGED' ? 'success' : 'info'}>{profile.diff?.status === 'UNCHANGED' ? 'The existing source binding will be reused. Reviewed edits in the draft remain intact.' : 'Import will create a draft with a traceable source record.'}</Notice>}
    </>}
    {file?.sha256 && <details className="cts-source-details"><summary><ShieldCheck size={14} style={{ display: 'inline', marginRight: 7 }} />File provenance</summary><div><p className="cts-hash">SHA-256: {file.sha256}</p></div></details>}
  </div>;
}
