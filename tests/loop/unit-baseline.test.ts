import { describe, it, expect } from 'vitest';
import { evaluateUnitBaseline } from '../../scripts/loop/unit-baseline.mjs';

describe('evaluateUnitBaseline', () => {
  it('fails when a file passes on base but fails on head', () => {
    const result = evaluateUnitBaseline(
      {
        failedFiles: ['/repo/tests/api/foo.test.ts'],
        passedFiles: [],
        touchedFiles: ['/repo/tests/api/foo.test.ts'],
      },
      {
        failedFiles: [],
        passedFiles: ['/repo/tests/api/foo.test.ts'],
        touchedFiles: ['/repo/tests/api/foo.test.ts'],
      },
    );
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/passed on base/i);
  });

  it('fails when a new file fails on head that did not fail on base', () => {
    const result = evaluateUnitBaseline(
      {
        failedFiles: ['/repo/tests/loop/new.test.ts'],
        passedFiles: [],
        touchedFiles: ['/repo/tests/loop/new.test.ts'],
      },
      { failedFiles: [], passedFiles: [], touchedFiles: [] },
    );
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/new failing/i);
  });

  it('passes when head failures are the same set as on base', () => {
    const file = '/repo/tests/api/api-integration.test.ts';
    const result = evaluateUnitBaseline(
      { failedFiles: [file], passedFiles: [], touchedFiles: [file] },
      { failedFiles: [file], passedFiles: [], touchedFiles: [file] },
    );
    expect(result.status).toBe('pass');
    expect(result.evidence).not.toMatch(/all tests passed/i);
  });

  it('lists live-stack files as na in evidence when failures are unchanged', () => {
    const file = '/repo/tests/api/api-integration.test.ts';
    const skipped = '/repo/tests/api/live-only.test.ts';
    const result = evaluateUnitBaseline(
      {
        failedFiles: [file],
        passedFiles: [],
        touchedFiles: [file],
        notRunFiles: [skipped],
      },
      { failedFiles: [file], passedFiles: [], touchedFiles: [file] },
    );
    expect(result.status).toBe('pass');
    expect(result.evidence).toMatch(/live stack not available/);
    expect(result.evidence).toContain('live-only.test.ts');
  });
});