// Canonical V2 rule deep-link. Legacy path-shaped URLs remain reserved for archive migration.
export function rulesetDetailUrl(id) {
  const value = typeof id === 'string' ? id.trim() : '';
  return value ? '/rule-sets?rule=' + encodeURIComponent(value) : '/rule-sets';
}
