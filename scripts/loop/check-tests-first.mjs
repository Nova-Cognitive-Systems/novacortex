#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
  if (acceptanceTestPaths.length === 0) {
    return {
      status: 'fail',
      durationMs: Date.now() - start,
      evidence: 'no acceptance test paths configured for this ticket',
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
    if (result.failed === 0 && result.passed === 0) {
      return {
        status: 'fail',
        durationMs: Date.now() - start,
        evidence: 'acceptance probe ran zero tests on the first commit (not a valid red run)',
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
    const outFile = join(tmpdir(), `loop-tests-first-${process.pid}.json`);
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
          '--reporter=json',
          `--outputFile=${outFile}`,
        ],
        { cwd: repoRoot, stdio: 'pipe', encoding: 'utf8' },
      );
    } catch {
      // non-zero exit when tests fail is expected
    }
    if (existsSync(outFile)) {
      const summary = JSON.parse(readFileSync(outFile, 'utf8'));
      const failedSuites = summary.numFailedTestSuites ?? 0;
      const failedTests = summary.numFailedTests ?? 0;
      const passed = summary.numPassedTests ?? 0;
      const totalTests = summary.numTotalTests ?? 0;
      const loadFailure = summary.testResults?.find((tr) => tr.status === 'failed' && tr.message);
      const failed = Math.max(failedTests, failedSuites, summary.success === false ? 1 : 0);
      if (totalTests === 0 && passed === 0 && failedTests === 0 && !loadFailure) {
        return { failed: 0, passed: 0, reason: 'vitest ran zero tests' };
      }
      if (failed > 0 || loadFailure) {
        const reason = loadFailure?.message?.slice(0, 240) ?? 'acceptance tests failed at first commit';
        return { failed: failed || 1, passed, reason };
      }
      return { failed: 0, passed };
    }
    return { failed: 1, passed: 0, reason: 'vitest produced no json output' };
  } finally {
    execFileSync('git', ['checkout', '--force', '--quiet', head], { cwd: repoRoot });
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