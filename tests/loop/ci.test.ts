import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { createTempRepo, writeAndCommit, execGit } from './helpers/git-fixture.js';
import { runTestsFirstCheck } from '../../scripts/loop/check-tests-first.mjs';
import { runScopeCheck } from '../../scripts/loop/check-scope.mjs';
import { runSecretsCheck } from '../../scripts/loop/check-secrets.mjs';
import { detectFlakyUnit } from '../../scripts/loop/ci.mjs';
import { acceptanceTestPathsFromBrief } from '../../scripts/loop/lib/acceptance-tests.mjs';

const P08_SCOPE = [
  'package.json',
  'scripts/loop/ci.mjs',
  'tests/loop/ci.test.ts',
];

describe('tests-first check', () => {
  it('fails when the first commit on the branch changes non-test production code', async () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    writeAndCommit(repo, 'src/app.mjs', 'export const x = 1;\n', 'feat: code first');
    const result = await runTestsFirstCheck({
      repoRoot: repo,
      baseRef: 'main',
      headRef: 'ticket',
      ticketId: 'P0.8',
      acceptanceTestPaths: ['tests/loop/ci.test.ts'],
    });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/first commit|test\(P0\.8\)/i);
  });

  it('fails when acceptance tests would already pass on the first commit', async () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    mkdirSync(join(repo, 'tests/loop'), { recursive: true });
    writeFileSync(
      join(repo, 'tests/loop/ci.test.ts'),
      'import { describe,it,expect } from "vitest"; describe("x",()=>{it("y",()=>{expect(1).toBe(1)})})\n',
    );
    execGit(repo, ['add', 'tests/loop/ci.test.ts']);
    execGit(repo, ['commit', '-m', 'test(P0.8): stub']);
    const result = await runTestsFirstCheck({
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

  it('fails when the probe runs zero tests (already green / missing paths)', async () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    execGit(repo, ['commit', '--allow-empty', '-m', 'test(P0.8): empty test commit']);
    const result = await runTestsFirstCheck({
      repoRoot: repo,
      baseRef: 'main',
      headRef: 'ticket',
      ticketId: 'P0.8',
      acceptanceTestPaths: ['tests/loop/missing.test.ts'],
      runAcceptanceProbe: async () => ({ failed: 0, passed: 0 }),
    });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/zero tests|no tests|probe/i);
  });

  it('fails when the default probe gets no vitest json report', async () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    mkdirSync(join(repo, 'tests/loop'), { recursive: true });
    writeFileSync(join(repo, 'tests/loop/ci.test.ts'), 'export const x = 1;\n');
    execGit(repo, ['add', 'tests/loop/ci.test.ts']);
    execGit(repo, ['commit', '-m', 'test(P0.8): stub without vitest']);
    const probe = await import('../../scripts/loop/check-tests-first.mjs').then((m) =>
      m.runVitestProbeInRoot(repo, ['tests/loop/missing.test.ts']),
    );
    expect(probe.failed).toBe(0);
    expect(probe.passed).toBe(0);
    const result = await runTestsFirstCheck({
      repoRoot: repo,
      baseRef: 'main',
      headRef: 'ticket',
      ticketId: 'P0.8',
      acceptanceTestPaths: ['tests/loop/missing.test.ts'],
      runAcceptanceProbe: async () => probe,
    });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/zero tests|json|probe/i);
  });

  it('does not mutate the caller repo when using the default probe', async () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    const branchBefore = execGit(repo, ['branch', '--show-current']);
    writeFileSync(join(repo, 'untracked-marker.txt'), 'keep\n');
    execGit(repo, ['checkout', '-b', 'ticket']);
    execGit(repo, ['commit', '--allow-empty', '-m', 'test(P0.8): empty']);
    const headBefore = execGit(repo, ['rev-parse', 'HEAD']);
    await runTestsFirstCheck({
      repoRoot: repo,
      baseRef: 'main',
      headRef: 'ticket',
      ticketId: 'P0.8',
      acceptanceTestPaths: ['tests/loop/ci.test.ts'],
      runAcceptanceProbe: async () => ({ failed: 2, passed: 0, reason: 'stub red' }),
    });
    expect(execGit(repo, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(execGit(repo, ['branch', '--show-current'])).toBe('ticket');
    expect(existsSync(join(repo, 'untracked-marker.txt'))).toBe(true);
    execGit(repo, ['checkout', branchBefore || 'main']);
  });

  it('passes when the first commit is test-only and tests are red', async () => {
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
    const result = await runTestsFirstCheck({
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

describe('acceptance paths from brief', () => {
  it('lists P0.8 acceptance tests from the ticket brief', () => {
    const paths = acceptanceTestPathsFromBrief(process.cwd(), 'P0.8');
    expect(paths).toContain('tests/loop/ci.test.ts');
    expect(paths.length).toBeGreaterThanOrEqual(4);
  });
});

describe('secrets check', () => {
  it('records line numbers in evidence for added secret lines', () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'src/a.txt', 'line1\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    const pat = ['gh', 'p_'].join('');
    writeAndCommit(repo, 'src/a.txt', `line1\ntoken=${pat}${'A'.repeat(36)}\n`, 'leak');
    const result = runSecretsCheck({ repoRoot: repo, baseRef: 'main', headRef: 'ticket' });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/src\/a\.txt:2/);
  });

  it('fails when the diff contains a sample token pattern', () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'clean.txt', 'ok\n', 'init');
    execGit(repo, ['checkout', '-b', 'ticket']);
    const tok = `token=${'gh' + 'p_'}${'A'.repeat(36)}\n`;
    writeAndCommit(repo, 'fixtures/leak.txt', tok, 'add fixture');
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