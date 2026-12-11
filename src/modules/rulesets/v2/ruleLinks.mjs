// Canonical V2 rule deep-link. Legacy path-shaped URLs remain reserved for archive migration.
export function rulesetDetailUrl(id,runId) {
  const value = typeof id === 'string' ? id.trim() : '';
  const run = typeof runId==='string' ? runId.trim() : '';
  return value ? '/rule-sets?rule=' + encodeURIComponent(value)+(run?'&run='+encodeURIComponent(run):'') : '/rule-sets';
}
