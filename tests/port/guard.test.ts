import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const guardScript = path.join(repoRoot, 'scripts/port/test-diff-guard.mjs');

const baseTest = `import { add } from '../packages/legacy/src/add.js';

describe('sample', () => {
  it('adds one', () => {
    expect(add(1)).toBe(2);
  });
});
`;

interface GuardRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(repo: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `git ${args.join(' ')} failed`);
  }
}

function runGuard(before: string, after: string | null): GuardRun {
  const repo = mkdtempSync(path.join(tmpdir(), 'port-guard-'));
  scratch.push(repo);
  git(repo, ['init']);
  git(repo, ['config', 'user.email', 'devbot@example.com']);
  git(repo, ['config', 'user.name', 'Nova-DevBot']);
  const file = path.join(repo, 'tests', 'sample.test.ts');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, before);
  git(repo, ['add', 'tests/sample.test.ts']);
  git(repo, ['commit', '-m', 'base']);
  if (after === null) rmSync(file);
  else writeFileSync(file, after);
  const result = spawnSync(process.execPath, [
    guardScript,
    '--repo', repo,
    '--base', 'HEAD',
    '--file', 'tests/sample.test.ts',
  ], { cwd: repo, encoding: 'utf8' });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: `${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}`,
  };
}

describe('test-diff guard', () => {
  it('exits 30 when an expect( line is removed', () => {
    const after = baseTest.replace('    expect(add(1)).toBe(2);\n', '');
    const result = runGuard(baseTest, after);
    expect(result.status, result.stderr || result.stdout).toBe(30);
  });

  it('exits 30 when a .skip is added', () => {
    const after = baseTest.replace("  it('adds one'", "  it.skip('adds one'");
    const result = runGuard(baseTest, after);
    expect(result.status, result.stderr || result.stdout).toBe(30);
  });

  it('exits 30 when a number in an assertion changes', () => {
    const after = baseTest.replace('toBe(2)', 'toBe(3)');
    const result = runGuard(baseTest, after);
    expect(result.status, result.stderr || result.stdout).toBe(30);
  });

  it('exits 0 when only an import path changes', () => {
    const after = baseTest.replace('../packages/legacy/src/add.js', '../packages/shell/src/add.js');
    const result = runGuard(baseTest, after);
    expect(result.status, result.stderr || result.stdout).toBe(0);
  });

  it('exits 0 when a skip condition is removed', () => {
    const before = baseTest.replace("  it('adds one'", "  it.skip('adds one'");
    const result = runGuard(before, baseTest);
    expect(result.status, result.stderr || result.stdout).toBe(0);
  });

  it('exits 30 when a timeout is raised', () => {
    const after = baseTest.replace('  });\n});', '  }, 60000);\n});');
    const result = runGuard(baseTest, after);
    expect(result.status, result.stderr || result.stdout).toBe(30);
  });

  it('exits 30 when the test file is deleted', () => {
    const result = runGuard(baseTest, null);
    expect(result.status, result.stderr || result.stdout).toBe(30);
  });

  it('exits 30 when an it( call is removed', () => {
    const after = `import { add } from '../packages/legacy/src/add.js';

describe('sample', () => {
});
`;
    const result = runGuard(baseTest, after);
    expect(result.status, result.stderr || result.stdout).toBe(30);
  });
});
