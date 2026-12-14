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
});
