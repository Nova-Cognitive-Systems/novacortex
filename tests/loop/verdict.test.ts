import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { evidenceText, makeRepo, repoRoot, runScript } from './fixture-repo.js';

const temps: string[] = [];

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);

function verdict(stage: 'fast' | 'deep' | 'second', overrides: Record<string, unknown> = {}) {
  return {
    ticket: 'P0.8',
    pr: 12,
    headSha: SHA,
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
    notes: 'na: port gate, regression, benchmark and auth checks do not apply to this fixture',
    ...overrides,
  };
}

function writeVerdicts(files: Record<string, unknown>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-verdicts-'));
  temps.push(dir);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), `${JSON.stringify(body, null, 2)}\n`);
  }
  return dir;
}

function run(dir: string, sha = SHA) {
  return runScript('scripts/loop/check-verdict.mjs', [
    '--pr', '12',
    '--sha', sha,
    '--ticket', 'P0.8',
    '--verdicts', dir,
    '--brief', path.join(repoRoot(), 'docs/loop/tickets/P0.8.md'),
  ]);
}

describe('verdict', () => {
  it('exits non-zero when no verdict directory is supplied', () => {
    const result = runScript('scripts/loop/check-verdict.mjs', ['--pr', '48', '--sha', SHA]);
    expect(result.code, result.stderr).not.toBe(0);
    expect(result.code).not.toBe(20);
    expect(result.json).toMatchObject({ name: 'verdict', approved: false });
    expect(evidenceText(result.json)).toMatch(/verdict/i);
  });

  it('rejects approve when a blocker finding is open', () => {
    const dir = writeVerdicts({
      'fast.json': verdict('fast', {
        findings: [{
          id: 'F-1',
          severity: 'blocker',
          category: 'security',
          file: 'scripts/loop/ci.mjs',
          line: 1,
          claim: 'open blocker',
          evidence: 'CI secrets entry',
          fix: 'remove the hit',
          blocking: true,
        }],
      }),
      'deep.json': verdict('deep'),
      'second.json': verdict('second'),
    });
    const result = run(dir);
    expect(result.json, result.stderr).toMatchObject({ approved: false, status: 'fail' });
    expect(result.code).toBe(1);
    expect(evidenceText(result.json)).toMatch(/blocker/i);
  });

  it('rejects a finding without evidence', () => {
    const dir = writeVerdicts({
      'fast.json': verdict('fast', {
        verdict: 'request_changes',
        findings: [{
          id: 'F-1',
          severity: 'minor',
          category: 'quality',
          file: 'scripts/loop/ci.mjs',
          line: 2,
          claim: 'missing evidence',
          evidence: '',
          fix: 'add evidence',
          blocking: false,
        }],
      }),
      'deep.json': verdict('deep'),
      'second.json': verdict('second'),
    });
    const result = run(dir);
    expect(result.json, result.stderr).toMatchObject({ approved: false, status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/evidence/i);
  });

  it('rejects a verdict for another SHA', () => {
    const dir = writeVerdicts({
      'fast.json': verdict('fast'),
      'deep.json': verdict('deep'),
      'second.json': verdict('second'),
    });
    const result = run(dir, OTHER_SHA);
    expect(result.json, result.stderr).toMatchObject({ approved: false, status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/sha/i);
  });

  it('rejects a set that is missing a required stage', () => {
    const dir = writeVerdicts({
      'fast.json': verdict('fast'),
      'deep.json': verdict('deep'),
    });
    const result = run(dir);
    expect(result.json, result.stderr).toMatchObject({ approved: false, status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/second/);
  });

  it('approves a complete set of valid verdicts', () => {
    const dir = writeVerdicts({
      'fast.json': verdict('fast'),
      'deep.json': verdict('deep'),
      'second.json': verdict('second'),
    });
    const result = run(dir);
    expect(result.json, result.stderr).toMatchObject({
      name: 'verdict',
      approved: true,
      status: 'pass',
      durationMs: expect.any(Number),
    });
    expect(result.code).toBe(0);
  });

  it('approves the latest round for this sha and ignores other history', () => {
    const dir = writeVerdicts({
      'fast-old.json': verdict('fast', { headSha: OTHER_SHA, round: 1, verdict: 'request_changes' }),
      'fast.json': verdict('fast', { round: 2 }),
      'deep.json': verdict('deep'),
      'second.json': verdict('second'),
    });
    writeFileSync(path.join(dir, 'broken.json'), '{ this is not json\n');
    const result = run(dir);
    expect(result.json, `${result.stderr}\n${evidenceText(result.json)}`).toMatchObject({
      approved: true,
      status: 'pass',
    });
    expect(result.code).toBe(0);
  });

  it('does not take the ticket id from a verdict file', () => {
    const fixture = makeRepo();
    temps.push(fixture.dir);
    fixture.git(['checkout', '-b', 'loop/P0.8-deep']);
    const dir = writeVerdicts({
      'fast.json': verdict('fast', { ticket: 'P0.7' }),
      'deep.json': verdict('deep', { ticket: 'P0.7' }),
      'second.json': verdict('second', { ticket: 'P0.7' }),
    });
    const result = runScript('scripts/loop/check-verdict.mjs', [
      '--pr', '12',
      '--sha', SHA,
      '--verdicts', dir,
      '--repo', fixture.dir,
      '--brief', path.join(repoRoot(), 'docs/loop/tickets/P0.8.md'),
    ]);
    expect(result.code, result.stderr).not.toBe(0);
    expect(result.code).not.toBe(20);
    expect(result.json, evidenceText(result.json)).toMatchObject({ approved: false, status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/P0\.7|ticket/);
  });

  it('reads required stages from the base brief', () => {
    const fixture = makeRepo();
    temps.push(fixture.dir);
    const narrow = `---
id: P0.8
size: S
securityRelevant: false
reviewStages: [fast]
scope:
  - "allowed.js"
protectedPathExceptions: []
---

# P0.8

## Files

- \`allowed.js\`
`;
    const wide = narrow.replace('reviewStages: [fast]', 'reviewStages: [fast, deep, second]');
    fixture.write('docs/loop/tickets/P0.8.md', narrow);
    fixture.commit('brief');
    fixture.branch();
    fixture.write('docs/loop/tickets/P0.8.md', wide);
    fixture.commit('widen stages');
    const dir = writeVerdicts({
      'fast.json': verdict('fast'),
    });
    const result = runScript('scripts/loop/check-verdict.mjs', [
      '--pr', '12',
      '--sha', SHA,
      '--ticket', 'P0.8',
      '--verdicts', dir,
      '--repo', fixture.dir,
      '--base', 'main',
    ]);
    expect(result.json, `${result.stderr}\n${evidenceText(result.json)}`).toMatchObject({
      approved: true,
      status: 'pass',
    });
    expect(result.code).toBe(0);
  });

  it('round2: a later valid verdict supersedes an invalid one for the same stage', () => {
    const bad = verdict('deep');
    delete (bad as { confidence?: string }).confidence;
    const dir = writeVerdicts({
      'deep-bad.json': bad,
      'fast.json': verdict('fast'),
      'deep.json': verdict('deep', { round: 2 }),
      'second.json': verdict('second'),
    });
    const result = run(dir);
    expect(result.json, `${result.stderr}\n${evidenceText(result.json)}`).toMatchObject({
      approved: true,
      status: 'pass',
    });
    expect(result.code).toBe(0);
    expect(evidenceText(result.json)).toMatch(/invalid|ignored/i);
  });

  it('round3: an invalid stage is ignored when a later valid set exists', () => {
    const odd = verdict('deep', { round: 1, stage: 'Deep' });
    const dir = writeVerdicts({
      'odd.json': odd,
      'fast.json': verdict('fast', { round: 2 }),
      'deep.json': verdict('deep', { round: 2 }),
      'second.json': verdict('second', { round: 1 }),
    });
    const result = run(dir);
    expect(result.json, `${result.stderr}\n${evidenceText(result.json)}`).toMatchObject({
      approved: true,
      status: 'pass',
    });
    expect(result.code).toBe(0);
  });

  it('round3: a fractional round is not an integer', () => {
    const dir = writeVerdicts({
      'fast.json': verdict('fast'),
      'deep.json': verdict('deep', { round: 1.5 }),
      'second.json': verdict('second'),
    });
    const result = run(dir);
    expect(result.json, result.stderr).toMatchObject({ approved: false, status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/integer/);
  });

  it('round2: the newest invalid verdict of a stage still fails the set', () => {
    const bad = verdict('deep', { round: 2 });
    delete (bad as { confidence?: string }).confidence;
    const dir = writeVerdicts({
      'deep.json': verdict('deep', { round: 1 }),
      'deep-bad.json': bad,
      'fast.json': verdict('fast'),
      'second.json': verdict('second'),
    });
    const result = run(dir);
    expect(result.json, result.stderr).toMatchObject({ approved: false, status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/confidence/);
  });

  it('round2: required stages come from the merge base when --base is omitted', () => {
    const fixture = makeRepo();
    temps.push(fixture.dir);
    const wide = `---
id: P0.8
size: M
securityRelevant: true
reviewStages: [fast, deep, second]
scope:
  - "allowed.js"
protectedPathExceptions: []
---

# P0.8

## Files

- \`allowed.js\`
`;
    const narrow = wide.replace('reviewStages: [fast, deep, second]', 'reviewStages: [fast]');
    fixture.write('docs/loop/tickets/P0.8.md', wide);
    fixture.commit('brief');
    fixture.git(['checkout', '-b', 'loop/P0.8-x']);
    fixture.write('docs/loop/tickets/P0.8.md', narrow);
    fixture.commit('narrow stages');
    const head = fixture.git(['rev-parse', 'HEAD']);
    const dir = writeVerdicts({
      'fast.json': verdict('fast', { headSha: head, pr: 48 }),
    });
    const result = runScript('scripts/loop/check-verdict.mjs', [
      '--pr', '48',
      '--sha', head,
      '--verdicts', dir,
      '--repo', fixture.dir,
    ]);
    expect(result.code, result.stderr).not.toBe(0);
    expect(result.code).not.toBe(20);
    expect(result.json, evidenceText(result.json)).toMatchObject({ approved: false, status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/deep|second/);
  });
});
