import { describe, it, expect } from 'vitest';
import { diffAddedHighCritical, checkPostinstallScripts } from '../../scripts/loop/check-deps.mjs';

describe('deps check helpers', () => {
  it('detects added high or critical advisories from audit metadata', () => {
    const base = { metadata: { vulnerabilities: { high: 2, critical: 1 } } };
    const head = { metadata: { vulnerabilities: { high: 3, critical: 1 } } };
    expect(diffAddedHighCritical(base, head)).toBe(1);
  });

  it('flags a new postinstall script in package.json diff', () => {
    const diff = '+    "postinstall": "node evil.js",\n';
    expect(checkPostinstallScripts(diff, { allowPostinstall: false }).status).toBe('fail');
  });
});