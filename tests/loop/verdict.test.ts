import { describe, it, expect } from 'vitest';
import {
  validateVerdict,
  evaluateVerdictApproval,
} from '../../scripts/loop/check-verdict.mjs';

const SHA = 'a'.repeat(40);

function baseVerdict(overrides: Record<string, unknown> = {}) {
  return {
    ticket: 'P0.8',
    pr: 1,
    headSha: SHA,
    round: 1,
    stage: 'fast',
    model: 'grok-4.7',
    verdict: 'approve',
    checks: {
      spec: 'pass',
      testsFirst: 'pass',
      portGate: 'na',
      regression: 'na',
      benchmark: 'na',
      secrets: 'pass',
      authNamespace: 'pass',
      authorship: 'pass',
      scope: 'pass',
      honesty: 'pass',
    },
    findings: [],
    riskFlags: [],
    benchmarkDelta: { tier1Total: 0, byType: {}, baseline: 'B-old' },
    confidence: 'high',
    notes: '',
    ...overrides,
  };
}

describe('validateVerdict', () => {
  it('rejects approve with an open blocker finding', () => {
    const v = baseVerdict({
      findings: [
        {
          id: 'F-1',
          severity: 'blocker',
          category: 'spec',
          file: 'x.ts',
          line: 1,
          claim: 'wrong',
          evidence: 'quote',
          fix: 'fix it',
          blocking: true,
        },
      ],
    });
    const result = validateVerdict(v);
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toMatch(/blocker|approve/i);
  });

  it('rejects a finding without evidence', () => {
    const v = baseVerdict({
      verdict: 'request_changes',
      findings: [
        {
          id: 'F-1',
          severity: 'major',
          category: 'spec',
          file: 'x.ts',
          line: 1,
          claim: 'wrong',
          evidence: '',
          fix: 'fix',
          blocking: true,
        },
      ],
    });
    const result = validateVerdict(v);
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toMatch(/evidence/i);
  });

  it('rejects verdict for wrong SHA', () => {
    const v = baseVerdict({ headSha: 'b'.repeat(40) });
    const result = validateVerdict(v, { expectedSha: SHA });
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toMatch(/sha/i);
  });
});

describe('evaluateVerdictApproval', () => {
  it('fails when a required stage is missing', () => {
    const verdicts = [baseVerdict({ stage: 'fast' })];
    const result = evaluateVerdictApproval({
      sha: SHA,
      ticketId: 'P0.8',
      ticketSize: 'M',
      securityRelevant: true,
      verdicts,
    });
    expect(result.approved).toBe(false);
    expect(result.errors.join(' ')).toMatch(/deep|second|stage/i);
  });

  it('ignores verdicts for other tickets or SHAs', () => {
    const verdicts = [
      baseVerdict({ stage: 'fast', ticket: 'K.2', headSha: 'b'.repeat(40) }),
      baseVerdict({ stage: 'fast' }),
    ];
    const result = evaluateVerdictApproval({
      sha: SHA,
      ticketId: 'P0.8',
      ticketSize: 'S',
      securityRelevant: false,
      verdicts,
    });
    expect(result.approved).toBe(true);
    expect(result.requiredStages).toEqual(['fast']);
  });

  it('approves when fast, deep and second are valid approve for this SHA', () => {
    const verdicts = [
      baseVerdict({ stage: 'fast' }),
      baseVerdict({ stage: 'deep', round: 1 }),
      baseVerdict({ stage: 'second', round: 1 }),
    ];
    const result = evaluateVerdictApproval({
      sha: SHA,
      ticketId: 'P0.8',
      ticketSize: 'M',
      securityRelevant: true,
      verdicts,
    });
    expect(result.approved).toBe(true);
  });
});