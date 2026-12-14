import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runScript } from './fixture-repo.js';

const temps: string[] = [];

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const SHA_P08 = 'a'.repeat(40);
const SHA_P06 = 'b'.repeat(40);
const SHA_K1 = 'c'.repeat(40);

function lineCount(text: string): number {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (body.length === 0) return 0;
  return body.split('\n').length;
}

describe('digest', () => {
  it('writes every section, stays within 70 lines, and contains the commit SHAs', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    mkdirSync(path.join(dir, 'verdicts'));
    const verdicts = [
      { ticket: 'P0.8', headSha: SHA_P08, stage: 'fast', verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.6', headSha: SHA_P06, stage: 'fast', verdict: 'approve', riskFlags: [] },
      { ticket: 'K.1', headSha: SHA_K1, stage: 'second', verdict: 'approve', riskFlags: ['touches-auth'] },
    ];
    verdicts.forEach((verdict, index) => {
      writeFileSync(path.join(dir, 'verdicts', `${index}.json`), `${JSON.stringify(verdict, null, 2)}\n`);
    });
    const batch = {
      date: '2026-12-14',
      gateStatus: 'na',
      baselineName: 'B-old',
      base: { total: 'na', F: 'na', P: 'na', T: 'na', Z: 'na', p95: 'na' },
      now: { total: 'na', F: 'na', P: 'na', T: 'na', Z: 'na', p95: 'na' },
      delta: { total: 'na', F: 'na', P: 'na', T: 'na', Z: 'na', p95: 'na' },
      portGate: { ported: 0, deviating: 0, open: 40 },
      regression: 'na',
      missedBlockers: 0,
      sample: 'P0.8',
      separateApprovals: 'pricing page, release, tag, publication, paid benchmark runs, knownDeviations, deployment acceptance',
      openItems: [],
      prs: [
        {
          ticket: 'P0.8',
          size: 'M',
          rounds: 1,
          fast: 'approve',
          deep: 'approve',
          second: 'approve',
          ci: 'pass',
          link: 'https://github.com/Nova-Cognitive-Systems/novacortex/pull/101',
          summary: 'Review loop scaffold.',
          riskFlags: 'none',
        },
        {
          ticket: 'P0.6',
          size: 'M',
          rounds: 1,
          fast: 'approve',
          deep: 'approve',
          second: 'na',
          ci: 'pass',
          link: 'https://github.com/Nova-Cognitive-Systems/novacortex/pull/102',
          summary: 'Benchmark harness.',
          riskFlags: 'none',
        },
        {
          ticket: 'K.1',
          size: 'M',
          rounds: 1,
          fast: 'approve',
          deep: 'approve',
          second: 'approve',
          ci: 'pass',
          link: 'https://github.com/Nova-Cognitive-Systems/novacortex/pull/103',
          summary: 'Skeleton image.',
          riskFlags: 'touches-auth',
        },
      ],
    };
    writeFileSync(path.join(dir, 'batch.json'), `${JSON.stringify(batch, null, 2)}\n`);
    const out = path.join(dir, 'digest-B1a.md');

    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B1a', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(out), result.stderr).toBe(true);
    const text = readFileSync(out, 'utf8');
    expect(text).toMatch(/\*\*Decision:\*\*/);
    expect(text).toMatch(/^## PRs/m);
    expect(text).toMatch(/^## Summary of changes/m);
    expect(text).toMatch(/^## Metrics/m);
    expect(text).toMatch(/^## Risk flags/m);
    expect(text).toMatch(/^## Escalated and open items/m);
    expect(text).toMatch(/^## Sample/m);
    expect(text).toMatch(/^## Approval forms/m);
    expect(text).toMatch(/none/);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
    expect(text).toContain(SHA_P08);
    expect(text).toContain(SHA_P06);
    expect(text).toContain(SHA_K1);
  });

  it('uses the later round SHA and leaves a request_changes set out of the approve table', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    mkdirSync(path.join(dir, 'verdicts'));
    const oldSha = 'd'.repeat(40);
    const newSha = 'e'.repeat(40);
    const verdicts = [
      { ticket: 'P0.8', headSha: oldSha, stage: 'fast', round: 1, verdict: 'request_changes', riskFlags: ['touches-scope'] },
      { ticket: 'P0.8', headSha: newSha, stage: 'fast', round: 2, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: newSha, stage: 'deep', round: 1, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: newSha, stage: 'second', round: 1, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.6', headSha: SHA_P06, stage: 'fast', round: 1, verdict: 'request_changes', riskFlags: ['touches-scope'] },
    ];
    verdicts.forEach((verdict, index) => {
      writeFileSync(path.join(dir, 'verdicts', `${index}.json`), `${JSON.stringify(verdict, null, 2)}\n`);
    });
    mkdirSync(path.join(dir, 'reports'));
    writeFileSync(path.join(dir, 'reports', 'P0.8.json'), `${JSON.stringify({
      ticket: 'P0.8',
      checks: [{ name: 'unit', status: 'fail' }],
    })}\n`);
    const batch = {
      date: '2026-12-14',
      gateStatus: 'na',
      baselineName: 'B-old',
      base: { total: 'na', F: 'na', P: 'na', T: 'na', Z: 'na', p95: 'na' },
      now: { total: 'na', F: 'na', P: 'na', T: 'na', Z: 'na', p95: 'na' },
      delta: { total: 'na', F: 'na', P: 'na', T: 'na', Z: 'na', p95: 'na' },
      portGate: { ported: 0, deviating: 0, open: 40 },
      regression: 'na',
      missedBlockers: 0,
      sample: 'P0.8',
      separateApprovals: 'none',
      openItems: [],
      prs: [
        {
          ticket: 'P0.8',
          size: 'M',
          rounds: 1,
          fast: 'approve',
          deep: 'approve',
          second: 'approve',
          ci: 'pass',
          link: 'https://github.com/Nova-Cognitive-Systems/novacortex/pull/101',
          summary: 'Review loop scaffold.',
          riskFlags: 'none',
        },
        {
          ticket: 'P0.6',
          size: 'M',
          rounds: 1,
          fast: 'approve',
          deep: 'approve',
          second: 'approve',
          ci: 'pass',
          link: 'https://github.com/Nova-Cognitive-Systems/novacortex/pull/102',
          summary: 'Benchmark harness.',
          riskFlags: 'none',
        },
      ],
    };
    writeFileSync(path.join(dir, 'batch.json'), `${JSON.stringify(batch, null, 2)}\n`);
    const out = path.join(dir, 'digest-B1b.md');
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B1b', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(text).toContain(newSha);
    expect(text).toMatch(/fail/);
    expect(table).not.toContain(newSha);
    expect(table).not.toContain(oldSha);
    expect(table).not.toMatch(/\| P0\.6 \|/);
    expect(text).toMatch(/request_changes/);
    expect(text).toMatch(/touches-scope/);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  function writeBatch(dir: string, prs: Array<Record<string, unknown>>, verdicts: Array<Record<string, unknown>>): string {
    mkdirSync(path.join(dir, 'verdicts'), { recursive: true });
    verdicts.forEach((verdict, index) => {
      writeFileSync(path.join(dir, 'verdicts', `${index}.json`), `${JSON.stringify(verdict, null, 2)}\n`);
    });
    const batch = {
      date: '2026-12-14',
      gateStatus: 'na',
      baselineName: 'B-old',
      base: { total: 'na', F: 'na', P: 'na', T: 'na', Z: 'na', p95: 'na' },
      now: { total: 'na', F: 'na', P: 'na', T: 'na', Z: 'na', p95: 'na' },
      delta: { total: 'na', F: 'na', P: 'na', T: 'na', Z: 'na', p95: 'na' },
      portGate: { ported: 0, deviating: 0, open: 40 },
      regression: 'na',
      missedBlockers: 0,
      sample: 'P0.8',
      separateApprovals: 'none',
      openItems: [],
      prs,
    };
    writeFileSync(path.join(dir, 'batch.json'), `${JSON.stringify(batch, null, 2)}\n`);
    return path.join(dir, 'digest-round2.md');
  }

  function prRow(ticket: string, sha = SHA_P08): Record<string, unknown> {
    return {
      ticket,
      size: 'M',
      rounds: 1,
      fast: 'approve',
      deep: 'approve',
      second: 'approve',
      ci: 'pass',
      sha,
      link: 'https://github.com/Nova-Cognitive-Systems/novacortex/pull/101',
      summary: 'Review loop scaffold.',
      riskFlags: 'none',
    };
  }

  it('round2: verdicts for different commits are not one approve set', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const oldSha = 'd'.repeat(40);
    const newSha = 'e'.repeat(40);
    const out = writeBatch(dir, [prRow('P0.8', newSha)], [
      { ticket: 'P0.8', headSha: newSha, stage: 'fast', round: 3, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: oldSha, stage: 'deep', round: 1, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: oldSha, stage: 'second', round: 1, verdict: 'approve', riskFlags: [] },
    ]);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B2', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).not.toMatch(/approve \/ approve \/ approve/);
    expect(text).toContain(newSha);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  it('round2: a fast-only approve is not listed as an approved pull request', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const out = writeBatch(dir, [prRow('P0.8')], [
      { ticket: 'P0.8', headSha: SHA_P08, stage: 'fast', round: 1, verdict: 'approve', riskFlags: [] },
    ]);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B2', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).not.toMatch(/approve \/ na \/ na/);
    expect(text).toContain(SHA_P08);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  it('round2: a pull request without a verdict file is not copied from the batch', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const out = writeBatch(dir, [prRow('P0.8')], []);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B2', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).not.toMatch(/approve \/ approve \/ approve/);
    expect(text).toMatch(/no verdict|missing/);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  it('round2: a report for another commit does not fill the CI cell', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const sha = 'e'.repeat(40);
    const other = 'f'.repeat(40);
    const out = writeBatch(dir, [prRow('P0.8', sha)], [
      completeVerdict('fast', sha),
      completeVerdict('deep', sha),
      completeVerdict('second', sha),
    ]);
    mkdirSync(path.join(dir, 'reports'));
    writeFileSync(path.join(dir, 'reports', 'P0.8.json'), `${JSON.stringify({
      ticket: 'P0.8',
      headSha: other,
      checks: [{ name: 'unit', status: 'fail' }],
    })}\n`);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B2', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).toContain(sha);
    expect(table).not.toMatch(/\| fail \|/);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  it('round3: the batch sha wins over approvals on another commit', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const approved = 'a'.repeat(40);
    const listed = 'b'.repeat(40);
    const out = writeBatch(dir, [prRow('P0.8', listed)], [
      { ticket: 'P0.8', headSha: approved, stage: 'fast', round: 1, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: approved, stage: 'deep', round: 1, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: approved, stage: 'second', round: 1, verdict: 'approve', riskFlags: [] },
    ]);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B3', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).not.toMatch(/approve \/ approve \/ approve/);
    expect(text).toContain(listed);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  it('round3: a tied request_changes round is not hidden by file order', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const approved = 'c'.repeat(40);
    const changed = 'd'.repeat(40);
    const row = prRow('P0.8', approved);
    delete row.sha;
    const out = writeBatch(dir, [row], [
      { ticket: 'P0.8', headSha: approved, stage: 'fast', round: 2, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: approved, stage: 'deep', round: 1, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: approved, stage: 'second', round: 1, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: changed, stage: 'deep', round: 2, verdict: 'request_changes', riskFlags: ['touches-scope'] },
    ]);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B3', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).not.toMatch(/approve \/ approve \/ approve/);
    expect(text).toMatch(/request_changes/);
    expect(text).toContain(changed);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  it('round3: an approve set with a blocker or an unverified check is not listed', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const sha = 'e'.repeat(40);
    const out = writeBatch(dir, [prRow('P0.8', sha)], [
      {
        ticket: 'P0.8',
        headSha: sha,
        stage: 'fast',
        round: 1,
        verdict: 'approve',
        findings: [{ id: 'F-1', severity: 'blocker', blocking: true, summary: 'open blocker' }],
        checks: { spec: 'unverified' },
        riskFlags: [],
      },
      { ticket: 'P0.8', headSha: sha, stage: 'deep', round: 1, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: sha, stage: 'second', round: 1, verdict: 'approve', riskFlags: [] },
    ]);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B3', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).not.toMatch(/approve \/ approve \/ approve/);
    expect(text).toMatch(/blocker|unverified/);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  it('round3: an unreadable verdict file is an open item', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const out = writeBatch(dir, [prRow('P0.8')], []);
    writeFileSync(path.join(dir, 'verdicts', 'broken.json'), '{\n');
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B3', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    expect(text).toMatch(/unreadable/);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  it('round3: a failing CI report keeps an otherwise approved PR out of the table', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const sha = 'f'.repeat(40);
    const out = writeBatch(dir, [prRow('P0.8', sha)], [
      { ticket: 'P0.8', headSha: sha, stage: 'fast', round: 1, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: sha, stage: 'deep', round: 1, verdict: 'approve', riskFlags: [] },
      { ticket: 'P0.8', headSha: sha, stage: 'second', round: 1, verdict: 'approve', riskFlags: [] },
    ]);
    mkdirSync(path.join(dir, 'reports'));
    writeFileSync(path.join(dir, 'reports', 'P0.8.json'), `${JSON.stringify({
      ticket: 'P0.8',
      headSha: sha,
      checks: [{ name: 'unit', status: 'fail' }],
    })}\n`);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B3', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).not.toMatch(/approve \/ approve \/ approve/);
    expect(text).toContain(sha);
    expect(text).toMatch(/fail/);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  function completeVerdict(stage: string, sha: string, overrides: Record<string, unknown> = {}) {
    return {
      ticket: 'P0.8',
      pr: 48,
      headSha: sha,
      round: 1,
      stage,
      model: 'grok-4.7',
      verdict: 'approve',
      checks: {
        spec: 'pass',
        testsFirst: 'pass',
        portGate: 'na',
        regression: 'na',
        benchmark: 'na',
        secrets: 'pass',
        authNamespace: 'na',
        authorship: 'pass',
        scope: 'pass',
        honesty: 'pass',
      },
      findings: [],
      riskFlags: [],
      benchmarkDelta: { tier1Total: 0, byType: {}, baseline: 'B-old' },
      confidence: 'high',
      notes: 'ok',
      ...overrides,
    };
  }

  it('round4: an approve set that fails the verdict schema is not listed', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const sha = 'a'.repeat(40);
    const deep = completeVerdict('deep', sha);
    delete (deep as { checks?: unknown }).checks;
    delete (deep as { confidence?: unknown }).confidence;
    const out = writeBatch(dir, [prRow('P0.8', sha)], [
      completeVerdict('fast', sha),
      deep,
      completeVerdict('second', sha),
    ]);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B4', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).not.toMatch(/approve \/ approve \/ approve/);
    expect(text).toMatch(/checks|confidence|required/i);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  it('round4: an approve with an empty finding evidence is not listed', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const sha = 'b'.repeat(40);
    const fast = completeVerdict('fast', sha, {
      findings: [{
        id: 'F-9',
        severity: 'minor',
        category: 'quality',
        file: 'scripts/loop/digest.mjs',
        line: 1,
        claim: 'gap',
        evidence: '',
        fix: 'fill it',
        blocking: false,
      }],
    });
    const out = writeBatch(dir, [prRow('P0.8', sha)], [
      fast,
      completeVerdict('deep', sha),
      completeVerdict('second', sha),
    ]);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B4', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).not.toMatch(/approve \/ approve \/ approve/);
    expect(text).toMatch(/evidence/i);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });

  it('round5: a ticket with no brief is an open item and the digest is still written', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-'));
    temps.push(dir);
    const missingSha = 'c'.repeat(40);
    const keptSha = 'd'.repeat(40);
    const out = writeBatch(dir, [prRow('X.9', missingSha), prRow('P0.8', keptSha)], [
      completeVerdict('fast', missingSha, { ticket: 'X.9' }),
      completeVerdict('deep', missingSha, { ticket: 'X.9' }),
      completeVerdict('second', missingSha, { ticket: 'X.9' }),
      completeVerdict('fast', keptSha),
      completeVerdict('deep', keptSha),
      completeVerdict('second', keptSha),
    ]);
    const result = runScript('scripts/loop/digest.mjs', ['--batch', 'B5', '--input', dir, '--out', out]);
    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(out), result.stderr).toBe(true);
    const text = readFileSync(out, 'utf8');
    const table = text.split('## Summary of changes')[0] ?? '';
    expect(table).toContain(keptSha);
    expect(table).not.toContain(missingSha);
    expect(text).toMatch(/ticket brief not found/);
    expect(lineCount(text)).toBeLessThanOrEqual(70);
  });
});
