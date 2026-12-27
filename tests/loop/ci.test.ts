import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  type GitRepo,
  evidenceText,
  lines,
  makeRepo,
  readReport,
  repoRoot,
  runScript,
} from './fixture-repo.js';

const repos: GitRepo[] = [];
const temps: string[] = [];

afterEach(() => {
  while (repos.length) repos.pop()?.cleanup();
  while (temps.length) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function quotingEnv(): NodeJS.ProcessEnv {
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.quotePath',
    GIT_CONFIG_VALUE_0: 'true',
  };
}

function repo(): GitRepo {
  const created = makeRepo();
  repos.push(created);
  return created;
}

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-out-'));
  temps.push(dir);
  return dir;
}

const BRIEF = `---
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

- \`allowed.js\` (fixture)
`;

function commitBrief(fixture: GitRepo): void {
  fixture.write('docs/loop/tickets/P0.8.md', BRIEF);
  fixture.commit('add brief');
}

describe('tests-first', () => {
  it('is red when the first commit changes code', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/ok.test.mjs', greenTest);
    fixture.write('src/code.mjs', 'export function code() { return 1; }\n');
    fixture.commit('test(P0.8): add failing acceptance tests');

    const result = runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(result.code).toBe(1);
    expect(evidenceText(result.json)).toMatch(/src\/code\.mjs|code/);
  });

  it('is red when the acceptance tests are already green', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/ok.test.mjs', greenTest);
    fixture.commit('test(P0.8): add failing acceptance tests');

    const result = runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/green/i);
  });

  it('is red when the first commit message is not test(<id>)', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/missing.test.mjs', redTest);
    fixture.commit('feat(P0.8): add tests');

    const result = runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/test\(P0\.8\)|message|subject/);
  });

  it('passes when the first commit is only tests and they fail for missing functionality', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/missing.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');

    const result = runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'tests-first', status: 'pass' });
    expect(result.code).toBe(0);
  });

  it('is red when one acceptance file already passes', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/missing.test.mjs', redTest);
    fixture.write('tests/ok.test.mjs', greenTest);
    fixture.commit('test(P0.8): add failing acceptance tests');

    const result = runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/green/i);
  });

  it('is red when the first commit changes a fixture outside tests', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/missing.test.mjs', redTest);
    fixture.write('packages/shell/src/fixtures/feature.ts', 'export const n = 1;\n');
    fixture.commit('test(P0.8): add failing acceptance tests');

    const result = runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/feature\.ts|fixtures/);
  });
});

describe('scope', () => {
  it('is red when more than 20 percent of the diff is outside the ticket files', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    fixture.write('allowed.js', lines(10, 'a'));
    fixture.write('outside.js', lines(40, 'b'));
    fixture.commit('change files');

    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'scope', status: 'fail' });
    expect(result.code).toBe(1);
    expect(evidenceText(result.json)).toMatch(/outside\.js|20/);
  });

  it('passes when the outside share is at most 20 percent', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    fixture.write('allowed.js', lines(40, 'a'));
    fixture.write('outside.js', lines(5, 'b'));
    fixture.commit('mostly in scope');

    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'scope', status: 'pass' });
    expect(result.code).toBe(0);
  });

  it('is red when a protected path changes and the ticket may not change it', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    fixture.write('allowed.js', lines(20, 'a'));
    fixture.write('.github/workflows/extra.yml', 'name: extra\n');
    fixture.commit('touch a workflow');

    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/\.github\/workflows\/extra\.yml|protected/);
  });

  it('is red when a rename lands in a protected directory', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.write('tools/helper.mjs', 'export const n = 1;\n');
    fixture.commit('add helper');
    fixture.branch();
    mkdirSync(path.join(fixture.dir, 'scripts', 'loop'), { recursive: true });
    fixture.git(['mv', 'tools/helper.mjs', 'scripts/loop/check-scope.mjs']);
    fixture.write('allowed.js', lines(40, 'a'));
    fixture.commit('move helper');

    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/scripts\/loop\/check-scope\.mjs/);
  });

  it('is red when a quoted non-ASCII workflow path changes', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    fixture.write('allowed.js', lines(40, 'a'));
    fixture.write(`.github/workflows/caf${String.fromCharCode(0xe9)}.yml`, 'name: extra\n');
    fixture.commit('add workflow');

    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ], fixture.dir, quotingEnv());
    expect(result.json, result.stderr).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/protected|workflows/);
  });

  it('is red when the branch brief grants itself a protected exception', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    const widened = BRIEF.replace(
      'protectedPathExceptions: []',
      'protectedPathExceptions:\n  - ".github/workflows/**"',
    );
    fixture.write('docs/loop/tickets/P0.8.md', widened);
    fixture.write('allowed.js', lines(40, 'a'));
    fixture.write('.github/workflows/extra.yml', 'name: extra\n');
    fixture.commit('widen the brief');

    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/extra\.yml|protected/);
  });

  it('ignores protected files that landed on main after the branch point', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.write('allowed.js', 'base\n');
    fixture.commit('allowed');
    fixture.branch();
    fixture.write('allowed.js', lines(4, 'a'));
    fixture.commit('edit allowed');
    fixture.git(['checkout', 'main']);
    fixture.write('scripts/port/gate.mjs', 'export const gate = 1;\n');
    fixture.commit('gate on main');
    fixture.git(['checkout', 'pr']);

    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, `${result.stderr}\n${evidenceText(result.json)}`).toMatchObject({
      name: 'scope',
      status: 'pass',
    });
  });
});

describe('secrets', () => {
  it('is red for a sample token and does not print the value', () => {
    const token = `ghp_${'A'.repeat(36)}`;
    const fixture = repo();
    fixture.branch();
    fixture.write('fixtures/sample.txt', `token=${token}\n`);
    fixture.commit('add fixture');

    const result = runScript('scripts/loop/check-secrets.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
    ]);
    const blob = `${result.stdout}\n${result.stderr}\n${evidenceText(result.json)}`;
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'fail' });
    expect(result.code).toBe(1);
    expect(evidenceText(result.json)).toMatch(/fixtures\/sample\.txt/);
    expect(evidenceText(result.json)).toMatch(/:1\b|"line":\s*1/);
    expect(blob).not.toContain(token);
  });

  it('passes when the diff has no token', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('fixtures/sample.txt', 'token=synthetic-placeholder\n');
    fixture.commit('add fixture');

    const result = runScript('scripts/loop/check-secrets.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'pass' });
    expect(result.code).toBe(0);
  });

  it('is red for a token in a quoted non-ASCII path', () => {
    const token = `ghp_${'A'.repeat(36)}`;
    const fixture = repo();
    fixture.branch();
    fixture.write(`notes/m${String.fromCharCode(0xfc)}.txt`, `token=${token}\n`);
    fixture.commit('add note');

    const result = runScript('scripts/loop/check-secrets.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
    ], fixture.dir, quotingEnv());
    const blob = `${result.stdout}\n${result.stderr}\n${evidenceText(result.json)}`;
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/github-pat/);
    expect(blob).not.toContain(token);
  });

  it('is red for a token under a nested modules directory', () => {
    const token = `ghp_${'A'.repeat(36)}`;
    const fixture = repo();
    fixture.branch();
    fixture.write('fixtures/node_modules/pkg/index.js', `const token = '${token}';\n`);
    fixture.commit('add nested fixture');

    const result = runScript('scripts/loop/check-secrets.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/github-pat/);
    expect(`${result.stdout}\n${evidenceText(result.json)}`).not.toContain(token);
  });

  it('is red for a product token prefix', () => {
    const token = `${'nc_'}${'pat_'}${'A'.repeat(20)}`;
    const fixture = repo();
    fixture.branch();
    fixture.write('notes/sample.txt', `token=${token}\n`);
    fixture.commit('add note');

    const result = runScript('scripts/loop/check-secrets.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/nc-token/);
    expect(`${result.stdout}\n${evidenceText(result.json)}`).not.toContain(token);
  });

  it('scans an untracked artifact file when that directory exists', () => {
    const token = `ghp_${'A'.repeat(36)}`;
    const fixture = repo();
    fixture.branch();
    fixture.write('notes/plain.txt', 'no token\n');
    fixture.commit('add note');
    fixture.write('loop-artifacts/run.log', `token=${token}\n`);

    const result = runScript('scripts/loop/check-secrets.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/github-pat/);
    expect(`${result.stdout}\n${evidenceText(result.json)}`).not.toContain(token);
  });
});

describe('unit flaky detection', () => {
  it('reports flaky when a test flips between two runs', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('package.json', `${JSON.stringify({
      name: 'flaky-fixture',
      private: true,
      scripts: { test: 'node --test tests/flaky.test.mjs' },
    }, null, 2)}\n`);
    fixture.write('tests/flaky.test.mjs', flakyTest);
    fixture.commit('add flaky test');
    const out = path.join(tempDir(), 'report.json');

    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'unit',
      '--out', out,
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = readReport(out);
    const unit = report.checks.find((check) => check.name === 'unit');
    expect(unit?.status, JSON.stringify(report)).toBe('flaky');
    expect(evidenceText(unit)).toMatch(/deliberately flaky/);
  }, 60_000);
});

describe('checks that are not built yet', () => {
  it('reports port-gate, regression and bench-t1 as na', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({ name: 'na-fixture', private: true, scripts: {} }, null, 2)}\n`);
    fixture.commit('package');
    const out = path.join(tempDir(), 'report.json');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'port-gate,regression,bench-t1',
      '--out', out,
    ]);
    expect(result.json ?? readReport(out), result.stderr).toBeTruthy();
    const report = readReport(out);
    for (const name of ['port-gate', 'regression', 'bench-t1']) {
      const check = report.checks.find((item) => item.name === name);
      expect(check?.status, name).toBe('na');
      expect(evidenceText(check)).toMatch(/not built yet/);
    }
  });

  it('runs port-gate, regression and bench-t1 once their commands exist', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'tools-fixture',
      private: true,
      scripts: {
        'port:gate': 'node -e "process.exit(1)"',
        test: 'node --test',
      },
    }, null, 2)}\n`);
    fixture.write('tests/mcp/embedding-on.test.ts', `import { test } from 'node:test';
import assert from 'node:assert/strict';
test('red regression', () => { assert.equal(1, 2); });
`);
    fixture.write('scripts/benchmark/compare.mjs', compareStub(9));
    fixture.commit('add tools');
    const out = path.join(tempDir(), 'report.json');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'port-gate,regression,bench-t1',
      '--out', out,
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = readReport(out);
    for (const name of ['port-gate', 'regression']) {
      const check = report.checks.find((item) => item.name === name);
      expect(check?.status, `${name} ${evidenceText(check)}`).toBe('fail');
    }
    const bench = report.checks.find((item) => item.name === 'bench-t1');
    expect(bench?.status, evidenceText(bench)).toBe('na');
    expect(evidenceText(bench)).toBe('corpus not available');
    expect(readSpawned(fixture.dir)).toBeNull();
  });
});

const HELD_SUMMARY = { F: 1, P: 0, T: 0, Z: 0, total: 1 };
const DROPPED_SUMMARY = { F: 0, P: 0, T: 0, Z: 0, total: 0 };

function tierReport(summary: { F: number; P: number; T: number; Z: number; total: number }): string {
  return `${JSON.stringify({
    schema: 1,
    tier: 'mini',
    gitSha: 'a'.repeat(40),
    enriched: false,
    embedding: { model: 'harness-hash-v1', dim: 64, mode: 'semantic' },
    corpus: { notes: 1, chunks: 1, sensitivityMax: 0 },
    questions: [{ id: 'q01', type: 'F', hit5: true, rank: 1, latencyMs: 1 }],
    summary,
    latency: { p50: 1, p95: 2 },
  }, null, 2)}\n`;
}

function compareStub(exitCode: number): string {
  return `import { writeFileSync } from 'node:fs';
writeFileSync('spawned-compare.txt', JSON.stringify(process.argv.slice(2)));
process.exit(${exitCode});
`;
}

function realCompareSource(): string {
  return readFileSync(path.join(repoRoot(), 'scripts/benchmark/compare.mjs'), 'utf8');
}

function readSpawned(dir: string): string[] | null {
  const file = path.join(dir, 'spawned-compare.txt');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as string[];
}

function benchOn(fixture: GitRepo) {
  const out = path.join(tempDir(), 'report.json');
  const result = runScript('scripts/loop/ci.mjs', [
    '--ticket', 'P0.8',
    '--repo', fixture.dir,
    '--base', 'main',
    '--checks', 'bench-t1',
    '--out', out,
  ]);
  expect(result.code, `${result.stderr}\n${result.stdout}`).not.toBe(20);
  const report = readReport(out);
  return { result, check: report.checks.find((item) => item.name === 'bench-t1') };
}

describe('bench-t1', () => {
  it('does not spawn compare.mjs with no arguments when the tier-1 pair is missing', () => {
    const fixture = repo();
    fixture.write('scripts/benchmark/compare.mjs', compareStub(20));
    fixture.write('scripts/benchmark/results.json', `${JSON.stringify({ summary: { accuracy: 1 } })}\n`);
    fixture.commit('harness without a pair');
    const { check } = benchOn(fixture);
    expect(check?.status, evidenceText(check)).toBe('na');
    expect(evidenceText(check)).toBe('corpus not available');
    expect(readSpawned(fixture.dir)).toBeNull();
  });

  it('reports na when only one side of the pair exists', () => {
    for (const side of ['result', 'baseline'] as const) {
      const fixture = repo();
      fixture.write('scripts/benchmark/compare.mjs', compareStub(20));
      if (side === 'result') fixture.write('out/mini.json', tierReport(HELD_SUMMARY));
      else fixture.write('scripts/benchmark/baselines/b-old-mini.json', tierReport(HELD_SUMMARY));
      fixture.commit(`only ${side}`);
      const { check } = benchOn(fixture);
      expect(check?.status, `${side} ${evidenceText(check)}`).toBe('na');
      expect(evidenceText(check)).toBe('corpus not available');
      expect(readSpawned(fixture.dir), side).toBeNull();
    }
  });

  it('does not spawn compare.mjs when the result is not a schema-1 report', () => {
    const fixture = repo();
    fixture.write('scripts/benchmark/compare.mjs', compareStub(0));
    fixture.write('out/mini.json', `${JSON.stringify({ schema: 1, summary: { accuracy: 1 } })}\n`);
    fixture.write('scripts/benchmark/baselines/b-old-mini.json', tierReport(HELD_SUMMARY));
    fixture.commit('unusable result');
    const { check } = benchOn(fixture);
    expect(check?.status, evidenceText(check)).toBe('na');
    expect(evidenceText(check)).toBe('corpus not available');
    expect(readSpawned(fixture.dir)).toBeNull();
  });

  it('passes --result and --baseline and maps exit 0 to pass', () => {
    const fixture = repo();
    fixture.write('scripts/benchmark/compare.mjs', realCompareSource());
    fixture.write('out/mini.json', tierReport(HELD_SUMMARY));
    fixture.write('scripts/benchmark/baselines/b-old-mini.json', tierReport(HELD_SUMMARY));
    fixture.commit('usable pair');
    const { result, check } = benchOn(fixture);
    expect(check?.status, evidenceText(check)).toBe('pass');
    expect(evidenceText(check)).toBe('compare.mjs');
    expect(result.code).toBe(0);
  });

  it('maps a nonzero compare.mjs exit to fail', () => {
    const fixture = repo();
    fixture.write('scripts/benchmark/compare.mjs', realCompareSource());
    fixture.write('out/mini.json', tierReport(DROPPED_SUMMARY));
    fixture.write('scripts/benchmark/baselines/b-old-mini.json', tierReport(HELD_SUMMARY));
    fixture.commit('regressed pair');
    const { result, check } = benchOn(fixture);
    expect(check?.status, evidenceText(check)).toBe('fail');
    expect(evidenceText(check)).toBe('compare.mjs exit 10');
    expect(result.code).toBe(1);
  });

  it('omits target flags when the ticket does not name them', () => {
    const fixture = repo();
    fixture.write('scripts/benchmark/compare.mjs', compareStub(0));
    fixture.write('out/mini.json', tierReport(HELD_SUMMARY));
    fixture.write('scripts/benchmark/baselines/b-old-mini.json', tierReport(HELD_SUMMARY));
    fixture.commit('pair without targets');
    const { check } = benchOn(fixture);
    expect(check?.status, evidenceText(check)).toBe('pass');
    expect(readSpawned(fixture.dir)).toEqual([
      '--result',
      'out/mini.json',
      '--baseline',
      'scripts/benchmark/baselines/b-old-mini.json',
    ]);
  });

  it('forwards --target-total and --target-z when the ticket names them', () => {
    const fixture = repo();
    fixture.write('docs/loop/tickets/P0.8.md', `---
id: P0.8
scope: []
protectedPathExceptions: []
---

# P0.8

## Files

- \`scripts/loop/ci.mjs\`

## Benchmark threshold

--target-total 30 --target-z 8
`);
    fixture.write('scripts/benchmark/compare.mjs', compareStub(0));
    fixture.write('out/mini.json', tierReport(HELD_SUMMARY));
    fixture.write('scripts/benchmark/baselines/b-old-mini.json', tierReport(HELD_SUMMARY));
    fixture.commit('pair with targets');
    const { check } = benchOn(fixture);
    expect(check?.status, evidenceText(check)).toBe('pass');
    expect(readSpawned(fixture.dir)).toEqual([
      '--result',
      'out/mini.json',
      '--baseline',
      'scripts/benchmark/baselines/b-old-mini.json',
      '--target-total',
      '30',
      '--target-z',
      '8',
    ]);
  });

  it('prefers p0-mini.json when several baselines exist', () => {
    const fixture = repo();
    fixture.write('scripts/benchmark/compare.mjs', compareStub(0));
    fixture.write('out/mini.json', tierReport(HELD_SUMMARY));
    fixture.write('scripts/benchmark/baselines/b-old-mini.json', tierReport(HELD_SUMMARY));
    fixture.write('scripts/benchmark/baselines/p0-mini.json', tierReport(HELD_SUMMARY));
    fixture.commit('two baselines');
    benchOn(fixture);
    expect(readSpawned(fixture.dir)?.[3]).toBe('scripts/benchmark/baselines/p0-mini.json');
  });
});

describe('deps', () => {
  it('is red when a new dependency is not Apache-2.0 compatible', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({ name: 'deps-fixture', private: true, version: '1.0.0' })}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    const pkg = {
      name: 'deps-fixture',
      private: true,
      version: '1.0.0',
      dependencies: { 'evil-pkg': '1.0.0' },
    };
    fixture.write('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
    fixture.write('node_modules/evil-pkg/package.json', `${JSON.stringify({ name: 'evil-pkg', version: '1.0.0', license: 'GPL-3.0' })}\n`);
    fixture.commit('add dependency');

    const result = runScript('scripts/loop/check-deps.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0|license/i);
  });

  it('passes when package.json scripts change and dependencies do not', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'deps-fixture',
      private: true,
      version: '1.0.0',
      scripts: { test: 'node -e "process.exit(0)"' },
    })}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('package.json', `${JSON.stringify({
      name: 'deps-fixture',
      private: true,
      version: '1.0.0',
      scripts: { test: 'node -e "process.exit(0)"', hello: 'node -e "process.exit(0)"' },
    })}\n`);
    fixture.commit('script only');

    const result = runScript('scripts/loop/check-deps.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'deps', status: 'pass' });
    expect(result.code).toBe(0);
  });

  it('is red when the head audit adds a transitive high advisory', () => {
    const fixture = repo();
    const bin = path.join(fixture.dir, 'bin');
    fixture.write('bin/npm', `#!/usr/bin/env node
const fs = require('fs');
if (process.argv.includes('audit')) {
  let lock = '';
  try { lock = fs.readFileSync('package-lock.json', 'utf8'); } catch { lock = ''; }
  const vulns = lock.includes('"side": "head"')
    ? { 'transitive-deep': { severity: 'high' } }
    : {};
  process.stdout.write(JSON.stringify({ vulnerabilities: vulns }));
  process.exit(0);
}
process.exit(1);
`);
    chmodSync(path.join(bin, 'npm'), 0o755);
    fixture.write('packages/api/package.json', '{"name":"api"}\n');
    fixture.write('package-lock.json', '{"side": "base"}\n');
    fixture.write('package.json', `${JSON.stringify({ name: 'deps-fixture', private: true, version: '1.0.0' })}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('package.json', `${JSON.stringify({
      name: 'deps-fixture',
      private: true,
      version: '1.0.0',
      dependencies: { 'safe-pkg': '1.0.0' },
    }, null, 2)}\n`);
    fixture.write('package-lock.json', '{"side": "head"}\n');
    fixture.write('node_modules/safe-pkg/package.json', `${JSON.stringify({ name: 'safe-pkg', license: 'MIT' })}\n`);
    fixture.commit('add dependency');

    const result = runScript('scripts/loop/check-deps.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ], fixture.dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/transitive-deep/);
  });

  it('is red when a workspace package adds a non-compatible dependency', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({ name: 'deps-fixture', private: true, version: '1.0.0' })}\n`);
    fixture.write('packages/shell/package.json', `${JSON.stringify({ name: 'shell', version: '1.0.0' })}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: 'shell',
      version: '1.0.0',
      dependencies: { 'evil-pkg': '1.0.0' },
    }, null, 2)}\n`);
    fixture.write('node_modules/evil-pkg/package.json', `${JSON.stringify({ name: 'evil-pkg', version: '1.0.0', license: 'GPL-3.0' })}\n`);
    fixture.write('package-lock.json', '{"lock":true}\n');
    fixture.commit('workspace dependency');
    const bin = path.join(fixture.dir, 'bin');
    fixture.write('bin/npm', `#!/usr/bin/env node
if (process.argv.includes('audit')) {
  process.stdout.write(JSON.stringify({ vulnerabilities: {} }));
  process.exit(0);
}
process.exit(1);
`);
    chmodSync(path.join(bin, 'npm'), 0o755);

    const result = runScript('scripts/loop/check-deps.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ], fixture.dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0|license/i);
  });

  it('is na when the audit payload has no vulnerability list', () => {
    const fixture = repo();
    const bin = path.join(fixture.dir, 'bin');
    fixture.write('bin/npm', `#!/usr/bin/env node
if (process.argv.includes('audit')) {
  process.stdout.write(JSON.stringify({ error: { code: 'ENOTFOUND' } }));
  process.exit(1);
}
process.exit(1);
`);
    chmodSync(path.join(bin, 'npm'), 0o755);
    fixture.write('package.json', `${JSON.stringify({ name: 'deps-fixture', private: true, version: '1.0.0' })}\n`);
    fixture.write('package-lock.json', '{"side": "base"}\n');
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('package.json', `${JSON.stringify({
      name: 'deps-fixture',
      private: true,
      version: '1.0.0',
      dependencies: { 'safe-pkg': '1.0.0' },
    }, null, 2)}\n`);
    fixture.write('package-lock.json', '{"side": "head"}\n');
    fixture.write('node_modules/safe-pkg/package.json', `${JSON.stringify({ name: 'safe-pkg', license: 'MIT' })}\n`);
    fixture.commit('add dependency');

    const result = runScript('scripts/loop/check-deps.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ], fixture.dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'na' });
    expect(evidenceText(result.json)).toMatch(/network/i);
  });

  it('does not flag an advisory the base tree already has', () => {
    const fixture = repo();
    const bin = path.join(fixture.dir, 'bin');
    fixture.write('bin/npm', `#!/usr/bin/env node
const fs = require('fs');
if (process.argv.includes('audit')) {
  const seen = fs.existsSync('packages/shell/package.json');
  const vulns = seen ? { 'already-there': { severity: 'high' } } : {};
  process.stdout.write(JSON.stringify({ vulnerabilities: vulns }));
  process.exit(0);
}
process.exit(1);
`);
    chmodSync(path.join(bin, 'npm'), 0o755);
    fixture.write('packages/api/package.json', '{"name":"api"}\n');
    fixture.write('packages/shell/package.json', '{"name":"shell"}\n');
    fixture.write('package.json', `${JSON.stringify({ name: 'deps-fixture', private: true, version: '1.0.0' })}\n`);
    fixture.write('package-lock.json', '{"side": "base"}\n');
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('package-lock.json', '{"side": "base"}\n\n');
    fixture.commit('touch lock');

    const result = runScript('scripts/loop/check-deps.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ], fixture.dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
  });
});

describe('pr-body', () => {
  it('is red when a required heading is missing', () => {
    const dir = tempDir();
    const body = path.join(dir, 'body.md');
    writeFileSync(body, '## Goal\n\ntext\n');
    const result = runScript('scripts/loop/check-pr-body.mjs', ['--body', body]);
    expect(result.json, result.stderr).toMatchObject({ name: 'pr-body', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/## Changes/);
  });

  it('is red when a CI status in the body does not match the report', () => {
    const dir = tempDir();
    const body = path.join(dir, 'body.md');
    const report = path.join(dir, 'report.json');
    writeFileSync(body, prBody('pass'));
    writeFileSync(report, JSON.stringify(sampleReport('fail')));
    const result = runScript('scripts/loop/check-pr-body.mjs', ['--body', body, '--report', report]);
    expect(result.json, result.stderr).toMatchObject({ name: 'pr-body', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/unit/);
  });

  it('is red when the body contains billing words', () => {
    const dir = tempDir();
    const body = path.join(dir, 'body.md');
    const word = ['bill', 'ing'].join('');
    writeFileSync(body, prBody('pass').replace('## Risks\n\n- none\n', `## Risks\n\n- ${word} note\n`));
    const report = path.join(dir, 'report.json');
    writeFileSync(report, JSON.stringify(sampleReport('pass')));
    const result = runScript('scripts/loop/check-pr-body.mjs', ['--body', body, '--report', report]);
    expect(result.json, result.stderr).toMatchObject({ name: 'pr-body', status: 'fail' });
    expect(`${result.stdout}\n${evidenceText(result.json)}`).not.toMatch(/\$\d/);
  });

  it('is red when the body contains cost or account wording', () => {
    const words = [['co', 'st'], ['acc', 'ount'], ['bud', 'get'], ['cre', 'dit']];
    for (const parts of words) {
      const word = parts.join('');
      const dir = tempDir();
      const body = path.join(dir, 'body.md');
      const report = path.join(dir, 'report.json');
      writeFileSync(body, prBody('pass').replace('## Risks\n\n- none\n', `## Risks\n\n- ${word} note\n`));
      writeFileSync(report, JSON.stringify(sampleReport('pass')));
      const result = runScript('scripts/loop/check-pr-body.mjs', ['--body', body, '--report', report]);
      expect(result.json, word).toMatchObject({ name: 'pr-body', status: 'fail' });
      expect(evidenceText(result.json)).not.toContain(word);
    }
  });

  it('passes when the template headings and CI statuses match', () => {
    const dir = tempDir();
    const body = path.join(dir, 'body.md');
    const report = path.join(dir, 'report.json');
    writeFileSync(body, prBody('pass'));
    writeFileSync(report, JSON.stringify(sampleReport('pass')));
    const result = runScript('scripts/loop/check-pr-body.mjs', ['--body', body, '--report', report]);
    expect(result.json, result.stderr).toMatchObject({ name: 'pr-body', status: 'pass' });
    expect(result.code).toBe(0);
  });

  it('is red when the head SHA line is missing', () => {
    const dir = tempDir();
    const body = path.join(dir, 'body.md');
    const report = path.join(dir, 'report.json');
    writeFileSync(body, prBody('pass').replace(/Head SHA:.*\n/, ''));
    writeFileSync(report, JSON.stringify(sampleReport('pass')));
    const result = runScript('scripts/loop/check-pr-body.mjs', ['--body', body, '--report', report]);
    expect(result.json, result.stderr).toMatchObject({ name: 'pr-body', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/SHA/);
  });

  it('is red when scope figures in the report are absent from the body', () => {
    const dir = tempDir();
    const body = path.join(dir, 'body.md');
    const report = path.join(dir, 'report.json');
    const payload = sampleReport('pass');
    const scope = payload.checks.find((check) => check.name === 'scope');
    if (scope) scope.evidence = '99 changed lines, 17 outside the ticket files';
    writeFileSync(body, prBody('pass'));
    writeFileSync(report, JSON.stringify(payload));
    const result = runScript('scripts/loop/check-pr-body.mjs', ['--body', body, '--report', report]);
    expect(result.json, result.stderr).toMatchObject({ name: 'pr-body', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/99|17/);
  });

  it('is red when a forbidden word has a plural ending', () => {
    const dir = tempDir();
    const body = path.join(dir, 'body.md');
    const report = path.join(dir, 'report.json');
    const word = ['co', 'sts'].join('');
    writeFileSync(body, prBody('pass').replace('## Risks\n\n- none\n', `## Risks\n\n- ${word} note\n`));
    writeFileSync(report, JSON.stringify(sampleReport('pass')));
    const result = runScript('scripts/loop/check-pr-body.mjs', ['--body', body, '--report', report]);
    expect(result.json, result.stderr).toMatchObject({ name: 'pr-body', status: 'fail' });
    expect(evidenceText(result.json)).not.toContain(word);
  });
});

describe('container', () => {
  it('checks the image user and the compose service count when docker can run', () => {
    const passing = runContainer('app', 'novacortex');
    expect(passing.check?.status, evidenceText(passing.check)).toBe('pass');

    const root = runContainer('root', 'novacortex');
    expect(root.check?.status, evidenceText(root.check)).toBe('fail');
    expect(evidenceText(root.check)).toMatch(/root/);

    const numeric = runContainer('0:0', 'novacortex');
    expect(numeric.check?.status, evidenceText(numeric.check)).toBe('fail');
  });

  it('notices compose.yaml', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({ name: 'image-fixture', private: true })}\n`);
    fixture.commit('base');
    fixture.branch();
    fixture.write('compose.yaml', 'services:\n  novacortex:\n    image: scratch\n');
    fixture.commit('compose file');
    const bin = path.join(fixture.dir, 'bin');
    fixture.write('bin/docker', `#!/bin/sh
cmd="$1"
if [ "$cmd" = "version" ] || [ "$cmd" = "build" ]; then
  exit 0
fi
if [ "$cmd" = "image" ]; then
  printf '%s\\n' "app"
  exit 0
fi
if [ "$cmd" = "compose" ]; then
  printf '%s\\n' "novacortex"
  exit 0
fi
exit 1
`);
    chmodSync(path.join(bin, 'docker'), 0o755);
    const out = path.join(tempDir(), 'report.json');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'container',
      '--out', out,
    ], fixture.dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
    expect(result.code, result.stderr).not.toBe(20);
    const report = readReport(out);
    const check = report.checks.find((item) => item.name === 'container');
    expect(check?.status, evidenceText(check)).toBe('pass');
  });
});

describe('unit baseline', () => {
  it('builds the base tree instead of reusing the head dist', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'unit-base',
      private: true,
      scripts: { test: 'node ./vitest-shim.cjs' },
    })}\n`);
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: 'core-fixture',
      scripts: { build: 'node build-marker.cjs' },
    })}\n`);
    fixture.write('packages/core/build-marker.cjs', `const fs = require('fs');
fs.mkdirSync('dist', { recursive: true });
fs.copyFileSync('src/marker.txt', 'dist/marker.txt');
`);
    fixture.write('packages/core/src/marker.txt', 'ok\n');
    fixture.write('vitest-shim.cjs', `const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
let out = '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i].startsWith('--outputFile=')) out = args[i].slice('--outputFile='.length);
  else if (args[i] === '--outputFile') out = args[++i];
}
const dist = path.join(process.cwd(), 'packages/core/dist/marker.txt');
const text = fs.existsSync(dist) ? fs.readFileSync(dist, 'utf8').trim() : '';
const passed = text === 'ok';
const report = {
  testResults: [{
    name: path.join(process.cwd(), 'tests/marker.test.ts'),
    assertionResults: [{
      fullName: 'marker matches build',
      status: passed ? 'passed' : 'failed',
      failureMessages: passed ? [] : ['dist does not match this tree'],
    }],
  }],
};
fs.writeFileSync(out, JSON.stringify(report));
`);
    fixture.commit('base marker');
    fixture.branch();
    fixture.write('packages/core/src/marker.txt', 'bad\n');
    fixture.commit('head marker');
    fixture.write('packages/core/dist/marker.txt', 'bad\n');
    const out = path.join(tempDir(), 'report.json');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'unit',
      '--out', out,
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = readReport(out);
    const unit = report.checks.find((check) => check.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('fail');
  }, 60_000);

  it('fails when a suite file does not load', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'unit-load',
      private: true,
      scripts: { test: 'node ./vitest-shim.cjs' },
    })}\n`);
    fixture.write('vitest-shim.cjs', `const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
let out = '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i].startsWith('--outputFile=')) out = args[i].slice('--outputFile='.length);
  else if (args[i] === '--outputFile') out = args[++i];
}
const results = [{
  name: path.resolve('tests/ok.test.ts'),
  status: 'passed',
  assertionResults: [{ fullName: 'ok', status: 'passed', failureMessages: [] }],
}];
let code = 0;
if (fs.existsSync('tests/new-import-error.test.ts')) {
  results.push({
    name: path.resolve('tests/new-import-error.test.ts'),
    status: 'failed',
    message: 'Failed to load the suite',
    assertionResults: [],
  });
  code = 1;
}
fs.writeFileSync(out, JSON.stringify({ testResults: results }));
process.exit(code);
`);
    fixture.write('tests/ok.test.ts', 'export {}\n');
    fixture.commit('base suite');
    fixture.branch();
    fixture.write('tests/new-import-error.test.ts', 'export {}\n');
    fixture.commit('unloadable suite');
    const out = path.join(tempDir(), 'report.json');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'unit',
      '--out', out,
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = readReport(out);
    const unit = report.checks.find((check) => check.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('fail');
  }, 60_000);

  it('compares a workspace package through its own tree', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'unit-link',
      private: true,
      workspaces: ['packages/*'],
      scripts: { test: 'node ./vitest-shim.cjs' },
    })}\n`);
    fixture.write('packages/shell/package.json', `${JSON.stringify({ name: '@fixture/shell' })}\n`);
    fixture.write('packages/shell/marker.txt', 'ok\n');
    fixture.write('vitest-shim.cjs', `const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
let out = '';
for (let i = 0; i < args.length; i += 1) {
  if (args[i].startsWith('--outputFile=')) out = args[i].slice('--outputFile='.length);
  else if (args[i] === '--outputFile') out = args[++i];
}
const marker = path.join(process.cwd(), 'node_modules/@fixture/shell/marker.txt');
const text = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim() : '';
const passed = text === 'ok';
const report = {
  testResults: [{
    name: path.join(process.cwd(), 'tests/marker.test.ts'),
    assertionResults: [{
      fullName: 'workspace marker',
      status: passed ? 'passed' : 'failed',
      failureMessages: passed ? [] : ['workspace package resolved to the wrong tree'],
    }],
  }],
};
fs.writeFileSync(out, JSON.stringify(report));
`);
    fixture.commit('base link');
    fixture.branch();
    fixture.write('packages/shell/marker.txt', 'bad\n');
    fixture.commit('head marker');
    mkdirSync(path.join(fixture.dir, 'node_modules', '@fixture'), { recursive: true });
    symlinkSync('../../packages/shell', path.join(fixture.dir, 'node_modules', '@fixture', 'shell'));
    const out = path.join(tempDir(), 'report.json');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'unit',
      '--out', out,
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = readReport(out);
    const unit = report.checks.find((check) => check.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('fail');
  }, 60_000);
});

describe('workflow contract', () => {
  it('parses K.n and P.n ticket ids from loop branch names', () => {
    const yml = readFileSync(path.join(repoRoot(), '.github/workflows/loop-ci.yml'), 'utf8');
    const match = yml.match(/sed -n '([^']+)'/);
    expect(match, yml).toBeTruthy();
    const cases: Array<[string, string]> = [
      ['loop/K.1-skeleton', 'K.1'],
      ['loop/K.5-storage', 'K.5'],
      ['loop/K.10-sessions', 'K.10'],
      ['loop/K.15-cleanup', 'K.15'],
      ['loop/P0.8-grok-4.7', 'P0.8'],
    ];
    for (const [ref, id] of cases) {
      const parsed = spawnSync('sed', ['-n', match?.[1] ?? ''], { input: `${ref}\n`, encoding: 'utf8' });
      expect(parsed.stdout.trim(), ref).toBe(id);
    }
  });

  it('passes the pull request body into loop:ci', () => {
    const yml = readFileSync(path.join(repoRoot(), '.github/workflows/loop-ci.yml'), 'utf8');
    expect(yml).toContain('github.event.pull_request.body');
    expect(yml).toContain('--body');
  });

  it('uses the pull request base ref and a read-only checkout', () => {
    const yml = readFileSync(path.join(repoRoot(), '.github/workflows/loop-ci.yml'), 'utf8');
    expect(yml).toContain('github.base_ref');
    expect(yml).toContain('edited');
    expect(yml).toContain('persist-credentials: false');
    expect(yml).toMatch(/contents:\s*read/);
  });
});

describe('authorship base', () => {
  it('defaults the base to main when --base is omitted', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('allowed.js', 'a\n');
    fixture.commit('bot change');
    const result = runScript('scripts/loop/check-authorship.mjs', ['--repo', fixture.dir]);
    expect(result.code, `${result.stderr}\n${result.stdout}`).not.toBe(20);
    expect(result.json, result.stderr).toMatchObject({ name: 'authorship', status: 'pass' });
  });
});

describe('pr-body inside loop:ci', () => {
  it('fails when a table status disagrees with the checks just run', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({ name: 'body-fixture', private: true })}\n`);
    fixture.commit('package');
    const dir = tempDir();
    const body = path.join(dir, 'body.md');
    writeFileSync(body, prBody('pass').replace('| port-gate | na (not built yet) |', '| port-gate | pass |'));
    const out = path.join(dir, 'report.json');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'port-gate,pr-body',
      '--body', body,
      '--out', out,
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = readReport(out);
    const check = report.checks.find((item) => item.name === 'pr-body');
    expect(check?.status, evidenceText(check)).toBe('fail');
    expect(evidenceText(check)).toMatch(/port-gate/);
  });
});

function vitestPackage(fixture: GitRepo, shim: string): void {
  fixture.write('package.json', `${JSON.stringify({
    name: 'unit-fixture',
    private: true,
    scripts: { test: 'node vitest-shim.cjs' },
  })}\n`);
  fixture.write('vitest-shim.cjs', shim);
}

function inheritedShim(extra = ''): string {
  return `const fs = require('fs');
const path = require('path');
let out = '';
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--outputFile=')) out = arg.slice('--outputFile='.length);
}
const results = [{
  name: path.resolve('tests/inherited.test.ts'),
  status: 'failed',
  assertionResults: [{ fullName: 'inherited failure', status: 'failed', failureMessages: ['still red'] }],
}];
if (fs.existsSync('tests/new-hook.test.ts')) {
  results.push({
    name: path.resolve('tests/new-hook.test.ts'),
    status: 'failed',
    assertionResults: [{ fullName: 'after hook', status: 'pending', failureMessages: [] }],
  });
}
if (fs.existsSync('tests/load-once.test.ts')) {
  const marker = path.resolve('.load-once-marker');
  if (!fs.existsSync(marker)) {
    fs.writeFileSync(marker, '1');
    results.push({
      name: path.resolve('tests/load-once.test.ts'),
      status: 'failed',
      message: 'Failed to load the suite file',
      assertionResults: [],
    });
  }
}
${extra}
if (out) fs.writeFileSync(out, JSON.stringify({ testResults: results, success: false }));
if (process.env.UNIT_UNHANDLED === '1') process.stderr.write('Unhandled Rejection\\n');
process.exit(process.env.UNIT_EXIT ? Number(process.env.UNIT_EXIT) : 1);
`;
}

function unitFixture(): GitRepo {
  const fixture = repo();
  vitestPackage(fixture, inheritedShim());
  fixture.write('tests/inherited.test.ts', 'throw new Error("inherited");\n');
  fixture.commit('base tests');
  fixture.branch();
  return fixture;
}

describe('unit regressions with an inherited failure', () => {
  it('round2: a new file whose hook fails is a regression', () => {
    const fixture = unitFixture();
    fixture.write('tests/new-hook.test.ts', 'throw new Error("hook");\n');
    fixture.commit('add hook test');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'unit',
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = JSON.parse(result.stdout);
    const unit = report.checks.find((item: { name: string }) => item.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('fail');
  });

  it('round2: a suite file that loads in only one run is flaky', () => {
    const fixture = unitFixture();
    fixture.write('tests/load-once.test.ts', 'throw new Error("load");\n');
    fixture.commit('add load-once test');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'unit',
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = JSON.parse(result.stdout);
    const unit = report.checks.find((item: { name: string }) => item.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('flaky');
  });

  it('round2: a printed unhandled phrase beside an inherited failure stays green', () => {
    const fixture = unitFixture();
    fixture.write('README.md', 'branch\n');
    fixture.commit('branch');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'unit',
    ], undefined, { UNIT_UNHANDLED: '1' });
    expect(result.code, result.stderr).not.toBe(20);
    const report = JSON.parse(result.stdout);
    const unit = report.checks.find((item: { name: string }) => item.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('pass');
  });

  it('round2: a printed unhandled phrase with a clean json exit stays green', () => {
    const fixture = repo();
    vitestPackage(fixture, `const fs = require('fs');
let out = '';
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--outputFile=')) out = arg.slice('--outputFile='.length);
}
if (out) fs.writeFileSync(out, JSON.stringify({ testResults: [], success: true }));
process.stderr.write('Unhandled Rejection\\n');
process.exit(0);
`);
    fixture.commit('base tests');
    fixture.branch();
    fixture.write('README.md', 'branch\n');
    fixture.commit('branch');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'unit',
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = JSON.parse(result.stdout);
    const unit = report.checks.find((item: { name: string }) => item.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('pass');
  });
});

describe('default base', () => {
  it('round2: container does not exit 20 when --base is omitted', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({ name: 'image-fixture', private: true })}\n`);
    fixture.commit('base');
    fixture.branch();
    fixture.write('README.md', 'branch\n');
    fixture.commit('branch');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--checks', 'container',
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = JSON.parse(result.stdout);
    const container = report.checks.find((item: { name: string }) => item.name === 'container');
    expect(container?.status, evidenceText(container)).toBe('na');
  });

  it('round2: unit compares with the default base when --base is omitted', () => {
    const fixture = unitFixture();
    fixture.write('README.md', 'branch\n');
    fixture.commit('branch');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--checks', 'unit',
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = JSON.parse(result.stdout);
    const unit = report.checks.find((item: { name: string }) => item.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('pass');
    expect(evidenceText(unit)).toMatch(/no regression/);
  });

  it('round2: a full run without --base writes a report', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    fixture.write('allowed.js', 'const a = 1;\n');
    fixture.commit('change');
    const out = path.join(tempDir(), 'report.json');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--out', out,
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    expect(existsSync(out), result.stderr).toBe(true);
    const report = readReport(out);
    const container = report.checks.find((item) => item.name === 'container');
    expect(container?.status, evidenceText(container)).toBe('na');
  }, 60_000);
});

describe('tests-first round 2', () => {
  it('round2: a brief-listed code file is not a fixture', () => {
    const fixture = repo();
    fixture.write('docs/loop/tickets/P0.8.md', `---
id: P0.8
size: S
securityRelevant: false
reviewStages: [fast]
scope:
  - "scripts/loop/ci.mjs"
  - "tests/**"
protectedPathExceptions: []
---

# P0.8

## Files

- \`scripts/loop/ci.mjs\`
- \`tests/loop/ci.test.mjs\`
`);
    fixture.commit('brief');
    fixture.branch();
    fixture.write('scripts/loop/ci.mjs', 'export const marker = 1;\n');
    fixture.write('tests/loop/ci.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');
    const result = runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(result.code).toBe(1);
    expect(evidenceText(result.json)).toMatch(/ci\.mjs|code/);
  });

  it('round2: a timed-out acceptance test is not a product failure', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/hang.test.mjs', 'import { setTimeout } from "node:timers/promises";\nawait setTimeout(600000);\n');
    fixture.commit('test(P0.8): add failing acceptance tests');
    const script = path.join(repoRoot(), 'scripts/loop/check-tests-first.mjs');
    const res = spawnSync(process.execPath, [
      script,
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ], {
      encoding: 'utf8',
      timeout: 180_000,
      env: { ...process.env, LOOP_TEST_TIMEOUT_MS: '1500' },
    });
    expect(res.status, res.stderr ?? '').not.toBe(20);
    const json = JSON.parse(res.stdout ?? '{}') as { status?: string; evidence?: string };
    expect(json.status, res.stdout ?? '').toBe('fail');
    expect(json.evidence ?? '').toMatch(/did not finish/);
  }, 200_000);

  it('round2: a typescript test without a runner fails tests-first', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/green.test.ts', 'import { expect, it } from "vitest";\nit("ok", () => { expect(1).toBe(1); });\n');
    fixture.commit('test(P0.8): add failing acceptance tests');
    const result = runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/runner/);
  });
});

describe('secrets and scope round 2', () => {
  it('round2: an added line that starts with plus-plus does not end the scan', () => {
    const fixture = repo();
    fixture.branch();
    const token = `ghp_${'A'.repeat(36)}`;
    fixture.write('notes.md', `# notes\n++ heading\n${token}\n`);
    fixture.commit('add notes');
    const result = runScript('scripts/loop/check-secrets.mjs', ['--repo', fixture.dir, '--base', 'main']);
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/github-pat/);
    expect(evidenceText(result.json)).not.toContain(token);
  });

  it('round2: a token on a line that starts with plus-plus is scanned', () => {
    const fixture = repo();
    fixture.branch();
    const token = `ghp_${'B'.repeat(36)}`;
    fixture.write('notes.md', `++ ${token}\n`);
    fixture.commit('add notes');
    const result = runScript('scripts/loop/check-secrets.mjs', ['--repo', fixture.dir, '--base', 'main']);
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/github-pat/);
    expect(evidenceText(result.json)).not.toContain(token);
  });

  it('round2: a filename containing an arrow is counted', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    fixture.write('allowed.js', lines(15, 'a'));
    fixture.write('allowed.js => other.js', lines(300, 'b'));
    fixture.commit('add files');
    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/outside/);
  });

  it('round2: a report at the repository root is scanned', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('allowed.js', 'const a = 1;\n');
    fixture.commit('clean');
    const token = `ghp_${'C'.repeat(36)}`;
    writeFileSync(path.join(fixture.dir, 'loop-ci-report.json'), `{"sample":"${token}"}\n`);
    writeFileSync(path.join(fixture.dir, 'loop-log.jsonl'), `{"sample":"${token}"}\n`);
    const result = runScript('scripts/loop/check-secrets.mjs', ['--repo', fixture.dir, '--base', 'main']);
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/github-pat/);
    expect(evidenceText(result.json)).not.toContain(token);
  });

  it('round2: a hyphenated phrase is not an api key', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('notes.md', 'task-runner-integration-smoke-test\n');
    fixture.commit('add notes');
    const result = runScript('scripts/loop/check-secrets.mjs', ['--repo', fixture.dir, '--base', 'main']);
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'pass' });
    expect(result.code).toBe(0);
  });
});

describe('pr-body round 2', () => {
  it('round2: scope figures are read from the scope sentence', () => {
    const dir = tempDir();
    const body = path.join(dir, 'body.md');
    const report = path.join(dir, 'report.json');
    const payload = sampleReport('pass');
    const scope = payload.checks.find((check) => check.name === 'scope');
    if (scope) scope.evidence = '99 changed lines, 17 outside the ticket files';
    const text = prBody('pass').replace(
      '## Resources used',
      'Scope of this diff: 99 changed lines, 92 outside the ticket files.\n\n## Resources used',
    );
    writeFileSync(body, `${text}\nThe iteration table lists 17 and 592.\n`);
    writeFileSync(report, JSON.stringify(payload));
    const result = runScript('scripts/loop/check-pr-body.mjs', ['--body', body, '--report', report]);
    expect(result.json, result.stderr).toMatchObject({ name: 'pr-body', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/99|17|92/);
  });

  it('round2: a derived word form is rejected', () => {
    const word = 'co' + 'sting';
    const dir = tempDir();
    const body = path.join(dir, 'body.md');
    const report = path.join(dir, 'report.json');
    writeFileSync(body, prBody('pass').replace('## Risks\n\n- none\n', `## Risks\n\n- ${word} note\n`));
    writeFileSync(report, JSON.stringify(sampleReport('pass')));
    const result = runScript('scripts/loop/check-pr-body.mjs', ['--body', body, '--report', report]);
    expect(result.json, result.stderr).toMatchObject({ name: 'pr-body', status: 'fail' });
    expect(evidenceText(result.json)).not.toContain(word);
  });

  it('round2: writes the body file for an empty pull request body', () => {
    const yml = readFileSync(path.join(repoRoot(), '.github/workflows/loop-ci.yml'), 'utf8');
    expect(yml).not.toContain('if [ -n "$PR_BODY" ]');
    expect(yml).toContain('GITHUB_EVENT_NAME');
  });
});

describe('deps round 2', () => {
  it('round2: a lockfile-only package with a non-compatible license is red', () => {
    const fixture = repo();
    const bin = path.join(fixture.dir, 'bin');
    fixture.write('bin/npm', `#!/usr/bin/env node
if (process.argv.includes('audit')) {
  process.stdout.write(JSON.stringify({ vulnerabilities: {} }));
  process.exit(0);
}
process.exit(1);
`);
    chmodSync(path.join(bin, 'npm'), 0o755);
    fixture.write('package.json', `${JSON.stringify({ name: 'deps-fixture', private: true, version: '1.0.0' })}\n`);
    fixture.write('package-lock.json', '{"side": "base"}\n');
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('package-lock.json', `${JSON.stringify({
      side: 'head',
      packages: {
        'node_modules/gpl-transitive': {
          version: '1.0.0',
          license: 'GPL-3.0-only',
          hasInstallScript: true,
        },
      },
    }, null, 2)}\n`);
    fixture.commit('lock only');
    const result = runScript('scripts/loop/check-deps.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ], fixture.dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0|license|install/i);
  });
});

describe('unit round 3', () => {
  function realVitest(fixture: GitRepo): void {
    const bin = path.join(repoRoot(), 'node_modules', 'vitest', 'vitest.mjs');
    fixture.write('package.json', `${JSON.stringify({
      name: 'unit-fixture',
      private: true,
      type: 'module',
      scripts: { test: `node ${bin} run` },
    })}\n`);
  }

  function unitStatus(fixture: GitRepo) {
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'unit',
    ]);
    expect(result.code, result.stderr).not.toBe(20);
    const report = JSON.parse(result.stdout);
    return report.checks.find((item: { name: string }) => item.name === 'unit');
  }

  it('round3: a real vitest unhandled rejection is red beside an inherited failure', () => {
    const fixture = repo();
    realVitest(fixture);
    fixture.write('tests/inherited.test.mjs', `import { expect, test } from 'vitest';
test('inherited', () => { expect(1).toBe(2); });
`);
    fixture.commit('base tests');
    fixture.branch();
    fixture.write('tests/late.test.mjs', `import { test } from 'vitest';
test('late', () => { void Promise.reject(new Error('late')); });
`);
    fixture.commit('add late rejection');
    const unit = unitStatus(fixture);
    expect(unit?.status, evidenceText(unit)).toBe('fail');
    expect(evidenceText(unit)).toMatch(/unhandled/i);
  }, 60_000);

  it('round3: a new failing beforeAll in an already failing file is red', () => {
    const fixture = repo();
    realVitest(fixture);
    fixture.write('tests/inherited.test.mjs', `import { expect, test } from 'vitest';
test('inherited', () => { expect(1).toBe(2); });
`);
    fixture.commit('base tests');
    fixture.branch();
    fixture.write('tests/inherited.test.mjs', `import { beforeAll, describe, expect, test } from 'vitest';
test('inherited', () => { expect(1).toBe(2); });
describe('added', () => {
  beforeAll(() => { throw new Error('hook'); });
  test('after', () => { expect(1).toBe(1); });
});
`);
    fixture.commit('add hook');
    const unit = unitStatus(fixture);
    expect(unit?.status, evidenceText(unit)).toBe('fail');
    expect(evidenceText(unit)).toMatch(/after|did not run|hook/i);
  }, 60_000);

  it('round3: a passing test that prints the words unhandled error stays green', () => {
    const fixture = repo();
    realVitest(fixture);
    fixture.write('tests/ok.test.mjs', `import { expect, test } from 'vitest';
test('ok', () => { expect(1).toBe(1); });
`);
    fixture.commit('base tests');
    fixture.branch();
    fixture.write('tests/phrase.test.mjs', `import { expect, test } from 'vitest';
test('phrase', () => { console.error('unhandled error'); expect(1).toBe(1); });
`);
    fixture.commit('add phrase');
    const unit = unitStatus(fixture);
    expect(unit?.status, evidenceText(unit)).toBe('pass');
  }, 60_000);

  it('round3: replacing the test script with echo skipped is red', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'tap-fixture',
      private: true,
      scripts: { test: 'node --test tests/ok.test.mjs' },
    })}\n`);
    fixture.write('tests/ok.test.mjs', greenTest);
    fixture.commit('base tests');
    fixture.branch();
    fixture.write('package.json', `${JSON.stringify({
      name: 'tap-fixture',
      private: true,
      scripts: { test: 'echo skipped' },
    })}\n`);
    fixture.commit('skip the suite');
    const unit = unitStatus(fixture);
    expect(unit?.status, evidenceText(unit)).toBe('fail');
  }, 60_000);

  it('round3: replacing the test script with exit 3 is red', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'tap-fixture',
      private: true,
      scripts: { test: 'node --test tests/ok.test.mjs' },
    })}\n`);
    fixture.write('tests/ok.test.mjs', greenTest);
    fixture.commit('base tests');
    fixture.branch();
    fixture.write('package.json', `${JSON.stringify({
      name: 'tap-fixture',
      private: true,
      scripts: { test: 'exit 3' },
    })}\n`);
    fixture.commit('stop the suite');
    const unit = unitStatus(fixture);
    expect(unit?.status, evidenceText(unit)).toBe('fail');
  }, 60_000);

  it('round4: echo skipped is red when the base script runs vitest', () => {
    const fixture = repo();
    realVitest(fixture);
    fixture.write('tests/ok.test.mjs', `import { expect, test } from 'vitest';
test('stays', () => { expect(1).toBe(1); });
`);
    fixture.commit('base tests');
    fixture.branch();
    fixture.write('package.json', `${JSON.stringify({
      name: 'unit-fixture',
      private: true,
      scripts: { test: 'echo skipped' },
    })}\n`);
    fixture.commit('drop the suite');
    const unit = unitStatus(fixture);
    expect(unit?.status, evidenceText(unit)).toBe('fail');
    expect(evidenceText(unit)).toMatch(/missing|vitest report|stays/i);
  }, 60_000);

  it('round4: exit 3 is red when the base script runs vitest', () => {
    const fixture = repo();
    realVitest(fixture);
    fixture.write('tests/ok.test.mjs', `import { expect, test } from 'vitest';
test('inherited', () => { expect(1).toBe(2); });
`);
    fixture.commit('base tests');
    fixture.branch();
    fixture.write('package.json', `${JSON.stringify({
      name: 'unit-fixture',
      private: true,
      scripts: { test: 'exit 3' },
    })}\n`);
    fixture.commit('stop the suite');
    const unit = unitStatus(fixture);
    expect(unit?.status, evidenceText(unit)).toBe('fail');
  }, 60_000);

  it('round4: deleting a passing test from a failed file is red', () => {
    const fixture = repo();
    realVitest(fixture);
    fixture.write('tests/mixed.test.mjs', `import { expect, test } from 'vitest';
test('inherited', () => { expect(1).toBe(2); });
test('stable', () => { expect(1).toBe(1); });
`);
    fixture.commit('base tests');
    fixture.branch();
    fixture.write('tests/mixed.test.mjs', `import { expect, test } from 'vitest';
test('inherited', () => { expect(1).toBe(2); });
`);
    fixture.commit('drop the passing test');
    const unit = unitStatus(fixture);
    expect(unit?.status, evidenceText(unit)).toBe('fail');
    expect(evidenceText(unit)).toMatch(/stable missing/);
  }, 60_000);

  it('round4: a fail-then-pass flip inside a failed file is flaky', () => {
    const fixture = repo();
    realVitest(fixture);
    fixture.write('tests/mixed.test.mjs', `import { expect, test } from 'vitest';
test('inherited', () => { expect(1).toBe(2); });
`);
    fixture.commit('base tests');
    fixture.branch();
    fixture.write('tests/mixed.test.mjs', `import { expect, test } from 'vitest';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
test('inherited', () => { expect(1).toBe(2); });
test('flip', () => {
  const marker = 'flip-count';
  const seen = existsSync(marker) ? Number(readFileSync(marker, 'utf8')) : 0;
  writeFileSync(marker, String(seen + 1));
  expect(seen).toBeGreaterThan(0);
});
`);
    fixture.commit('add a flipping test');
    const unit = unitStatus(fixture);
    expect(unit?.status, evidenceText(unit)).toBe('flaky');
    expect(evidenceText(unit)).toMatch(/flip/);
  }, 60_000);
});

describe('deps round 3', () => {
  function auditStub(fixture: GitRepo): string {
    const bin = path.join(fixture.dir, 'bin');
    fixture.write('bin/npm', `#!/usr/bin/env node
if (process.argv.includes('audit')) {
  process.stdout.write(JSON.stringify({ vulnerabilities: {} }));
  process.exit(0);
}
process.exit(1);
`);
    chmodSync(path.join(bin, 'npm'), 0o755);
    return bin;
  }

  function deps(fixture: GitRepo, bin: string) {
    return runScript('scripts/loop/check-deps.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ], fixture.dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
  }

  it('round3: an npm workspace lock entry without a license field stays green', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      license: 'Apache-2.0',
      workspaces: ['packages/*'],
    }, null, 2)}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
    }, null, 2)}\n`);
    const generated = spawnSync('npm', [
      'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--offline',
    ], { cwd: fixture.dir, encoding: 'utf8' });
    expect(generated.status, generated.stderr).toBe(0);
    const bin = auditStub(fixture);
    fixture.commit('add workspace package');
    const result = deps(fixture, bin);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
    expect(evidenceText(result.json)).not.toMatch(/license unknown/i);
  });

  it('round3: a workspace package version change reads the root license', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      license: 'Apache-2.0',
      version: '1.0.0',
    })}\n`);
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'packages/core': { name: '@fx/core', version: '1.0.0' },
      },
    }, null, 2)}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.1',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'packages/core': { name: '@fx/core', version: '1.0.1' },
      },
    }, null, 2)}\n`);
    const bin = auditStub(fixture);
    fixture.commit('bump workspace package');
    const result = deps(fixture, bin);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
    expect(evidenceText(result.json)).not.toMatch(/license unknown/i);
  });

  it('round3: the real plan notes heading allows an install script', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({ name: 'deps-fixture', private: true, version: '1.0.0' })}\n`);
    fixture.write('package-lock.json', '{"side": "base"}\n');
    fixture.write('docs/loop/tickets/P0.8.md', `---
id: P0.8
scope:
  - "package.json"
protectedPathExceptions: []
---

## Files

- \`package.json\`

## Plan notes (checked against \`main\`)

- postinstall is named here
`);
    fixture.commit('base package');
    fixture.branch();
    fixture.write('package-lock.json', `${JSON.stringify({
      side: 'head',
      packages: {
        'node_modules/left-pad': {
          version: '1.0.0',
          license: 'MIT',
          hasInstallScript: true,
        },
      },
    }, null, 2)}\n`);
    const bin = auditStub(fixture);
    fixture.commit('lock with install script');
    const result = deps(fixture, bin);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
  });

  const apacheLicense = 'Apache License\nVersion 2.0, January 2004\n';

  it('round4: a workspace package with no license field uses the LICENSE file', () => {
    const fixture = repo();
    fixture.write('LICENSE', apacheLicense);
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      workspaces: ['packages/*'],
    }, null, 2)}\n`);
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root' },
        'packages/core': { name: '@fx/core', version: '1.0.0' },
      },
    }, null, 2)}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.1',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root' },
        'packages/core': { name: '@fx/core', version: '1.0.1' },
      },
    }, null, 2)}\n`);
    const bin = auditStub(fixture);
    fixture.commit('bump workspace package');
    const result = deps(fixture, bin);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
    expect(evidenceText(result.json)).not.toMatch(/license unknown/i);
  });

  it('round4: an installed manifest supplies a missing lock license', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({ name: 'deps-fixture', private: true, version: '1.0.0' })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'deps-fixture',
      lockfileVersion: 3,
      packages: {
        '': { name: 'deps-fixture' },
        'node_modules/busboy': { version: '1.6.0' },
      },
    }, null, 2)}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'deps-fixture',
      lockfileVersion: 3,
      packages: {
        '': { name: 'deps-fixture' },
        'node_modules/busboy': { version: '1.6.1' },
      },
    }, null, 2)}\n`);
    fixture.write('node_modules/busboy/package.json', `${JSON.stringify({
      name: 'busboy',
      licenses: [{ type: 'MIT' }],
    })}\n`);
    const bin = auditStub(fixture);
    fixture.commit('bump busboy');
    const result = deps(fixture, bin);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
    expect(evidenceText(result.json)).not.toMatch(/license unknown/i);
  });

  it('round4: a declared incompatible workspace license stays red', () => {
    const fixture = repo();
    fixture.write('LICENSE', apacheLicense);
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      workspaces: ['packages/*'],
    })}\n`);
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
    })}\n`);
    fixture.write('package-lock.json', '{"lockfileVersion":3,"packages":{}}\n');
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.1',
      license: 'GPL-3.0-only',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      lockfileVersion: 3,
      packages: {
        'packages/shell': { name: '@fx/shell', version: '1.0.1', license: 'GPL-3.0-only' },
      },
    }, null, 2)}\n`);
    const bin = auditStub(fixture);
    fixture.commit('switch license');
    const result = deps(fixture, bin);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
  });

  it('round5: a dependency on a workspace package with no license field uses the LICENSE file', () => {
    const fixture = repo();
    fixture.write('LICENSE', apacheLicense);
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      workspaces: ['packages/*'],
    }, null, 2)}\n`);
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
    })}\n`);
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root' },
        'packages/core': { name: '@fx/core', version: '1.0.0' },
        'node_modules/@fx/core': { resolved: 'packages/core', link: true },
        'packages/shell': { name: '@fx/shell', version: '1.0.0', license: 'Apache-2.0' },
      },
    }, null, 2)}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { '@fx/core': '*' },
    })}\n`);
    fixture.write('node_modules/@fx/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root' },
        'packages/core': { name: '@fx/core', version: '1.0.0' },
        'node_modules/@fx/core': { resolved: 'packages/core', link: true },
        'packages/shell': {
          name: '@fx/shell',
          version: '1.0.0',
          license: 'Apache-2.0',
          dependencies: { '@fx/core': '*' },
        },
      },
    }, null, 2)}\n`);
    const bin = auditStub(fixture);
    fixture.commit('depend on the workspace package');
    const result = deps(fixture, bin);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
    expect(evidenceText(result.json)).not.toMatch(/license unknown/i);
  });

  it('round5: a declared incompatible license on a workspace dependency stays red', () => {
    const fixture = repo();
    fixture.write('LICENSE', apacheLicense);
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      workspaces: ['packages/*'],
    })}\n`);
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
      license: 'GPL-3.0-only',
    })}\n`);
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
    })}\n`);
    fixture.write('package-lock.json', '{"lockfileVersion":3,"packages":{}}\n');
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { '@fx/core': '*' },
    })}\n`);
    fixture.write('node_modules/@fx/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
      license: 'GPL-3.0-only',
    })}\n`);
    const bin = auditStub(fixture);
    fixture.commit('depend on a GPL workspace package');
    const result = deps(fixture, bin);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
  });

  it('round5: an uninstalled package with no license stays red', () => {
    const fixture = repo();
    fixture.write('LICENSE', apacheLicense);
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      workspaces: ['packages/*'],
    })}\n`);
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
    })}\n`);
    fixture.write('package-lock.json', '{"lockfileVersion":3,"packages":{}}\n');
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base package');
    fixture.branch();
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { 'left-pad': '1.0.0' },
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      lockfileVersion: 3,
      packages: {
        'node_modules/left-pad': { version: '1.0.0' },
      },
    }, null, 2)}\n`);
    const bin = auditStub(fixture);
    fixture.commit('add a package with no license');
    const result = deps(fixture, bin);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/left-pad license unknown/);
  });

  function removeWorktree(dir: string) {
    spawnSync('git', ['worktree', 'remove', '--force', dir], { cwd: repoRoot(), encoding: 'utf8' });
    rmSync(dir, { recursive: true, force: true });
  }

  function realWorkspaceCopy(coreLicense?: string): string {
    const root = repoRoot();
    const dir = mkdtempSync(path.join(tmpdir(), 'p08-real-deps-'));
    const added = spawnSync('git', ['worktree', 'add', '--detach', dir, 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(added.status, added.stderr).toBe(0);
    const shell = {
      name: '@fx/shell',
      version: '0.0.0',
      license: 'Apache-2.0',
      dependencies: { '@memory-stack/core': '*' },
    };
    mkdirSync(path.join(dir, 'packages', 'shell'), { recursive: true });
    writeFileSync(path.join(dir, 'packages', 'shell', 'package.json'), `${JSON.stringify(shell, null, 2)}\n`);
    const sdkPath = path.join(dir, 'packages', 'sdk-js', 'package.json');
    const sdk = JSON.parse(readFileSync(sdkPath, 'utf8')) as { dependencies?: Record<string, string> };
    sdk.dependencies = { ...(sdk.dependencies ?? {}), '@memory-stack/core': '*' };
    writeFileSync(sdkPath, `${JSON.stringify(sdk, null, 2)}\n`);
    if (coreLicense) {
      const corePath = path.join(dir, 'packages', 'core', 'package.json');
      const core = JSON.parse(readFileSync(corePath, 'utf8')) as Record<string, unknown>;
      core.license = coreLicense;
      writeFileSync(corePath, `${JSON.stringify(core, null, 2)}\n`);
    }
    const generated = spawnSync('npm', [
      'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund',
    ], { cwd: dir, encoding: 'utf8' });
    expect(generated.status, `${generated.stderr}\n${generated.stdout}`).toBe(0);
    const installed = path.join(dir, 'node_modules', '@memory-stack', 'core', 'package.json');
    if (!existsSync(installed)) {
      rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true });
      symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
    }
    const lock = JSON.parse(readFileSync(path.join(dir, 'package-lock.json'), 'utf8')) as {
      packages?: Record<string, { link?: boolean }>;
    };
    expect(lock.packages?.['packages/shell']).toBeTruthy();
    expect(lock.packages?.['node_modules/@memory-stack/core']?.link).toBe(true);
    const stage = spawnSync('git', ['add', 'packages/shell/package.json', 'packages/sdk-js/package.json', 'packages/core/package.json', 'package-lock.json'], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(stage.status, stage.stderr).toBe(0);
    const commit = spawnSync('git', [
      '-c', 'core.hooksPath=/dev/null',
      '-c', 'user.name=Loop Test',
      '-c', 'user.email=a@example.com',
      'commit', '-m', 'depend on the workspace package',
    ], { cwd: dir, encoding: 'utf8' });
    expect(commit.status, commit.stderr).toBe(0);
    return dir;
  }

  function depsOnCopy(dir: string) {
    const bin = path.join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'npm'), `#!/usr/bin/env node
if (process.argv.includes('audit')) {
  process.stdout.write(JSON.stringify({ vulnerabilities: {} }));
  process.exit(0);
}
process.exit(1);
`);
    chmodSync(path.join(bin, 'npm'), 0o755);
    return runScript('scripts/loop/check-deps.mjs', [
      '--repo', dir,
      '--base', 'origin/main',
      '--ticket', 'P0.8',
    ], dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
  }

  it('round5: a real copy accepts a workspace dependency with no license field', () => {
    const dir = realWorkspaceCopy();
    try {
      const result = depsOnCopy(dir);
      expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
      expect(evidenceText(result.json)).not.toMatch(/license unknown/i);
    } finally {
      removeWorktree(dir);
    }
  }, 180_000);

  it('round5: a real copy keeps GPL-3.0-only on the workspace package red', () => {
    const dir = realWorkspaceCopy('GPL-3.0-only');
    try {
      const result = depsOnCopy(dir);
      expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
      expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
    } finally {
      removeWorktree(dir);
    }
  }, 180_000);

  function trackedBrief(): string {
    return '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n';
  }

  function branchWithLicense(rootLicense: string | undefined): GitRepo {
    const fixture = repo();
    fixture.write('LICENSE', apacheLicense);
    const root: Record<string, unknown> = {
      name: 'root',
      private: true,
      workspaces: ['packages/*'],
    };
    if (rootLicense) root.license = rootLicense;
    fixture.write('package.json', `${JSON.stringify(root, null, 2)}\n`);
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
      license: 'Apache-2.0',
    })}\n`);
    const rootEntry: Record<string, unknown> = { name: 'root' };
    if (rootLicense) rootEntry.license = rootLicense;
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: { '': rootEntry },
    }, null, 2)}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', trackedBrief());
    fixture.commit('base package');
    fixture.branch();
    return fixture;
  }

  function checkHead(fixture: GitRepo) {
    const bin = auditStub(fixture);
    fixture.commit('change dependencies');
    return deps(fixture, bin);
  }

  function writeUnlicensedDep(fixture: GitRepo, options: {
    manifest: Record<string, unknown>;
    lockEntry: Record<string, unknown>;
    installed?: Record<string, unknown>;
  }) {
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { 'zz-unlicensed-pkg': '1.0.0' },
    }, null, 2)}\n`);
    fixture.write('tests/fixtures/zz/package.json', `${JSON.stringify(options.manifest)}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'node_modules/zz-unlicensed-pkg': options.lockEntry,
      },
    }, null, 2)}\n`);
    if (options.installed) {
      fixture.write('node_modules/zz-unlicensed-pkg/package.json', `${JSON.stringify(options.installed)}\n`);
    }
  }

  it('f27: a same-named manifest outside the workspaces does not license an uninstalled package', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeUnlicensedDep(fixture, {
      manifest: { name: 'zz-unlicensed-pkg' },
      lockEntry: { version: '1.0.0' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-unlicensed-pkg license unknown/);
  });

  it('f27: a same-named manifest does not license an installed package that declares no license', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeUnlicensedDep(fixture, {
      manifest: { name: 'zz-unlicensed-pkg' },
      lockEntry: { version: '1.0.0' },
      installed: { name: 'zz-unlicensed-pkg', version: '1.0.0' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-unlicensed-pkg license unknown/);
  });

  it('f27: a same-named manifest that declares MIT does not license an unlicensed package', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeUnlicensedDep(fixture, {
      manifest: { name: 'zz-unlicensed-pkg', license: 'MIT' },
      lockEntry: { version: '1.0.0' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-unlicensed-pkg license unknown/);
  });

  it('f27: a resolved path without link true does not supply a license', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeUnlicensedDep(fixture, {
      manifest: { name: 'zz-unlicensed-pkg', license: 'MIT' },
      lockEntry: { version: '1.0.0', resolved: 'tests/fixtures/zz' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-unlicensed-pkg license unknown/);
  });

  it('f27: GPL-3.0-only on the lock entry stays red beside a same-named manifest', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeUnlicensedDep(fixture, {
      manifest: { name: 'zz-unlicensed-pkg', license: 'MIT' },
      lockEntry: { version: '1.0.0', license: 'GPL-3.0-only' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
    expect(evidenceText(result.json)).not.toMatch(/zz-unlicensed-pkg license unknown/);
  });

  it('f27: GPL-3.0-only on the installed manifest stays red beside a same-named manifest', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeUnlicensedDep(fixture, {
      manifest: { name: 'zz-unlicensed-pkg', license: 'MIT' },
      lockEntry: { version: '1.0.0' },
      installed: { name: 'zz-unlicensed-pkg', version: '1.0.0', license: 'GPL-3.0-only' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
    expect(evidenceText(result.json)).not.toMatch(/zz-unlicensed-pkg license unknown/);
  });

  function writeWorkspaceLink(fixture: GitRepo, core: Record<string, unknown>, decoyPath: string, decoy: Record<string, unknown>) {
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
      dependencies: { '@fx/core': '*' },
    }, null, 2)}\n`);
    fixture.write('packages/core/package.json', `${JSON.stringify(core)}\n`);
    fixture.write(decoyPath, `${JSON.stringify(decoy)}\n`);
    fixture.write('node_modules/@fx/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root' },
        'packages/core': { name: '@fx/core', version: '1.0.0' },
        'node_modules/@fx/core': { resolved: 'packages/core', link: true },
        'packages/shell': {
          name: '@fx/shell',
          version: '1.0.0',
          license: 'Apache-2.0',
          dependencies: { '@fx/core': '*' },
        },
      },
    }, null, 2)}\n`);
  }

  it('f27: a workspace link keeps resolving from the manifest at its resolved path', () => {
    const fixture = repo();
    fixture.write('LICENSE', apacheLicense);
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      workspaces: ['packages/*'],
    }, null, 2)}\n`);
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
    })}\n`);
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root' },
        'packages/core': { name: '@fx/core', version: '1.0.0' },
        'packages/shell': { name: '@fx/shell', version: '1.0.0', license: 'Apache-2.0' },
      },
    }, null, 2)}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', trackedBrief());
    fixture.commit('base package');
    fixture.branch();
    writeWorkspaceLink(
      fixture,
      { name: '@fx/core', version: '1.0.0' },
      'tests/fixtures/decoy/package.json',
      { name: '@fx/core', license: 'GPL-3.0-only' },
    );
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
    expect(evidenceText(result.json)).not.toMatch(/license unknown|GPL-3.0/i);
  });

  it('f27: GPL-3.0-only on a linked workspace manifest stays red', () => {
    const fixture = repo();
    fixture.write('LICENSE', apacheLicense);
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      license: 'Apache-2.0',
      workspaces: ['packages/*'],
    }, null, 2)}\n`);
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
    })}\n`);
    fixture.write('packages/shell/package.json', `${JSON.stringify({
      name: '@fx/shell',
      version: '1.0.0',
      license: 'Apache-2.0',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'packages/core': { name: '@fx/core', version: '1.0.0' },
        'packages/shell': { name: '@fx/shell', version: '1.0.0', license: 'Apache-2.0' },
      },
    }, null, 2)}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', trackedBrief());
    fixture.commit('base package');
    fixture.branch();
    writeWorkspaceLink(
      fixture,
      { name: '@fx/core', version: '1.0.0', license: 'GPL-3.0-only' },
      'aaa-decoy/package.json',
      { name: '@fx/core', license: 'MIT' },
    );
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/@fx\/core license GPL-3.0/);
  });

  function writeAlias(fixture: GitRepo, installed: Record<string, unknown>) {
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'node_modules/zz-alias': { name: 'zz-real', version: '1.0.0' },
      },
    }, null, 2)}\n`);
    fixture.write('node_modules/zz-alias/package.json', `${JSON.stringify(installed)}\n`);
  }

  it('f28: an alias lock entry reads the license from the installed manifest at the key path', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeAlias(fixture, { name: 'zz-real', licenses: [{ type: 'MIT' }] });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
    expect(evidenceText(result.json)).not.toMatch(/license unknown/i);
  });

  it('f28: an alias whose installed manifest is GPL-3.0-only stays red', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeAlias(fixture, { name: 'zz-real', licenses: [{ type: 'GPL-3.0-only' }] });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-alias license GPL-3.0/);
  });

  it('f28: an alias with no license stays red', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeAlias(fixture, { name: 'zz-real', version: '1.0.0' });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-alias license unknown/);
  });

  function writeHeadLock(fixture: GitRepo, packages: Record<string, unknown>, files: Array<[string, string]> = []) {
    for (const [rel, content] of files) fixture.write(rel, content);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        ...packages,
      },
    }, null, 2)}\n`);
  }

  it('f29: a nested lock entry does not take a license from a top-level link', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/evil': { resolved: 'tests/fixtures/zz', link: true },
      'packages/core/node_modules/evil': { version: '1.0.0' },
    }, [
      ['tests/fixtures/zz/package.json', `${JSON.stringify({ name: 'evil', version: '1.0.0', license: 'MIT' })}\n`],
    ]);
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/evil license unknown/);
  });

  it('f29: a nested lock entry does not take a license from a workspace link', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/evil': { resolved: 'packages/core', link: true },
      'packages/shell/node_modules/evil': { version: '1.0.0' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/evil license unknown/);
  });

  it('f29: a nested lock entry does not take a license from a top-level alias', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/zz-alias': { name: 'zz-real', version: '1.0.0' },
      'packages/core/node_modules/zz-alias': { version: '1.0.0' },
    }, [
      ['node_modules/zz-alias/package.json', `${JSON.stringify({ name: 'zz-real', license: 'MIT' })}\n`],
    ]);
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-alias license unknown/);
  });

  it('f29: a nested lock entry does not take a license from a hoisted other version', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/bb': { version: '2.0.0', license: 'MIT' },
      'node_modules/aa/node_modules/bb': { version: '1.0.0' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/bb license unknown/);
  });

  it('f29: a lock-only alias does not take a license from the real package name', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/zz-alias': { name: 'zz-real', version: '1.0.0' },
      'node_modules/zz-real': { version: '1.0.0', license: 'MIT' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-alias license unknown/);
  });

  it('f29: GPL-3.0-only on the nested installed manifest stays red beside a linked package', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/evil': { resolved: 'tests/fixtures/zz', link: true },
      'packages/core/node_modules/evil': { version: '1.0.0' },
    }, [
      ['tests/fixtures/zz/package.json', `${JSON.stringify({ name: 'evil', license: 'MIT' })}\n`],
      ['packages/core/node_modules/evil/package.json', `${JSON.stringify({ name: 'evil', license: 'GPL-3.0-only' })}\n`],
    ]);
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/evil license GPL-3.0/);
  });

  it('f30: an installed GPL manifest beats a MIT license on a transitive lock entry', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/zz-host': { version: '1.0.0', license: 'MIT', dependencies: { evil: '1.0.0' } },
      'node_modules/evil': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/evil/package.json', `${JSON.stringify({ name: 'evil', version: '1.0.0', license: 'GPL-3.0-only' })}\n`],
    ]);
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/evil license GPL-3.0/);
  });

  it('f30: a compatible license mismatch between the lock entry and the installed manifest stays red', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/zz-mismatch': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-mismatch/package.json', `${JSON.stringify({ name: 'zz-mismatch', license: 'Apache-2.0' })}\n`],
    ]);
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-mismatch license unknown/);
  });

  it('f31: an AND expression that includes GPL-3.0-only stays red', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/zz-expression': { version: '1.0.0', license: 'GPL-3.0-only AND (MIT OR BSD-3-Clause)' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
  });

  it('f31: MIT AND Apache-2.0 is accepted', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/zz-and': { version: '1.0.0', license: 'MIT AND Apache-2.0' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
  });

  it('f31: MIT OR Apache-2.0 stays accepted', () => {
    const fixture = branchWithLicense('Apache-2.0');
    writeHeadLock(fixture, {
      'node_modules/zz-or': { version: '1.0.0', license: 'MIT OR Apache-2.0' },
    });
    const result = checkHead(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
  });
});

function runContainer(user: string, services: string) {
  const fixture = repo();
  fixture.write('package.json', `${JSON.stringify({ name: 'image-fixture', private: true })}\n`);
  fixture.commit('base');
  fixture.branch();
  fixture.write('Dockerfile', 'FROM scratch\n');
  fixture.write('docker-compose.yml', 'services:\n  novacortex:\n    image: scratch\n');
  fixture.commit('image files');
  const bin = path.join(fixture.dir, 'bin');
  fixture.write('bin/docker', `#!/bin/sh
cmd="$1"
if [ "$cmd" = "version" ] || [ "$cmd" = "build" ]; then
  exit 0
fi
if [ "$cmd" = "image" ]; then
  printf '%s\\n' "$DOCKER_USER"
  exit 0
fi
if [ "$cmd" = "compose" ]; then
  printf '%s\\n' "$DOCKER_SERVICES"
  exit 0
fi
exit 1
`);
  chmodSync(path.join(bin, 'docker'), 0o755);
  const out = path.join(tempDir(), 'report.json');
  const result = runScript('scripts/loop/ci.mjs', [
    '--ticket', 'P0.8',
    '--repo', fixture.dir,
    '--base', 'main',
    '--checks', 'container',
    '--out', out,
  ], fixture.dir, {
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    DOCKER_USER: user,
    DOCKER_SERVICES: services,
  });
  const report = result.code === 20 ? null : readReport(out);
  return { result, check: report?.checks.find((item) => item.name === 'container') };
}

const greenTest = `import { test } from 'node:test';
import assert from 'node:assert/strict';

test('passes already', () => {
  assert.equal(1, 1);
});
`;

const redTest = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('fails because the implementation is missing', () => {
  const result = spawnSync(process.execPath, ['scripts/impl.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'missing functionality');
});
`;

const flakyTest = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';

test('deliberately flaky', () => {
  const marker = '.flaky-marker';
  if (!existsSync(marker)) {
    writeFileSync(marker, '1');
    assert.fail('flip');
  }
});
`;

const HEAD_SHA = 'a'.repeat(40);

function sampleReport(unitStatus: string) {
  const names = [
    'build', 'typecheck', 'lint', 'unit', 'tests-first', 'port-gate', 'regression',
    'bench-t1', 'authorship', 'secrets', 'scope', 'deps', 'container', 'pr-body', 'verdict',
  ];
  return {
    ticket: 'P0.8',
    headSha: HEAD_SHA,
    checks: names.map((name) => ({
      name,
      status: name === 'unit' ? unitStatus : defaultStatus(name),
      durationMs: 1,
      evidence: defaultStatus(name) === 'na' ? 'not built yet' : 'ok',
    })),
  };
}

function defaultStatus(name: string): string {
  if (name === 'port-gate' || name === 'regression' || name === 'bench-t1' || name === 'verdict') return 'na';
  if (name === 'container') return 'na';
  return 'pass';
}

function prBody(unitStatus: string): string {
  return `# P0.8

## Goal

See docs/loop/tickets/P0.8.md

## Changes

- scripts/loop/ci.mjs: entry

## Tests

- Tests written first: tests/loop/ci.test.ts
- Full run: npm test twice: 1 passed / 0 failed / 0 flaky

## Metrics before and after

| Metric | Before | After |
|---|---|---|
| Tier 1 total (of 40) | na | na |
| F / P / T / Z | na | na |
| p95 search latency (ms) | na | na |
| Port gate (K tickets): exit code, files ported | na | na |

## CI report

Head SHA: \`${HEAD_SHA}\`

| Check | Status |
|---|---|
| build-typecheck-lint | pass |
| unit | ${unitStatus} |
| tests-first | pass |
| port-gate | na (not built yet) |
| regression | na (not built yet) |
| bench-t1 | na (not built yet) |
| authorship | pass |
| secrets | pass |
| scope | pass |
| deps | pass |
| container | na (docker not available) |
| pr-body | pass |

## Resources used

Iterations: 1 of 12. Runtime: 1s. Tokens: unknown.

## Risks

- none

## Open questions

- none
- Protected paths touched: scripts/loop/ (allowed by the brief)
- Known deviations touched: none
`;
}

describe('hardening follow-up', () => {
  const apacheLicense = 'Apache License\nVersion 2.0, January 2004\nSynthetic fixture.\n';
  const mitLicense = 'Permission is hereby granted, free of charge, to any person.\nSynthetic fixture.\n';
  const buslLicense = 'Business Source License 1.1\nSynthetic fixture.\nChange date 2030-01-01.\n';
  const gplLicense = 'GNU General Public License\nVersion 3, 29 June 2007\nSynthetic fixture.\n';

  function auditStub(fixture: GitRepo): string {
    const bin = path.join(fixture.dir, 'bin');
    fixture.write('bin/npm', `#!/usr/bin/env node
if (process.argv.includes('audit')) {
  process.stdout.write(JSON.stringify({ vulnerabilities: {} }));
  process.exit(0);
}
process.exit(1);
`);
    chmodSync(path.join(bin, 'npm'), 0o755);
    return bin;
  }

  function depsOf(fixture: GitRepo, bin: string) {
    return runScript('scripts/loop/check-deps.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ], fixture.dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
  }

  function brief(plan = ''): string {
    return `---
id: P0.8
scope:
  - "package.json"
protectedPathExceptions: []
---

## Files

- \`package.json\`
${plan}`;
  }

  function start(plan = ''): GitRepo {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      license: 'Apache-2.0',
      version: '1.0.0',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: { '': { name: 'root', license: 'Apache-2.0' } },
    })}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', brief(plan));
    fixture.commit('base package');
    fixture.branch();
    return fixture;
  }

  function writeLock(fixture: GitRepo, packages: Record<string, unknown>, files: Array<[string, string]> = []) {
    for (const [rel, content] of files) fixture.write(rel, content);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        ...packages,
      },
    })}\n`);
  }

  function check(fixture: GitRepo) {
    const bin = auditStub(fixture);
    fixture.commit('change dependencies');
    return depsOf(fixture, bin);
  }

  function integrity(body: string): string {
    return `sha512-${body}`;
  }

  it('f65: an installed manifest with no license does not accept the lock license', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-none': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-none/package.json', `${JSON.stringify({ name: 'zz-none', version: '1.0.0' })}\n`],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-none license unknown/);
  });

  it('f65: an empty string license does not accept the lock license', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-empty': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-empty/package.json', `${JSON.stringify({ name: 'zz-empty', version: '1.0.0', license: '' })}\n`],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-empty license unknown/);
  });

  it('f65: an unparseable installed manifest does not accept the lock license', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-bad': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-bad/package.json', '{\n'],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-bad license unknown/);
  });

  it('f65: license.type GPL-3.0-only stays red when the lock says MIT', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-object': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-object/package.json', `${JSON.stringify({
        name: 'zz-object',
        version: '1.0.0',
        license: { type: 'GPL-3.0-only' },
      })}\n`],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-object license GPL-3.0/);
  });

  it('f65: license.type MIT is accepted when the lock has no license', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-object-ok': { version: '1.0.0' },
    }, [
      ['node_modules/zz-object-ok/package.json', `${JSON.stringify({
        name: 'zz-object-ok',
        version: '1.0.0',
        license: { type: 'MIT' },
      })}\n`],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
  });

  it('f65: a workspace lock license is not used before the tracked manifest', () => {
    const fixture = start();
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.1',
      license: { type: 'GPL-3.0-only' },
    })}\n`);
    writeLock(fixture, {
      'packages/core': { name: '@fx/core', version: '1.0.1', license: 'MIT' },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
  });

  it('f65: a workspace lock license does not license a manifest that declares none', () => {
    const fixture = start();
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.1',
    })}\n`);
    writeLock(fixture, {
      'packages/core': { name: '@fx/core', version: '1.0.1', license: 'MIT' },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/license unknown/);
  });

  it('f66: npm-shrinkwrap.json is the lock npm installs', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-clean': { version: '1.0.0', license: 'MIT' },
    });
    fixture.write('npm-shrinkwrap.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'node_modules/zz-hidden': { version: '1.0.0', license: 'GPL-3.0-only' },
      },
    })}\n`);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
  });

  it('f66: a lockfileVersion below 2 is red', () => {
    const fixture = start();
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 1,
      packages: {
        'node_modules/zz-old': { version: '1.0.0', license: 'MIT' },
      },
    })}\n`);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/lockfileVersion 1 is below 2/);
  });

  it('f66: a lock with no packages map is red', () => {
    const fixture = start();
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 1,
      dependencies: {
        'zz-hidden': { version: '1.0.0', license: 'GPL-3.0-only' },
      },
    })}\n`);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/no packages map/);
  });

  function expectLicense(expression: string, status: 'pass' | 'fail') {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-expr': { version: '1.0.0', license: expression },
    });
    const result = check(fixture);
    expect(result.json, `${expression}\n${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status });
    return evidenceText(result.json);
  }

  it('f67: a dangling OR is red', () => {
    expect(expectLicense('MIT OR', 'fail')).toMatch(/not compatible|unknown/);
  });

  it('f67: a leading OR is red', () => {
    expect(expectLicense('OR MIT', 'fail')).toMatch(/not compatible|unknown/);
  });

  it('f67: a dangling AND is red', () => {
    expect(expectLicense('MIT AND', 'fail')).toMatch(/not compatible|unknown/);
  });

  it('f67: unbalanced parentheses are red', () => {
    expect(expectLicense('MIT OR (Apache-2.0', 'fail')).toMatch(/not compatible|unknown/);
  });

  it('f67: OR binds looser than AND', () => {
    expectLicense('MIT OR MIT AND GPL-3.0-only', 'pass');
  });

  it('f72: prose that says install does not allow an install script', () => {
    const fixture = start(`
## Plan notes (checked against \`main\`)

- Helpers may bring install scripts. Anything not listed there is red.
`);
    writeLock(fixture, {
      'node_modules/zz-script': {
        version: '1.0.0',
        license: 'MIT',
        hasInstallScript: true,
      },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/adds an install script/);
  });

  it('f72: a non-registry resolved URL is red', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-remote': {
        version: '1.0.0',
        license: 'MIT',
        resolved: 'https://registry.example/zz-remote/-/zz-remote-1.0.0.tgz',
        integrity: integrity('a'.repeat(44)),
      },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/resolved host is not the npm registry/);
    expect(evidenceText(result.json)).not.toMatch(/registry\.example/);
  });

  it('f72: an integrity change without a version change is red', () => {
    const fixture = repo();
    const pin = {
      version: '1.0.0',
      license: 'MIT',
      resolved: 'https://registry.npmjs.org/zz-pin/-/zz-pin-1.0.0.tgz',
      integrity: integrity('a'.repeat(44)),
    };
    fixture.write('package.json', `${JSON.stringify({ name: 'root', private: true, license: 'Apache-2.0' })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'node_modules/zz-pin': pin,
      },
    })}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', brief());
    fixture.commit('base package');
    fixture.branch();
    writeLock(fixture, {
      'node_modules/zz-pin': { ...pin, integrity: integrity('b'.repeat(44)) },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/integrity changed/);
    expect(evidenceText(result.json)).not.toMatch(/sha512-/);
  });

  it('f75: a shipped BUSL license file is red when metadata says Apache-2.0', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-busl': { version: '1.0.0', license: 'Apache-2.0' },
    }, [
      ['node_modules/zz-busl/package.json', `${JSON.stringify({ name: 'zz-busl', version: '1.0.0', license: 'Apache-2.0' })}\n`],
      ['node_modules/zz-busl/LICENSE', buslLicense],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-busl license file BUSL-1\.1/);
  });

  it('f75: a shipped COPYING file that is GPL is red when metadata says MIT', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-copying': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-copying/package.json', `${JSON.stringify({ name: 'zz-copying', version: '1.0.0', license: 'MIT' })}\n`],
      ['node_modules/zz-copying/COPYING', gplLicense],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-copying license file GPL-3\.0/);
  });

  it('f75: a shipped license file that disagrees with compatible metadata is red', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-disagree': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-disagree/package.json', `${JSON.stringify({ name: 'zz-disagree', version: '1.0.0', license: 'MIT' })}\n`],
      ['node_modules/zz-disagree/LICENSE.md', apacheLicense],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/license file Apache-2\.0 disagrees with MIT/);
  });

  it('f75: a shipped MIT license file that matches metadata stays green', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-match': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-match/package.json', `${JSON.stringify({ name: 'zz-match', version: '1.0.0', license: 'MIT' })}\n`],
      ['node_modules/zz-match/LICENSE', mitLicense],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
  });

  function productToken(kind: string, body: string): string {
    return `${'nc_'}${kind}${body}`;
  }

  it('f72: an admin token containing a hyphen is red', () => {
    const token = productToken('agt_', 'ab-cd'.repeat(4));
    const fixture = repo();
    fixture.branch();
    fixture.write('notes/sample.txt', `token=${token}\n`);
    fixture.commit('add note');
    const result = runScript('scripts/loop/check-secrets.mjs', ['--repo', fixture.dir, '--base', 'main']);
    const blob = `${result.stdout}\n${evidenceText(result.json)}`;
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/nc-token/);
    expect(blob).not.toContain(token);
  });

  it('f72: an admin token containing an underscore is red', () => {
    const token = productToken('boot_', 'ab_cd'.repeat(4));
    const fixture = repo();
    fixture.branch();
    fixture.write('notes/sample.txt', `token=${token}\n`);
    fixture.commit('add note');
    const result = runScript('scripts/loop/check-secrets.mjs', ['--repo', fixture.dir, '--base', 'main']);
    const blob = `${result.stdout}\n${evidenceText(result.json)}`;
    expect(result.json, result.stderr).toMatchObject({ name: 'secrets', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/nc-token/);
    expect(blob).not.toContain(token);
  });

  it('f72: a 5 MB binary outside the file list is red', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    fixture.write('allowed.js', lines(80, 'a'));
    fixture.write('payload.bin', `\0${'x'.repeat(5 * 1024 * 1024)}`);
    fixture.commit('add a binary');
    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/payload\.bin/);
  });

  function manifest(statusK3: string, statusK5: string) {
    return `${JSON.stringify({
      schema: 1,
      modules: [
        {
          id: 'K.3',
          files: [{ file: 'tests/core/a.test.ts', module: 'K.3', status: statusK3 }],
        },
        {
          id: 'K.5',
          files: [{ file: 'tests/core/b.test.ts', module: 'K.5', status: statusK5 }],
        },
      ],
    }, null, 2)}\n`;
  }

  function k5Brief(): string {
    return `---
id: K.5
scope:
  - "tests/port/manifest.json"
protectedPathExceptions:
  - "tests/port/manifest.json"
---

## Files

- \`tests/port/manifest.json\` (status of module K.5 only)
`;
  }

  function scopeK5(fixture: GitRepo) {
    return runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'K.5',
    ]);
  }

  it('f72: changing another module status in the port manifest is red', () => {
    const fixture = repo();
    fixture.write('docs/loop/tickets/K.5.md', k5Brief());
    fixture.write('tests/port/manifest.json', manifest('ported', 'open'));
    fixture.commit('base manifest');
    fixture.branch();
    fixture.write('tests/port/manifest.json', manifest('open', 'open'));
    fixture.commit('edit another module');
    const result = scopeK5(fixture);
    expect(result.json, result.stderr).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/K\.3/);
  });

  it('f72: changing the ticket module status in the port manifest stays green', () => {
    const fixture = repo();
    fixture.write('docs/loop/tickets/K.5.md', k5Brief());
    fixture.write('tests/port/manifest.json', manifest('ported', 'open'));
    fixture.commit('base manifest');
    fixture.branch();
    fixture.write('tests/port/manifest.json', manifest('ported', 'ported'));
    fixture.commit('edit own module');
    const result = scopeK5(fixture);
    expect(result.json, result.stderr).toMatchObject({ name: 'scope', status: 'pass' });
  });

  it('f72: a later commit that skips an acceptance test is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.write('tests/accept.test.mjs', `import { test } from 'node:test';

test.skip('fails because the implementation is missing', () => {
});
`);
    fixture.commit('skip the acceptance test');
    const result = runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, result.stderr).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/skip|expect/);
  });

  it('f72: a later commit that only adds implementation stays green', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.write('src/impl.mjs', 'export const ready = false;\n');
    fixture.commit('implement');
    const result = runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'pass' });
  });

  function runTestsFirst(fixture: GitRepo) {
    return runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
  }

  function acceptThen(firstBody: string, secondBody: string) {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', firstBody);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.write('tests/accept.test.mjs', secondBody);
    fixture.commit('edit the acceptance test');
    return runTestsFirst(fixture);
  }

  const failingAssert = `import { test } from 'node:test';
import assert from 'node:assert/strict';

function expect(value) {
  return { toBe(other) { assert.equal(value, other, 'missing functionality'); } };
}

test('fails because the implementation is missing', () => {
  expect(1).toBe(0);
});
`;

  it('r2: GPL-3.0-only AND OR MIT is red', () => {
    expect(expectLicense('GPL-3.0-only AND OR MIT', 'fail')).toMatch(/not compatible|unknown/);
  });

  it('r2: MIT OR () is red', () => {
    expect(expectLicense('MIT OR ()', 'fail')).toMatch(/not compatible|unknown/);
  });

  it('r2: a repeated identifier without an operator is red', () => {
    expect(expectLicense('MIT MIT AND GPL-3.0-only OR MIT', 'fail')).toMatch(/not compatible|unknown/);
  });

  it('r2: empty parentheses in one alternative are red', () => {
    expect(expectLicense('GPL-3.0-only AND () OR MIT', 'fail')).toMatch(/not compatible|unknown/);
  });

  it('r2: WITH in one alternative is red', () => {
    expect(expectLicense('GPL-3.0-only AND MIT WITH OR MIT', 'fail')).toMatch(/not compatible|unknown/);
  });

  it('r2: a shrinkwrap copy does not hide package-lock.json', () => {
    const fixture = start();
    fixture.write('npm-shrinkwrap.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: { '': { name: 'root', license: 'Apache-2.0' } },
    })}\n`);
    writeLock(fixture, {
      'node_modules/zz-gpl': {
        version: '1.0.0',
        license: 'GPL-3.0-only',
        hasInstallScript: true,
        resolved: 'https://registry.example/zz-gpl/-/zz-gpl-1.0.0.tgz',
      },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
  });

  it('r2: a lockfileVersion 3 file with no packages map is red', () => {
    const fixture = start();
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
    })}\n`);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/no packages map/);
  });

  it('r2: an invalid package-lock stays red beside a valid shrinkwrap', () => {
    const fixture = start();
    fixture.write('npm-shrinkwrap.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'node_modules/zz-clean': { version: '1.0.0', license: 'MIT' },
      },
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 1,
      dependencies: { 'zz-old': { version: '1.0.0' } },
    })}\n`);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/lockfileVersion 1 is below 2|no packages map/);
  });

  it('r2: license.type MIT does not hide a GPL licenses entry', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-both': { version: '1.0.0' },
    }, [
      ['node_modules/zz-both/package.json', `${JSON.stringify({
        name: 'zz-both',
        version: '1.0.0',
        license: { type: 'MIT' },
        licenses: [{ type: 'GPL-3.0-only' }],
      })}\n`],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
  });

  it('r2: a resolved tarball without integrity is red', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-tarball': {
        version: '1.0.0',
        license: 'MIT',
        resolved: 'https://registry.npmjs.org/zz-tarball/-/zz-tarball-1.0.0.tgz',
      },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/integrity is missing/);
    expect(evidenceText(result.json)).not.toMatch(/registry\.npmjs\.org/);
  });

  it('r2: dropping integrity and retargeting the tarball is red', () => {
    const fixture = repo();
    const pin = {
      version: '1.0.0',
      license: 'MIT',
      resolved: 'https://registry.npmjs.org/zz-pin/-/zz-pin-1.0.0.tgz',
      integrity: integrity('a'.repeat(44)),
    };
    fixture.write('package.json', `${JSON.stringify({ name: 'root', private: true, license: 'Apache-2.0' })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'node_modules/zz-pin': pin,
      },
    })}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', brief());
    fixture.commit('base package');
    fixture.branch();
    writeLock(fixture, {
      'node_modules/zz-pin': {
        version: '1.0.0',
        license: 'MIT',
        resolved: 'https://registry.npmjs.org/zz-other/-/zz-other-9.9.9.tgz',
      },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/integrity is missing/);
  });

  it('r2: a LICENCE file that is GPL is red when metadata says MIT', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-licence': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-licence/package.json', `${JSON.stringify({ name: 'zz-licence', version: '1.0.0', license: 'MIT' })}\n`],
      ['node_modules/zz-licence/LICENCE', gplLicense],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3\.0/);
  });

  it('r2: an added dependency with a BUSL license file is red', () => {
    const fixture = start();
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      license: 'Apache-2.0',
      version: '1.0.0',
      dependencies: { 'zz-added': '1.0.0' },
    })}\n`);
    fixture.write('node_modules/zz-added/package.json', `${JSON.stringify({
      name: 'zz-added',
      version: '1.0.0',
      license: 'MIT',
    })}\n`);
    fixture.write('node_modules/zz-added/LICENSE', buslLicense);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/BUSL-1\.1/);
  });

  it('r2: an AGPL license file is red when metadata says MIT', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-agpl': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-agpl/package.json', `${JSON.stringify({ name: 'zz-agpl', version: '1.0.0', license: 'MIT' })}\n`],
      ['node_modules/zz-agpl/LICENSE', 'GNU Affero General Public License\nSynthetic fixture.\n'],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/AGPL/);
  });

  it('r2: an LGPL license file is red when metadata says MIT', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-lgpl': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-lgpl/package.json', `${JSON.stringify({ name: 'zz-lgpl', version: '1.0.0', license: 'MIT' })}\n`],
      ['node_modules/zz-lgpl/LICENSE', 'GNU Lesser General Public License\nSynthetic fixture.\n'],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/LGPL/);
  });

  it('r2: an SSPL license file is red when metadata says MIT', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-sspl': { version: '1.0.0', license: 'MIT' },
    }, [
      ['node_modules/zz-sspl/package.json', `${JSON.stringify({ name: 'zz-sspl', version: '1.0.0', license: 'MIT' })}\n`],
      ['node_modules/zz-sspl/LICENSE', 'Server Side Public License\nSynthetic fixture.\n'],
    ]);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/SSPL/);
  });

  it('r2: a lock key with parent segments is red', () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'loop-outside-'));
    temps.push(outside);
    writeFileSync(path.join(outside, 'package.json'), `${JSON.stringify({ name: 'outside', license: 'MIT' })}\n`);
    const fixture = start();
    writeLock(fixture, {
      [`node_modules/../../${path.basename(outside)}`]: { version: '1.0.0' },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/leaves the repository/);
  });

  it('r2: a trailing slash does not hide the workspace manifest', () => {
    const fixture = start();
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.1',
      license: 'GPL-3.0-only',
    })}\n`);
    writeLock(fixture, {
      'packages/core/': { name: '@fx/core', version: '1.0.1', license: 'MIT' },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
  });

  it('r2: a link entry reads the manifest at its target', () => {
    const fixture = start();
    fixture.write('vendor/zz-link/package.json', `${JSON.stringify({
      name: 'zz-link',
      version: '1.0.0',
      license: 'GPL-3.0-only',
    })}\n`);
    writeLock(fixture, {
      'node_modules/zz-link': { link: true, resolved: 'vendor/zz-link' },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3.0/);
  });

  it('r2: renaming a test file to a non-test name is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');
    mkdirSync(path.join(fixture.dir, 'notes'), { recursive: true });
    fixture.git(['mv', 'tests/accept.test.mjs', 'notes/accept.mjs']);
    fixture.commit('rename the test');
    const result = runTestsFirst(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/deleted test file/);
  });

  it('r2: deleting a test file is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.git(['rm', 'tests/accept.test.mjs']);
    fixture.commit('remove the test');
    const result = runTestsFirst(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/deleted test file/);
  });

  it('r2: dropping an it block is red', () => {
    const two = `${redTest}\ntest('second check', () => { assert.equal(1, 0, 'missing functionality'); });\n`;
    const result = acceptThen(two, redTest);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/it\/test count decreased/);
  });

  it('r2: removing an expect call is red', () => {
    const result = acceptThen(failingAssert, `import { test } from 'node:test';
import assert from 'node:assert/strict';

test('fails because the implementation is missing', () => {
  assert.equal(1, 0, 'missing functionality');
});
`);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/expect/);
  });

  it('r2: raising a timeout is red', () => {
    const slow = `import { test } from 'node:test';
import assert from 'node:assert/strict';

test('fails because the implementation is missing', { timeout: 1000 }, () => {
  assert.equal(1, 0, 'missing functionality');
});
`;
    const slower = slow.replace('timeout: 1000', 'timeout: 5000');
    const result = acceptThen(slow, slower);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/timeout raised/);
  });

  it('r2: changing an expected literal is red', () => {
    const changed = failingAssert.replace('toBe(0)', 'toBe(1)');
    const result = acceptThen(failingAssert, changed);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/changed expected value/);
  });

  it('r2: a skip option is red', () => {
    const skipped = `import { test } from 'node:test';
import assert from 'node:assert/strict';

test('fails because the implementation is missing', { skip: true }, () => {
  assert.equal(1, 0, 'missing functionality');
});
`;
    const result = acceptThen(redTest, skipped);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/skip option/);
  });

  it('r2: runIf false is red', () => {
    const skipped = `import { test } from 'node:test';
import assert from 'node:assert/strict';

test.runIf(false)('fails because the implementation is missing', () => {
  assert.equal(1, 0, 'missing functionality');
});
`;
    const result = acceptThen(redTest, skipped);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/runIf\(false\)/);
  });

  it('r2: it.fails is red', () => {
    const skipped = `import { test } from 'node:test';
import assert from 'node:assert/strict';

test.fails('fails because the implementation is missing', () => {
  assert.equal(1, 0, 'missing functionality');
});
`;
    const result = acceptThen(redTest, skipped);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/\.fails/);
  });

  it('r2: xit is red', () => {
    const skipped = `import { test } from 'node:test';
import assert from 'node:assert/strict';

test('fails because the implementation is missing', () => {
  assert.equal(1, 0, 'missing functionality');
});
xit('hidden', () => {});
`;
    const result = acceptThen(redTest, skipped);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/xit/);
  });

  it('r2: a later test file that skips is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.write('tests/later.test.mjs', `import { test } from 'node:test';

test.skip('added later', () => {});
`);
    fixture.commit('add a skipped test');
    const result = runTestsFirst(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/skip/);
  });

  it('r2: a diff attribute does not hide an unlisted binary', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    fixture.write('allowed.js', lines(80, 'a'));
    fixture.write('.gitattributes', 'payload.bin diff\n');
    fixture.write('payload.bin', `\0${'x'.repeat(5 * 1024 * 1024)}`);
    fixture.commit('add a binary as text');
    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/payload\.bin/);
  });

  function optionCase(option: string): string {
    return `import { test } from 'node:test';
import assert from 'node:assert/strict';

test('fails because the implementation is missing', ${option} () => {
  assert.equal(1, 0, 'missing functionality');
});
`;
  }

  function expectSkip(option: string, pattern: RegExp) {
    const result = acceptThen(redTest, optionCase(option));
    expect(result.json, `${option}\n${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(pattern);
  }

  it('r3: skipIf true is red', () => {
    const skipped = `import { test } from 'node:test';
import assert from 'node:assert/strict';

test.skipIf(true)('fails because the implementation is missing', () => {
  assert.equal(1, 0, 'missing functionality');
});
`;
    const result = acceptThen(redTest, skipped);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/skipIf\(true\)/);
  });

  it('r3: xdescribe is red', () => {
    const skipped = `${redTest}\nxdescribe('hidden', () => {});\n`;
    const result = acceptThen(redTest, skipped);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/xdescribe/);
  });

  it('r3: xtest is red', () => {
    const skipped = `${redTest}\nxtest('hidden', () => {});\n`;
    const result = acceptThen(redTest, skipped);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/xtest/);
  });

  it('r3: a skip value other than literal false is red', () => {
    expectSkip('{ skip: !0 },', /skip option/);
  });

  it('r3: a numeric skip option is red', () => {
    expectSkip('{ skip: 1 },', /skip option/);
  });

  it('r3: a string skip option is red', () => {
    expectSkip("{ skip: 'later' },", /skip option/);
  });

  it('r3: a quoted skip key is red', () => {
    expectSkip("{ 'skip': true },", /skip option/);
  });

  it('r3: a shorthand skip option is red', () => {
    expectSkip('{ skip },', /skip option/);
  });

  it('r3: a skip option beside other fields is red', () => {
    expectSkip('{ timeout: 5, meta: {}, skip: true },', /skip option/);
  });

  it('r3: a todo option is red', () => {
    expectSkip('{ todo: true },', /todo option/);
  });

  it('r3: literal skip false is not a skip mark', () => {
    const result = acceptThen(redTest, optionCase('{ skip: false },'));
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'pass' });
  });

  it('r3: a later file with a skip option is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.write('tests/later.test.mjs', `import { test } from 'node:test';

test('added later', { skip: true }, () => {});
`);
    fixture.commit('add a skipped test');
    const result = runTestsFirst(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/skip option/);
  });

  it('r3: dropping a test in a spec file is red', () => {
    const fixture = repo();
    fixture.branch();
    const two = `${redTest}\ntest('second check', () => { assert.equal(1, 0, 'missing functionality'); });\n`;
    fixture.write('tests/accept.spec.mjs', two);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.write('tests/accept.spec.mjs', redTest);
    fixture.commit('drop one check');
    const result = runTestsFirst(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/it\/test count decreased/);
  });

  it('r3: renaming a test file to a spec file is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.git(['mv', 'tests/accept.test.mjs', 'tests/accept.spec.mjs']);
    fixture.commit('rename the test');
    const result = runTestsFirst(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/deleted test file/);
  });

  it('r3: moving a test file is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');
    mkdirSync(path.join(fixture.dir, 'attic'), { recursive: true });
    fixture.git(['mv', 'tests/accept.test.mjs', 'attic/accept.test.mjs']);
    fixture.commit('move the test');
    const result = runTestsFirst(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/tests\/accept\.test\.mjs: deleted test file/);
  });

  it('r3: renaming a test file to cjs is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.git(['mv', 'tests/accept.test.mjs', 'tests/accept.test.cjs']);
    fixture.commit('rename the test');
    const result = runTestsFirst(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/deleted test file/);
  });

  it('r3: a weakened test renamed to another test name is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('tests/accept.test.mjs', failingAssert);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.git(['mv', 'tests/accept.test.mjs', 'tests/moved.test.mjs']);
    fixture.write('tests/moved.test.mjs', failingAssert.replace('toBe(0)', 'toBe(1)'));
    fixture.commit('rename and weaken');
    const result = runTestsFirst(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/changed expected value/);
  });

  const runnerStub = `import { spawnSync } from 'node:child_process';
const file = process.argv[process.argv.length - 1];
const run = spawnSync(process.execPath, ['--experimental-strip-types', '--test', file], { stdio: 'inherit' });
process.exit(run.status == null ? 1 : run.status);
`;

  function failingTs(count: number): string {
    const blocks = Array.from({ length: count }, (_, index) => `test('check ${index}', () => {
  assert.equal(1, 0, 'missing functionality');
});`).join('\n');
    return `import { test } from 'node:test';
import assert from 'node:assert/strict';

${blocks}
`;
  }

  function dropNamedTest(briefText: string) {
    const fixture = repo();
    fixture.write('docs/loop/tickets/P0.8.md', briefText);
    fixture.write('tests/vitest.config.ts', 'export default {};\n');
    fixture.write('node_modules/vitest/vitest.mjs', runnerStub);
    fixture.commit('base package');
    fixture.branch();
    fixture.write('tests/loop/ci.test.ts', failingTs(2));
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.write('tests/loop/ci.test.ts', failingTs(1));
    fixture.commit('drop one check');
    return runTestsFirst(fixture);
  }

  it('r3: a real brief does not allow a dropped test unless that file is named', () => {
    const briefText = readFileSync(path.join(repoRoot(), 'docs/loop/tickets/P0.8.md'), 'utf8');
    const result = dropNamedTest(briefText);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/it\/test count decreased/);
  });

  it('r3: a brief line that deletes the named test file allows the drop', () => {
    const fixture = repo();
    fixture.write('docs/loop/tickets/P0.8.md', `---
id: P0.8
scope:
  - "tests/accept.test.mjs"
protectedPathExceptions: []
---

## Files

- \`tests/accept.test.mjs\`

delete tests/accept.test.mjs
`);
    fixture.commit('add brief');
    fixture.branch();
    const two = `${redTest}\ntest('second check', () => { assert.equal(1, 0, 'missing functionality'); });\n`;
    fixture.write('tests/accept.test.mjs', two);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('drop one check');
    const result = runTestsFirst(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'pass' });
  });

  it('r3: a resolved array is red', () => {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-array': {
        version: '1.0.0',
        license: 'MIT',
        resolved: ['https://registry.example/zz-array/-/zz-array-1.0.0.tgz'],
        integrity: integrity('a'.repeat(44)),
      },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/resolved value is not a string/);
    expect(evidenceText(result.json)).not.toMatch(/registry\.example/);
  });

  it('r3: an added tracked npmrc is red', () => {
    const fixture = start();
    fixture.write('.npmrc', 'registry=https://registry.example/\n');
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/tracked \.npmrc was added or changed/);
    expect(evidenceText(result.json)).not.toMatch(/registry\.example/);
  });

  it('r3: a changed npmrc replace-registry-host setting is red', () => {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({ name: 'root', private: true, license: 'Apache-2.0' })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: { '': { name: 'root', license: 'Apache-2.0' } },
    })}\n`);
    fixture.write('.npmrc', 'fund=false\n');
    fixture.write('docs/loop/tickets/P0.8.md', brief());
    fixture.commit('base package');
    fixture.branch();
    fixture.write('.npmrc', 'replace-registry-host=always\n');
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/tracked \.npmrc was added or changed/);
  });

  it('r3: a scoped registry in npmrc is red', () => {
    const fixture = start();
    fixture.write('.npmrc', '@example:registry=https://registry.example/\n');
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/tracked \.npmrc was added or changed/);
    expect(evidenceText(result.json)).not.toMatch(/registry\.example/);
  });

  it('r3: a dependencies array without a packages map is red', () => {
    const fixture = start();
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      dependencies: [{ version: '1.0.0', resolved: 'https://registry.example/zz.tgz' }],
    })}\n`);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/dependencies field is not an object/);
  });

  it('r3: a string lockfileVersion with a packages array is red', () => {
    const fixture = start();
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: '3',
      packages: [{ license: 'GPL-3.0-only' }],
    })}\n`);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/no packages map/);
  });

  it('r3: a null lock document is red', () => {
    const fixture = start();
    fixture.write('package-lock.json', 'null\n');
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/not valid JSON/);
  });

  function installFlag(flag: unknown) {
    const fixture = start();
    writeLock(fixture, {
      'node_modules/zz-script': {
        version: '1.0.0',
        license: 'MIT',
        resolved: 'https://registry.npmjs.org/zz-script/-/zz-script-1.0.0.tgz',
        integrity: integrity('a'.repeat(44)),
        hasInstallScript: flag,
      },
    });
    return check(fixture);
  }

  it('r3: hasInstallScript 1 is red', () => {
    const result = installFlag(1);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/adds an install script/);
  });

  it('r3: hasInstallScript string true is red', () => {
    const result = installFlag('true');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/adds an install script/);
  });

  function hiddenWorkspace(key: string) {
    const fixture = start();
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: '@fx/core',
      version: '1.0.0',
      license: 'GPL-3.0-only',
    })}\n`);
    writeLock(fixture, {
      [key]: { name: '@fx/core', version: '1.0.0', license: 'MIT' },
    });
    return check(fixture);
  }

  it('r3: a doubled workspace key does not hide the manifest license', () => {
    const result = hiddenWorkspace('packages//core');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3\.0/);
  });

  it('r3: a dot segment in a workspace key does not hide the manifest license', () => {
    const result = hiddenWorkspace('packages/./core');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3\.0/);
  });

  it('r3: a backslash in a workspace key does not hide the manifest license', () => {
    const result = hiddenWorkspace('packages\\core');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3\.0/);
  });

  it('r3: a link entry license does not hide the target manifest', () => {
    const fixture = start();
    fixture.write('vendor/zz-link/package.json', `${JSON.stringify({
      name: 'zz-link',
      version: '1.0.0',
      license: 'GPL-3.0-only',
    })}\n`);
    writeLock(fixture, {
      'node_modules/zz-link': { link: true, resolved: 'vendor/zz-link', license: 'MIT' },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3\.0/);
  });

  it('r3: a GPL license on a link entry stays red when the target is MIT', () => {
    const fixture = start();
    fixture.write('vendor/zz-link/package.json', `${JSON.stringify({
      name: 'zz-link',
      version: '1.0.0',
      license: 'MIT',
    })}\n`);
    writeLock(fixture, {
      'node_modules/zz-link': { link: true, resolved: 'vendor/zz-link', license: 'GPL-3.0-only' },
    });
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/GPL-3\.0/);
  });

  function retargetPin(entry: Record<string, unknown>) {
    const fixture = repo();
    const pin = {
      version: '1.0.0',
      license: 'MIT',
      resolved: 'https://registry.npmjs.org/zz-pin/-/zz-pin-1.0.0.tgz',
      integrity: integrity('a'.repeat(44)),
    };
    fixture.write('package.json', `${JSON.stringify({ name: 'root', private: true, license: 'Apache-2.0' })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'node_modules/zz-pin': pin,
      },
    })}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', brief());
    fixture.commit('base package');
    fixture.branch();
    writeLock(fixture, { 'node_modules/zz-pin': entry });
    return check(fixture);
  }

  it('r3: a v-prefixed version does not excuse an integrity change', () => {
    const result = retargetPin({
      version: 'v1.0.0',
      license: 'MIT',
      resolved: 'https://registry.npmjs.org/zz-pin/-/zz-pin-1.0.0.tgz',
      integrity: integrity('b'.repeat(44)),
    });
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/integrity changed/);
  });

  it('r3: dropping the version does not excuse an integrity change', () => {
    const result = retargetPin({
      license: 'MIT',
      resolved: 'https://registry.npmjs.org/zz-pin/-/zz-pin-1.0.0.tgz',
      integrity: integrity('b'.repeat(44)),
    });
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/integrity changed/);
  });

  it('r3: removing integrity and the resolved URL is red', () => {
    const result = retargetPin({ version: '1.0.0', license: 'MIT' });
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/integrity is missing/);
  });

  function scopeChange(files: Array<[string, string]>, allowedLines = 80) {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    fixture.write('allowed.js', lines(allowedLines, 'a'));
    for (const [rel, content] of files) fixture.write(rel, content);
    fixture.commit('change files');
    return runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
  }

  it('r3: a small file with a NUL byte is red', () => {
    const result = scopeChange([['tiny.bin', '\0x']]);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/tiny\.bin/);
  });

  it('r3: an ASCII file over 1 MiB without a NUL byte is red', () => {
    const result = scopeChange([['big.bin', 'x'.repeat(1_048_577)]]);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/big\.bin/);
  });

  it('r3: a multibyte file over 1 MiB is red', () => {
    const result = scopeChange([['wide.txt', '\u00ff'.repeat(600_000)]]);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/wide\.txt/);
  });

  it('r3: odd file names do not hide an unlisted binary', () => {
    const result = scopeChange([
      ['odd"quote.bin', '\0'],
      ['odd\ttab.bin', '\0'],
      ['odd\\slash.bin', '\0'],
      ['odd\nname.bin', '\0'],
    ]);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'scope', status: 'fail' });
    const evidence = evidenceText(result.json);
    expect(evidence).toMatch(/odd"quote\.bin/);
    expect(evidence).toMatch(/odd\ttab\.bin/);
    expect(evidence).toMatch(/odd\\slash\.bin/);
    expect(evidence).toMatch(/odd\nname\.bin/);
  });

  it('r3: an odd text file name is not treated as binary', () => {
    const result = scopeChange([['ok"note.js', 'export const n = 1;\n']], 40);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'scope', status: 'pass' });
  });

  function runTicket(fixture: GitRepo, ticket: string) {
    return runScript('scripts/loop/check-tests-first.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', ticket,
    ]);
  }

  function dropOnBrief(ticket: string, testFile: string) {
    const fixture = repo();
    const briefText = readFileSync(path.join(repoRoot(), 'docs', 'loop', 'tickets', `${ticket}.md`), 'utf8');
    fixture.write(`docs/loop/tickets/${ticket}.md`, briefText);
    fixture.write('tests/vitest.config.ts', 'export default {};\n');
    fixture.write('node_modules/vitest/vitest.mjs', runnerStub);
    fixture.commit('base package');
    fixture.branch();
    fixture.write(testFile, failingTs(2));
    fixture.commit(`test(${ticket}): add failing acceptance tests`);
    fixture.write(testFile, failingTs(1));
    fixture.commit('drop one check');
    return runTicket(fixture, ticket);
  }

  function dropWithBriefLine(line: string) {
    const fixture = repo();
    fixture.write('docs/loop/tickets/P0.8.md', `---
id: P0.8
scope:
  - "tests/accept.test.mjs"
protectedPathExceptions: []
---

## Files

- \`tests/accept.test.mjs\`

${line}
`);
    fixture.commit('add brief');
    fixture.branch();
    const two = `${redTest}\ntest('second check', () => { assert.equal(1, 0, 'missing functionality'); });\n`;
    fixture.write('tests/accept.test.mjs', two);
    fixture.commit('test(P0.8): add failing acceptance tests');
    fixture.write('tests/accept.test.mjs', redTest);
    fixture.commit('drop one check');
    return runTestsFirst(fixture);
  }

  it('r4: the K.2 brief does not excuse a dropped acceptance test', () => {
    const result = dropOnBrief('K.2', 'tests/port/guard.test.ts');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/it\/test count decreased/);
  });

  it('r4: the K.3 brief does not excuse a dropped acceptance test', () => {
    const result = dropOnBrief('K.3', 'tests/core/vector-store.contract.test.ts');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/it\/test count decreased/);
  });

  it('r4: the K.15 brief does not excuse a dropped acceptance test', () => {
    const result = dropOnBrief('K.15', 'tests/repo/cleanup.test.ts');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/it\/test count decreased/);
  });

  it('r4: the P0.5 brief does not excuse a dropped acceptance test', () => {
    const result = dropOnBrief('P0.5', 'tests/api/documents.test.ts');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/it\/test count decreased/);
  });

  it('r4: a path beside cannot be deleted does not allow the drop', () => {
    const result = dropWithBriefLine('tests/accept.test.mjs cannot be deleted');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/it\/test count decreased/);
  });

  it('r4: a path beside nothing is removed does not allow the drop', () => {
    const result = dropWithBriefLine('tests/accept.test.mjs must stay; nothing is removed without approval');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/it\/test count decreased/);
  });

  it('r4: a longer path does not allow a drop of the shorter name', () => {
    const result = dropWithBriefLine('remove old/tests/accept.test.mjs.bak');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/it\/test count decreased/);
  });

  it('r4: a skip value that continues after false is red', () => {
    expectSkip('{ skip: false\n || true },', /skip option/);
  });

  it('r4: a skip value that continues as a ternary is red', () => {
    expectSkip('{ skip: false\n ? 0 : 1 },', /skip option/);
  });

  it('r4: a skip value split by a comment is red', () => {
    expectSkip('{ skip: false // c\n || true },', /skip option/);
  });

  it('r4: a skip getter is red', () => {
    expectSkip('{ get skip() { return true; } },', /skip getter/);
  });

  it('r4: a fails option is red', () => {
    expectSkip('{ fails: true },', /fails option/);
  });

  const passingSpec = `import { test } from 'node:test';
import assert from 'node:assert/strict';

test('passes', () => {
  assert.equal(1, 1);
});
`;

  const collectStub = `import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const file = process.argv[process.argv.length - 1];
const config = readFileSync('tests/vitest.config.ts', 'utf8');
const include = (config.match(/include:\\s*\\[\\s*'([^']+)'/) || [])[1] || '';
const collected = include === 'tests/**/*.test.ts' && /^tests\\/(?:.*\\/)?[^/]+\\.test\\.ts$/.test(file);
if (!collected) {
  process.stderr.write('No test files found, exiting with code 1\\n');
  process.exit(1);
}
const run = spawnSync(process.execPath, ['--experimental-strip-types', '--test', file], { stdio: 'inherit' });
process.exit(run.status == null ? 1 : run.status);
`;

  function uncollected(rel: string) {
    const fixture = repo();
    fixture.write('tests/vitest.config.ts', "export default { test: { include: ['tests/**/*.test.ts'] } };\n");
    fixture.write('node_modules/vitest/vitest.mjs', collectStub);
    fixture.commit('add the test runner');
    fixture.branch();
    fixture.write(rel, passingSpec);
    fixture.commit('test(P0.8): add failing acceptance tests');
    return runTestsFirst(fixture);
  }

  it('r4: a spec.ts file the runner does not collect is red', () => {
    const result = uncollected('tests/accept.spec.ts');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/collected no test/);
  });

  it('r4: a spec.tsx file the runner does not collect is red', () => {
    const result = uncollected('tests/accept.spec.tsx');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/collected no test/);
  });

  it('r4: a test file outside the include pattern is red', () => {
    const result = uncollected('fixtures/accept.test.ts');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'tests-first', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/collected no test/);
  });

  function changeInstallFlag(baseFlag: unknown) {
    const fixture = repo();
    fixture.write('package.json', `${JSON.stringify({
      name: 'root',
      private: true,
      license: 'Apache-2.0',
      version: '1.0.0',
    })}\n`);
    fixture.write('package-lock.json', `${JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', license: 'Apache-2.0' },
        'node_modules/zz-script': {
          version: '1.0.0',
          license: 'MIT',
          resolved: 'https://registry.npmjs.org/zz-script/-/zz-script-1.0.0.tgz',
          integrity: integrity('a'.repeat(44)),
          hasInstallScript: baseFlag,
        },
      },
    })}\n`);
    fixture.write('docs/loop/tickets/P0.8.md', brief());
    fixture.commit('base package');
    fixture.branch();
    writeLock(fixture, {
      'node_modules/zz-script': {
        version: '1.0.1',
        license: 'MIT',
        resolved: 'https://registry.npmjs.org/zz-script/-/zz-script-1.0.1.tgz',
        integrity: integrity('b'.repeat(44)),
        hasInstallScript: true,
      },
    });
    return check(fixture);
  }

  it('r4: hasInstallScript 0 on the base does not hide a later true', () => {
    const result = changeInstallFlag(0);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/adds an install script/);
  });

  it('r4: hasInstallScript null on the base does not hide a later true', () => {
    const result = changeInstallFlag(null);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/adds an install script/);
  });

  it('r4: hasInstallScript empty string on the base does not hide a later true', () => {
    const result = changeInstallFlag('');
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/adds an install script/);
  });

  it('r4: a binary with a non-utf8 name is red', () => {
    const fixture = repo();
    commitBrief(fixture);
    fixture.branch();
    fixture.write('allowed.js', lines(80, 'a'));
    const name = Buffer.concat([Buffer.from('caf'), Buffer.from([0xe9]), Buffer.from('.bin')]);
    writeFileSync(Buffer.concat([Buffer.from(`${fixture.dir}/`), name]), Buffer.from([0, 0x78]));
    fixture.commit('add a binary');
    const result = runScript('scripts/loop/check-scope.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ]);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'scope', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/binary file outside/);
    expect(evidenceText(result.json)).toMatch(/\\351/);
  });
});

/** An npm that answers `ci` itself, from the lockfile of the directory, and hands every other call to the real npm. */
const FAKE_NPM_CI = `#!/usr/bin/env node
const fs = require('fs');
const { spawnSync } = require('child_process');
const args = process.argv.slice(2);
if (args[0] !== 'ci') {
  const real = spawnSync(process.env.REAL_NPM, args, { stdio: 'inherit' });
  process.exit(real.status === null ? 1 : real.status);
}
fs.appendFileSync(process.env.NPM_CI_LOG, process.cwd() + '\\n');
if (process.env.NPM_CI_EXIT) {
  process.stderr.write('npm error network request failed\\n');
  process.exit(Number(process.env.NPM_CI_EXIT));
}
const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
fs.rmSync('node_modules', { recursive: true, force: true });
for (const key of Object.keys(lock.packages || {})) {
  if (!key.startsWith('node_modules/')) continue;
  fs.mkdirSync(key, { recursive: true });
  fs.writeFileSync(key + '/index.js', 'module.exports = true;\\n');
}
`;

const BUILT_SHIM = `const fs = require('fs');
const path = require('path');
const out = (process.argv.find((arg) => arg.startsWith('--outputFile=')) || '').slice('--outputFile='.length);
const passed = fs.existsSync(path.join(process.cwd(), 'packages/core/dist/ok.txt'));
fs.writeFileSync(out, JSON.stringify({
  testResults: [{
    name: path.join(process.cwd(), 'tests/built.test.ts'),
    assertionResults: [{ fullName: 'core is built', status: passed ? 'passed' : 'failed', failureMessages: passed ? [] : ['no build'] }],
  }],
}));
`;

const BUILD_WITH_DEP = `require('removed-dep');
const fs = require('fs');
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/ok.txt', 'ok\\n');
`;

/** Builds only when the dependency is a directory of this tree, as a bundler that does not follow links out of its root. */
const BUILD_IN_TREE = `const fs = require('fs');
const path = require('path');
const root = fs.realpathSync(path.resolve('..', '..'));
const dep = fs.realpathSync(path.join(root, 'node_modules', 'kept-dep'));
if (!dep.startsWith(root + path.sep)) {
  process.stderr.write('kept-dep is a link out of the tree\\n');
  process.exit(1);
}
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/ok.txt', 'ok\\n');
`;

const BUILD_PLAIN = `const fs = require('fs');
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/ok.txt', 'ok\\n');
`;

function lockWith(packages: Record<string, unknown>): string {
  return `${JSON.stringify({ name: 'fixture', lockfileVersion: 3, packages: { '': { name: 'fixture' }, ...packages } }, null, 2)}\n`;
}

describe('unit base dependencies', () => {
  type Case = 'removed' | 'same' | 'no-lock';

  /**
   * removed: the base builds only with a dependency that the head has removed from the lockfile.
   * same: base and head have the same lockfile, and the base builds only with a dependency inside its own tree.
   * no-lock: the base has no lockfile.
   */
  function baseFixture(kind: Case): { fixture: GitRepo; env: NodeJS.ProcessEnv; log: string } {
    const fixture = repo();
    const bin = path.join(fixture.dir, 'bin');
    fixture.write('bin/npm', FAKE_NPM_CI);
    chmodSync(path.join(bin, 'npm'), 0o755);
    fixture.write('package.json', `${JSON.stringify({ name: 'fixture', private: true, scripts: { test: 'node ./vitest-shim.cjs' } })}\n`);
    fixture.write('.gitignore', 'node_modules/\ndist/\n');
    if (kind === 'removed') fixture.write('package-lock.json', lockWith({ 'node_modules/removed-dep': { version: '1.0.0' } }));
    if (kind === 'same') fixture.write('package-lock.json', lockWith({ 'node_modules/kept-dep': { version: '1.0.0' } }));
    fixture.write('packages/core/package.json', `${JSON.stringify({ name: 'core-fixture', scripts: { build: 'node build.cjs' } })}\n`);
    const build = { removed: BUILD_WITH_DEP, same: BUILD_IN_TREE, 'no-lock': BUILD_PLAIN }[kind];
    fixture.write('packages/core/build.cjs', build);
    fixture.write('vitest-shim.cjs', BUILT_SHIM);
    fixture.commit('base');
    fixture.branch();
    if (kind === 'removed') fixture.write('package-lock.json', lockWith({}));
    fixture.write('packages/core/build.cjs', `${BUILD_PLAIN}// head\n`);
    fixture.commit('head');
    fixture.write('packages/core/dist/ok.txt', 'ok\n');
    if (kind === 'same') fixture.write('node_modules/kept-dep/index.js', 'module.exports = true;\n');
    const realNpm = spawnSync('which', ['npm'], { encoding: 'utf8' }).stdout.trim();
    expect(realNpm).not.toBe('');
    const log = path.join(tempDir(), 'npm-ci.log');
    const env = { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`, REAL_NPM: realNpm, NPM_CI_LOG: log };
    return { fixture, env, log };
  }

  function runUnitCheck(fixture: GitRepo, env: NodeJS.ProcessEnv) {
    const out = path.join(tempDir(), 'report.json');
    const result = runScript('scripts/loop/ci.mjs', [
      '--ticket', 'P0.8',
      '--repo', fixture.dir,
      '--base', 'main',
      '--checks', 'unit',
      '--out', out,
    ], fixture.dir, env);
    const unit = existsSync(out) ? readReport(out).checks.find((check) => check.name === 'unit') : undefined;
    return { result, unit };
  }

  /** One install, in a tree that is not the head and is gone after the check. */
  function expectOneInstallInTheBaseTree(fixture: GitRepo, log: string): void {
    const installs = readFileSync(log, 'utf8').trim().split('\n');
    expect(installs).toHaveLength(1);
    expect(installs[0]).not.toBe(fixture.dir);
    expect(existsSync(installs[0])).toBe(false);
  }

  it('installs the dependencies of the base when the head has removed one of them', () => {
    const { fixture, env, log } = baseFixture('removed');
    const { result, unit } = runUnitCheck(fixture, env);

    expect(result.code, result.stderr).not.toBe(20);
    expect(unit?.status, evidenceText(unit)).toBe('pass');
    expectOneInstallInTheBaseTree(fixture, log);
    expect(existsSync(path.join(fixture.dir, 'node_modules'))).toBe(false);
  }, 60_000);

  it('gives the base its own dependencies, not links into the head, also when the lockfile is the same', () => {
    const { fixture, env, log } = baseFixture('same');
    const { result, unit } = runUnitCheck(fixture, env);

    expect(result.code, result.stderr).not.toBe(20);
    expect(unit?.status, evidenceText(unit)).toBe('pass');
    expectOneInstallInTheBaseTree(fixture, log);
    expect(lstatSync(path.join(fixture.dir, 'node_modules', 'kept-dep')).isDirectory()).toBe(true);
  }, 60_000);

  it('does not install for a base without a lockfile', () => {
    const { fixture, env, log } = baseFixture('no-lock');
    const { result, unit } = runUnitCheck(fixture, env);

    expect(result.code, result.stderr).not.toBe(20);
    expect(unit?.status, evidenceText(unit)).toBe('pass');
    expect(existsSync(log)).toBe(false);
  }, 60_000);

  it('is a tool error, not a pass, when the dependencies of the base cannot be installed', () => {
    const { fixture, env } = baseFixture('removed');
    const { result, unit } = runUnitCheck(fixture, { ...env, NPM_CI_EXIT: '1' });

    expect(result.code, result.stderr).toBe(20);
    expect(result.stderr).toMatch(/dependencies of the base could not be installed/);
    expect(unit).toBeUndefined();
  }, 60_000);
});

describe('deps carried license', () => {
  const LGPL = 'LGPL-3.0-or-later';

  function lockEntry(version: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      version,
      resolved: `https://registry.npmjs.org/native-lib/-/native-lib-${version}.tgz`,
      integrity: `sha512-fixture-${version}`,
      license: LGPL,
      optional: true,
      ...extra,
    };
  }

  function depsWithLocks(
    base: Record<string, unknown>,
    head: Record<string, unknown>,
    prepare: (fixture: GitRepo) => void = () => {},
  ) {
    const fixture = repo();
    const bin = path.join(fixture.dir, 'bin');
    fixture.write('bin/npm', `#!/usr/bin/env node
if (process.argv.includes('audit')) {
  process.stdout.write(JSON.stringify({ vulnerabilities: {} }));
  process.exit(0);
}
process.exit(1);
`);
    chmodSync(path.join(bin, 'npm'), 0o755);
    fixture.write('package.json', `${JSON.stringify({ name: 'fixture', private: true, version: '1.0.0' })}\n`);
    fixture.write('package-lock.json', lockWith(base));
    fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
    fixture.commit('base lock');
    fixture.branch();
    fixture.write('package-lock.json', lockWith(head));
    prepare(fixture);
    fixture.commit('head lock');
    return runScript('scripts/loop/check-deps.mjs', [
      '--repo', fixture.dir,
      '--base', 'main',
      '--ticket', 'P0.8',
    ], fixture.dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
  }

  it('accepts a new version of a package that keeps the license it has on the base, and names it', () => {
    const result = depsWithLocks(
      { 'node_modules/native-lib': lockEntry('1.0.0') },
      { 'node_modules/native-lib': lockEntry('1.1.0') },
    );
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
    expect(evidenceText(result.json)).toMatch(/license carried from the base: native-lib \(LGPL-3\.0-or-later\)/);
  });

  it('stays red for a package the base does not have', () => {
    const result = depsWithLocks(
      { 'node_modules/native-lib': lockEntry('1.0.0') },
      { 'node_modules/native-lib': lockEntry('1.0.0'), 'node_modules/other-lib': lockEntry('1.0.0') },
    );
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/other-lib license LGPL-3\.0-or-later is not compatible/);
  });

  it('stays red for the same package at another place in the tree', () => {
    const result = depsWithLocks(
      { 'node_modules/native-lib': lockEntry('1.0.0') },
      { 'node_modules/native-lib': lockEntry('1.0.0'), 'node_modules/host/node_modules/native-lib': lockEntry('1.1.0') },
    );
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/native-lib license LGPL-3\.0-or-later is not compatible/);
  });

  it('stays red when the license of the package changes', () => {
    for (const before of ['MIT', 'LGPL-2.1-or-later', '']) {
      const result = depsWithLocks(
        { 'node_modules/native-lib': lockEntry('1.0.0', before ? { license: before } : { license: undefined }) },
        { 'node_modules/native-lib': lockEntry('1.1.0') },
      );
      expect(result.json, `${before}\n${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
      expect(evidenceText(result.json), before).toMatch(/native-lib license LGPL-3\.0-or-later is not compatible/);
    }
  });

  it('stays red when the key is kept and the package behind it changes', () => {
    const result = depsWithLocks(
      { 'node_modules/native-lib': lockEntry('1.0.0') },
      { 'node_modules/native-lib': lockEntry('1.1.0', { name: 'another-package' }) },
    );
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/license LGPL-3\.0-or-later is not compatible/);
  });

  it('stays red when the installed package declares another license than the base lockfile', () => {
    const result = depsWithLocks(
      { 'node_modules/native-lib': lockEntry('1.0.0') },
      { 'node_modules/native-lib': lockEntry('1.1.0') },
      (fixture) => fixture.write('node_modules/native-lib/package.json', `${JSON.stringify({ name: 'native-lib', version: '1.1.0', license: 'GPL-3.0-only' })}\n`),
    );
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/native-lib license GPL-3\.0-only is not compatible/);
  });

  it('stays red for a link entry and for an entry that was a link on the base', () => {
    const asLink = depsWithLocks(
      { 'node_modules/native-lib': lockEntry('1.0.0') },
      { 'node_modules/native-lib': { resolved: 'packages/native-lib', link: true, license: LGPL } },
    );
    expect(asLink.json, `${asLink.stderr}\n${asLink.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    const fromLink = depsWithLocks(
      { 'node_modules/native-lib': { resolved: 'packages/native-lib', link: true, license: LGPL } },
      { 'node_modules/native-lib': lockEntry('1.1.0') },
    );
    expect(fromLink.json, `${fromLink.stderr}\n${fromLink.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(fromLink.json)).toMatch(/native-lib license LGPL-3\.0-or-later is not compatible/);
  });

  it('keeps every other rule for a package with a carried license', () => {
    const script = depsWithLocks(
      { 'node_modules/native-lib': lockEntry('1.0.0') },
      { 'node_modules/native-lib': lockEntry('1.1.0', { hasInstallScript: true }) },
    );
    expect(script.json, `${script.stderr}\n${script.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(script.json)).toMatch(/native-lib adds an install script/);
    expect(evidenceText(script.json)).not.toMatch(/is not compatible/);

    const host = depsWithLocks(
      { 'node_modules/native-lib': lockEntry('1.0.0') },
      { 'node_modules/native-lib': lockEntry('1.1.0', { resolved: 'https://example.org/native-lib-1.1.0.tgz' }) },
    );
    expect(host.json, `${host.stderr}\n${host.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(host.json)).toMatch(/native-lib resolved host is not the npm registry/);

    const file = depsWithLocks(
      { 'node_modules/native-lib': lockEntry('1.0.0') },
      { 'node_modules/native-lib': lockEntry('1.1.0') },
      (fixture) => fixture.write('node_modules/native-lib/LICENSE', 'GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3\n'),
    );
    expect(file.json, `${file.stderr}\n${file.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(file.json)).toMatch(/native-lib license file AGPL-3\.0-only is not compatible/);
  });

  it('stays red for a dependency a manifest adds, even when the lockfile carries its license', () => {
    const result = depsWithLocks(
      { 'node_modules/native-lib': lockEntry('1.0.0') },
      { 'node_modules/native-lib': lockEntry('1.1.0') },
      (fixture) => fixture.write('package.json', `${JSON.stringify({ name: 'fixture', private: true, version: '1.0.0', dependencies: { 'native-lib': '1.1.0' } })}\n`),
    );
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/native-lib license LGPL-3\.0-or-later is not compatible/);
  });
});
