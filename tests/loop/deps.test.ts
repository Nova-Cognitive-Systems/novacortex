import { describe, it, expect } from 'vitest';
import { diffAddedHighCritical, checkPostinstallScripts } from '../../scripts/loop/check-deps.mjs';

describe('deps check helpers', () => {
  it('counts new high/critical advisory ids, not raw severity totals', () => {
    const base = {
      vulnerabilities: { old: { severity: 'high', via: [1] } },
      metadata: { vulnerabilities: { high: 2, critical: 1 } },
    };
    const head = {
      vulnerabilities: { old: { severity: 'critical', via: [1] }, newPkg: { severity: 'critical', via: [9] } },
      metadata: { vulnerabilities: { high: 1, critical: 2 } },
    };
    expect(diffAddedHighCritical(base, head)).toBe(2);
  });

  it('flags a new postinstall script in package.json diff', () => {
    const diff = '+    "postinstall": "node evil.js",\n';
    expect(checkPostinstallScripts(diff, { allowPostinstall: false }).status).toBe('fail');
  });
});