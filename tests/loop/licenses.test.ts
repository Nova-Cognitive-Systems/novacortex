import { describe, it, expect } from 'vitest';
import { isApacheCompatibleLicense } from '../../scripts/loop/lib/licenses.mjs';
import { addedHighCriticalIds } from '../../scripts/loop/lib/audit-advisories.mjs';

describe('license compatibility', () => {
  it('rejects GPL in an AND expression', () => {
    expect(isApacheCompatibleLicense('MIT AND GPL-3.0')).toBe(false);
  });

  it('accepts MIT OR Apache-2.0', () => {
    expect(isApacheCompatibleLicense('MIT OR Apache-2.0')).toBe(true);
  });
});

describe('audit advisory diff', () => {
  it('detects new advisory ids even when counts swap severity buckets', () => {
    const base = {
      vulnerabilities: {
        pkgA: { severity: 'high', via: [111] },
        pkgB: { severity: 'critical', via: [222] },
      },
    };
    const head = {
      vulnerabilities: {
        pkgA: { severity: 'high', via: [111] },
        pkgC: { severity: 'critical', via: [333] },
      },
    };
    expect(addedHighCriticalIds(base, head).sort()).toEqual(['333', 'pkgC']);
  });
});