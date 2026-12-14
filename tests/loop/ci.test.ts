import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  type GitRepo,
  evidenceText,
  lines,
  makeRepo,
  readReport,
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
});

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
