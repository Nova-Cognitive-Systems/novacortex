/** Collect high/critical vulnerability keys from npm audit --json output. */
export function highCriticalAdvisoryIds(audit) {
  const ids = new Set();
  const vulns = audit.vulnerabilities ?? {};
  for (const [name, entry] of Object.entries(vulns)) {
    const sev = String(entry.severity ?? '').toLowerCase();
    if (sev !== 'high' && sev !== 'critical') continue;
    ids.add(name);
    for (const via of entry.via ?? []) {
      if (typeof via === 'object' && via.source) ids.add(String(via.source));
      else if (typeof via === 'number') ids.add(String(via));
    }
  }
  return ids;
}

export function addedHighCriticalIds(baseAudit, headAudit) {
  const baseIds = highCriticalAdvisoryIds(baseAudit);
  const headIds = highCriticalAdvisoryIds(headAudit);
  const added = [];
  for (const id of headIds) {
    if (!baseIds.has(id)) added.push(id);
  }
  return added;
}