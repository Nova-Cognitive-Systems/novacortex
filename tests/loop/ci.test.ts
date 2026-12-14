import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { createTempRepo, writeAndCommit, execGit } from './helpers/git-fixture.js';
import { runTestsFirstCheck } from '../../scripts/loop/check-tests-first.mjs';
import { runScopeCheck } from '../../scripts/loop/check-scope.mjs';
import { runSecretsCheck } from '../../scripts/loop/check-secrets.mjs';
import { detectFlakyUnit } from '../../scripts/loop/ci.mjs';

const P08_SCOPE = [
  'package.json',
  'scripts/loop/ci.mjs',
  'tests/loop/ci.test.ts',
];

describe('tests-first check', () => {
  it('fails when the first commit on the branch changes non-test production code', () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    writeAndCommit(repo, 'src/app.mjs', 'export const x = 1;\n', 'feat: code first');
    const result = runTestsFirstCheck({
      repoRoot: repo,
      baseRef: 'main',
      headRef: 'ticket',
      ticketId: 'P0.8',
      acceptanceTestPaths: ['tests/loop/ci.test.ts'],
    });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/first commit|test\(P0\.8\)/i);
  });

  it('fails when acceptance tests would already pass on the first commit', () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    mkdirSync(join(repo, 'scripts/loop'), { recursive: true });
    writeFileSync(
      join(repo, 'scripts/loop/check-tests-first.mjs'),
      `export function runTestsFirstCheck() { return { status: 'pass', durationMs: 0, evidence: 'stub' }; }\n`,
    );
    writeAndCommit(repo, 'tests/loop/ci.test.ts', 'import { describe,it,expect } from "vitest"; describe("x",()=>{it("y",()=>{expect(1).toBe(1)})})\n', 'test(P0.8): stub');
    const result = runTestsFirstCheck({
      repoRoot: repo,
      baseRef: 'main',
      headRef: 'ticket',
      ticketId: 'P0.8',
      acceptanceTestPaths: ['tests/loop/ci.test.ts'],
      runAcceptanceProbe: async () => ({ failed: 0, passed: 1 }),
    });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/green|already pass/i);
  });

  it('passes when the first commit is test-only and tests are red', () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    mkdirSync(join(repo, 'tests/loop'), { recursive: true });
    writeFileSync(
      join(repo, 'tests/loop/ci.test.ts'),
      `import { describe,it,expect } from "vitest"; import { missing } from "../../scripts/loop/ci.mjs"; describe("x",()=>{it("fails",()=>{expect(missing()).toBe(true)})})\n`,
    );
    execGit(repo, ['add', 'tests/loop/ci.test.ts']);
    execGit(repo, ['commit', '-m', 'test(P0.8): add failing acceptance tests']);
    const result = runTestsFirstCheck({
      repoRoot: repo,
      baseRef: 'main',
      headRef: 'ticket',
      ticketId: 'P0.8',
      acceptanceTestPaths: ['tests/loop/ci.test.ts'],
      runAcceptanceProbe: async () => ({ failed: 3, passed: 0, reason: 'Cannot find module' }),
    });
    expect(result.status).toBe('pass');
  });
});

describe('scope check', () => {
  it('fails when more than 20 percent of diff lines are outside the ticket file list', () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'allowed.txt', 'a\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    writeAndCommit(repo, 'outside/extra.mjs', 'line1\nline2\nline3\nline4\nline5\n', 'big outside change');
    writeAndCommit(repo, 'allowed.txt', 'a\nb\n', 'tiny allowed');
    const result = runScopeCheck({
      repoRoot: repo,
      baseRef: 'main',
      headRef: 'ticket',
      allowedPaths: P08_SCOPE,
      protectedPathExceptions: [],
      ticketBriefPath: null,
    });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/20|scope|outside/i);
  });
});

describe('secrets check', () => {
  it('fails when the diff contains a sample token pattern', () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'clean.txt', 'ok\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    writeAndCommit(
      repo,
      'fixtures/leak.txt',
      'token=ghp_1234567890abcdefghijklmnop1234567890AB\n',
      'add fixture',
    );
    const result = runSecretsCheck({ repoRoot: repo, baseRef: 'main', headRef: 'ticket' });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/fixtures\/leak\.txt/);
    expect(result.evidence).not.toMatch(/ghp_1234567890/);
  });
});

describe('unit flaky detection', () => {
  it('reports flaky when a test flips between two runs', () => {
    const run1 = { tests: [{ name: 'a', status: 'pass' }, { name: 'b', status: 'pass' }] };
    const run2 = { tests: [{ name: 'a', status: 'pass' }, { name: 'b', status: 'fail' }] };
    const result = detectFlakyUnit(run1, run2);
    expect(result.status).toBe('flaky');
    expect(result.evidence).toMatch(/b/);
  });
});