const templateId = template => template?.Id || template?.templateId;

/** A URL selects a view; only server metadata selects the template generation. */
export function isVersionedTemplate(template) {
  return template?.isReplacement === true;
}

export function templateDetailLocation(template, { versionId, action } = {}) {
  const id = templateId(template);
  if (!id) throw new Error('A template identity is required.');
  const params = new URLSearchParams();
  if (isVersionedTemplate(template)) {
    const selected = versionId || template.latestVersionId;
    if (selected) params.set('version', selected);
    if (['edit', 'clone', 'new-version'].includes(action)) params.set('action', action);
  }
  return `/tasks/templates/${encodeURIComponent(id)}${params.size ? `?${params}` : ''}`;
}

export function templateEditLocation(template, action = 'edit') {
  if (!['edit', 'clone'].includes(action)) throw new Error('Unsupported template action.');
  if (isVersionedTemplate(template)) return templateDetailLocation(template, { action });
  const id = templateId(template);
  if (!id) throw new Error('A template identity is required.');
  return `/tasks/templates?${new URLSearchParams({ taskSystem: 'existing', [action]: id })}`;
}

export function templateRunLocation(template) {
  // Published versions release through their version-pinned Studio contract.
  if (isVersionedTemplate(template)) return templateDetailLocation(template);
  const id = templateId(template);
  if (!id) throw new Error('A template identity is required.');
  return `/tasks/operations?${new URLSearchParams({ template: id, new: '1' })}`;
}
