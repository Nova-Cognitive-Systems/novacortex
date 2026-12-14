#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitsInRange, git } from './lib/git.mjs';
import { isTestOnlyPath } from './lib/paths.mjs';

export function runTestsFirstCheck({
  repoRoot,
  baseRef,
  headRef,
  ticketId,
  acceptanceTestPaths = [],
  runAcceptanceProbe,
}) {
  const start = Date.now();
  const commits = commitsInRange(repoRoot, baseRef, headRef);
  if (commits.length === 0) {
    return { status: 'fail', durationMs: Date.now() - start, evidence: 'no commits on branch' };
  }
  const first = commits[0];
  const subject = git(repoRoot, ['log', '-1', '--format=%s', first]);
  const expectedPrefix = `test(${ticketId})`;
  if (!subject.startsWith(expectedPrefix)) {
    return {
      status: 'fail',
      durationMs: Date.now() - start,
      evidence: `first commit subject must start with "${expectedPrefix}", got "${subject}"`,
    };
  }
  const files = git(repoRoot, ['diff-tree', '--no-commit-id', '--name-only', '-r', first])
    .split('\n')
    .filter(Boolean);
  const nonTest = files.filter((f) => !isTestOnlyPath(f));
  if (nonTest.length > 0) {
    return {
      status: 'fail',
      durationMs: Date.now() - start,
      evidence: `first commit changes non-test files: ${nonTest.join(', ')}`,
    };
  }
  const probe = runAcceptanceProbe ?? defaultAcceptanceProbe;
  return Promise.resolve(probe({ repoRoot, acceptanceTestPaths, firstCommit: first })).then((result) => {
    if (result.failed === 0 && result.passed > 0) {
      return {
        status: 'fail',
        durationMs: Date.now() - start,
        evidence: 'acceptance tests already pass on the first commit (expected red)',
      };
    }
    return {
      status: 'pass',
      durationMs: Date.now() - start,
      evidence: result.reason ? `first commit red: ${result.reason}` : `first commit red: ${result.failed} failed`,
    };
  });
}

async function defaultAcceptanceProbe({ repoRoot, acceptanceTestPaths, firstCommit }) {
  const head = git(repoRoot, ['rev-parse', 'HEAD']);
  try {
    execFileSync('git', ['checkout', '--force', '--quiet', firstCommit], { cwd: repoRoot });
    execFileSync('git', ['clean', '-fd'], { cwd: repoRoot });
    try {
      execFileSync(
        'node',
        [
          '--experimental-vm-modules',
          'node_modules/vitest/vitest.mjs',
          'run',
          ...acceptanceTestPaths,
          '--config',
          'tests/vitest.config.ts',
        ],
        { cwd: repoRoot, stdio: 'pipe', encoding: 'utf8' },
      );
      return { failed: 0, passed: 1 };
    } catch (err) {
      const out = String(err.stdout ?? '') + String(err.stderr ?? '');
      return { failed: 1, passed: 0, reason: out.slice(0, 240) };
    }
  } finally {
    execFileSync('git', ['checkout', '--quiet', head], { cwd: repoRoot });
  }
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runTestsFirstCheck({
    repoRoot: process.cwd(),
    baseRef: 'main',
    headRef: 'HEAD',
    ticketId: 'P0.8',
    acceptanceTestPaths: ['tests/loop'],
  }).then((r) => console.log(JSON.stringify(r, null, 2)));
}