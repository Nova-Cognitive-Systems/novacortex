import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
    fixture.write('scripts/benchmark/compare.mjs', 'import { exit } from "node:process";\nexit(9);\n');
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
    for (const name of ['port-gate', 'regression', 'bench-t1']) {
      const check = report.checks.find((item) => item.name === name);
      expect(check?.status, `${name} ${evidenceText(check)}`).toBe('fail');
    }
    expect(evidenceText(report.checks.find((item) => item.name === 'bench-t1'))).toMatch(/9/);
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
