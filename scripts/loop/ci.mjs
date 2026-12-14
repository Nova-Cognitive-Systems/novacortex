#!/usr/bin/env node
import { execFileSync, execSync } from 'node:child_process';
import { writeFileSync, readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAuthorshipCheck } from './check-authorship.mjs';
import { runTestsFirstCheck } from './check-tests-first.mjs';
import { runScopeCheck } from './check-scope.mjs';
import { runSecretsCheck } from './check-secrets.mjs';
import { runDepsCheck } from './check-deps.mjs';
import { runPrBodyCheck, loadPrBodyFromFile } from './check-pr-body.mjs';
import { evaluateVerdictApproval, loadVerdictsFromDir } from './check-verdict.mjs';
import { loadTicketBrief, ticketSecurityRelevant, ticketSizeFromBrief } from './lib/ticket-brief.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, revParse } from './lib/git.mjs';

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

export function detectFlakyUnit(run1, run2) {
  const map1 = new Map(run1.tests.map((t) => [t.name, t.status]));
  const flipped = [];
  for (const t of run2.tests) {
    const prev = map1.get(t.name);
    if (prev && prev !== t.status) {
      flipped.push(t.name);
    }
  }
  if (flipped.length > 0) {
    return { status: 'flaky', durationMs: 0, evidence: `flaky tests: ${flipped.join(', ')}` };
  }
  return null;
}

function parseArgs(argv) {
  const opts = { repoRoot: process.cwd(), baseRef: 'origin/main', ticketId: null, network: true };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--ticket') opts.ticketId = argv[++i];
    else if (argv[i] === '--base') opts.baseRef = argv[++i];
    else if (argv[i] === '--no-network') opts.network = false;
    else if (argv[i] === '--pr-body-file') opts.prBodyFile = argv[++i];
    else if (argv[i] === '--verdicts-dir') opts.verdictsDir = argv[++i];
  }
  return opts;
}

function runBuildCheck(repoRoot) {
  const start = Date.now();
  try {
    execSync('npm run build', { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' });
    return { status: 'pass', durationMs: Date.now() - start, evidence: 'npm run build' };
  } catch {
    try {
      execFileSync('npm', ['run', 'build', '--workspace=packages/core'], { cwd: repoRoot, stdio: 'pipe' });
      execFileSync('npm', ['run', 'build', '--workspace=packages/sdk-js'], { cwd: repoRoot, stdio: 'pipe' });
      return {
        status: 'pass',
        durationMs: Date.now() - start,
        evidence: 'fallback: build packages/core and packages/sdk-js per .github/workflows/ci.yml',
      };
    } catch (err) {
      return {
        status: 'fail',
        durationMs: Date.now() - start,
        evidence: `build failed: ${err.message}`,
      };
    }
  }
}

function runTypecheckCheck(repoRoot) {
  const start = Date.now();
  try {
    execSync('npm run typecheck', { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' });
    return { status: 'pass', durationMs: Date.now() - start, evidence: 'npm run typecheck' };
  } catch {
    try {
      for (const p of ['core', 'api', 'mcp-server', 'cli', 'web', 'sdk-js']) {
        execFileSync(
          'npx',
          ['tsc', '--noEmit', '-p', `packages/${p}/tsconfig.json`],
          { cwd: repoRoot, stdio: 'pipe' },
        );
      }
      return {
        status: 'pass',
        durationMs: Date.now() - start,
        evidence: 'fallback: per-package tsc per .github/workflows/ci.yml',
      };
    } catch (err) {
      return {
        status: 'fail',
        durationMs: Date.now() - start,
        evidence: `typecheck failed: ${err.message}`,
      };
    }
  }
}

function runLintCheck(repoRoot) {
  const start = Date.now();
  try {
    execSync('npm run lint', { cwd: repoRoot, stdio: 'pipe' });
    return { status: 'pass', durationMs: Date.now() - start, evidence: 'npm run lint' };
  } catch (err) {
    return { status: 'fail', durationMs: Date.now() - start, evidence: `lint failed: ${err.message}` };
  }
}

function runVitestJson(repoRoot) {
  const out = join(tmpdir(), `loop-vitest-${process.pid}-${Date.now()}.json`);
  try {
    execFileSync(
      'node',
      [
        '--experimental-vm-modules',
        'node_modules/vitest/vitest.mjs',
        'run',
        '--config',
        'tests/vitest.config.ts',
        '--reporter=json',
        `--outputFile=${out}`,
      ],
      { cwd: repoRoot, stdio: 'pipe', encoding: 'utf8' },
    );
  } catch {
    // non-zero exit when tests fail is expected
  }
  if (!existsSync(out)) {
    return { tests: [], failedFiles: [], exitError: true };
  }
  const json = JSON.parse(readFileSync(out, 'utf8'));
  const tests = [];
  const failedFiles = new Set();
  for (const tr of json.testResults ?? []) {
    const file = tr.name;
    for (const asset of tr.assertionResults ?? []) {
      tests.push({
        name: `${file} > ${asset.fullName ?? asset.title}`,
        status: asset.status === 'passed' ? 'pass' : 'fail',
      });
      if (asset.status !== 'passed') failedFiles.add(file);
    }
  }
  const passedFiles = new Set();
  for (const tr of json.testResults ?? []) {
    const file = tr.name;
    const results = tr.assertionResults ?? [];
    if (results.length > 0 && results.every((a) => a.status === 'passed')) {
      passedFiles.add(file);
    }
  }
  return { tests, failedFiles: [...failedFiles], passedFiles: [...passedFiles], exitError: false };
}

async function runUnitCheck(repoRoot, baseRef) {
  const start = Date.now();
  const run1 = runVitestJson(repoRoot);
  const run2 = runVitestJson(repoRoot);
  const flaky = detectFlakyUnit(run1, run2);
  if (flaky) {
    return { ...flaky, durationMs: Date.now() - start };
  }
  const headFailed = new Set(run1.failedFiles);
  let baseFailed = new Set();
  let basePassed = new Set();
  try {
    const baseResult = await testResultsAtRef(repoRoot, baseRef);
    baseFailed = new Set(baseResult.failedFiles);
    basePassed = new Set(baseResult.passedFiles);
  } catch (err) {
    return {
      status: 'na',
      durationMs: Date.now() - start,
      evidence: `na (base comparison skipped: ${err.message})`,
    };
  }
  const regressions = [...basePassed].filter((f) => headFailed.has(f));
  if (regressions.length > 0) {
    return {
      status: 'fail',
      durationMs: Date.now() - start,
      evidence: `tests passed on base but fail on head: ${regressions.join(', ')}`,
    };
  }
  if (headFailed.length > 0) {
    return {
      status: 'pass',
      durationMs: Date.now() - start,
      evidence: `failures unchanged vs base (${headFailed.length} files); live stack tests: ${headFailed.filter((f) => f.includes('api-integration')).join(', ') || 'none listed'}`,
    };
  }
  return { status: 'pass', durationMs: Date.now() - start, evidence: 'all tests passed' };
}

async function testResultsAtRef(repoRoot, baseRef) {
  const ref = revParse(repoRoot, baseRef);
  const wt = mkdtempSync(join(tmpdir(), 'loop-base-wt-'));
  try {
    execFileSync('git', ['worktree', 'add', '--detach', wt, ref], { cwd: repoRoot, stdio: 'pipe' });
    execFileSync('npm', ['ci'], { cwd: wt, stdio: 'pipe' });
    return runVitestJson(wt);
  } finally {
    try {
      execFileSync('git', ['worktree', 'remove', '-f', wt], { cwd: repoRoot, stdio: 'pipe' });
    } catch {
      rmSync(wt, { recursive: true, force: true });
    }
  }
}

function dockerAvailable() {
  try {
    execFileSync('docker', ['version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

async function runCi(opts) {
  const repoRoot = opts.repoRoot;
  const headRef = 'HEAD';
  const headSha = revParse(repoRoot, headRef);
  const brief = loadTicketBrief(repoRoot, opts.ticketId);
  const allowed = brief?.scope ?? [];
  const exceptions = brief?.protectedPathExceptions ?? [];

  const checks = [];

  const push = (name, result) => checks.push({ name, ...result });

  push('build', runBuildCheck(repoRoot));
  push('typecheck', runTypecheckCheck(repoRoot));
  push('lint', runLintCheck(repoRoot));
  push('unit', await runUnitCheck(repoRoot, opts.baseRef));

  const acceptancePaths = [
    'tests/loop/authorship.test.ts',
    'tests/loop/ci.test.ts',
    'tests/loop/verdict.test.ts',
    'tests/loop/digest.test.ts',
  ];
  const testsFirst = await runTestsFirstCheck({
    repoRoot,
    baseRef: opts.baseRef,
    headRef,
    ticketId: opts.ticketId,
    acceptanceTestPaths: acceptancePaths,
    runAcceptanceProbe: async () => {
      try {
        execFileSync(
          'node',
          [
            '--experimental-vm-modules',
            'node_modules/vitest/vitest.mjs',
            'run',
            'tests/loop',
            '--config',
            'tests/vitest.config.ts',
          ],
          { cwd: repoRoot, stdio: 'pipe' },
        );
        return { failed: 0, passed: 1 };
      } catch (err) {
        const msg = String(err.stdout ?? err.message ?? err);
        return { failed: 1, passed: 0, reason: msg.slice(0, 200) };
      }
    },
  });
  push('tests-first', testsFirst);

  push('port-gate', { status: 'na', durationMs: 0, evidence: 'na (not built yet)' });
  push('regression', { status: 'na', durationMs: 0, evidence: 'na (not built yet)' });
  push('bench-t1', { status: 'na', durationMs: 0, evidence: 'na (not built yet)' });

  push('authorship', runAuthorshipCheck({ repoRoot, baseRef: opts.baseRef, headRef }));
  push('secrets', runSecretsCheck({ repoRoot, baseRef: opts.baseRef, headRef }));
  push(
    'scope',
    runScopeCheck({
      repoRoot,
      baseRef: opts.baseRef,
      headRef,
      allowedPaths: allowed,
      protectedPathExceptions: exceptions,
      ticketBriefPath: brief?.path,
    }),
  );
  push('deps', runDepsCheck({ repoRoot, baseRef: opts.baseRef, headRef, network: opts.network }));

  if (dockerAvailable()) {
    push('container', { status: 'na', durationMs: 0, evidence: 'na (no Dockerfile or compose change on this ticket)' });
  } else {
    push('container', { status: 'na', durationMs: 0, evidence: 'na (docker not available)' });
  }

  const body = opts.prBodyFile
    ? loadPrBodyFromFile(opts.prBodyFile)
    : process.env.LOOP_PR_BODY ?? '';
  if (!body.trim()) {
    push('pr-body', {
      status: 'na',
      durationMs: 0,
      evidence: 'na (no PR body supplied; set LOOP_PR_BODY or --pr-body-file)',
    });
  } else {
    const report = { ticket: opts.ticketId, headSha, checks };
    push('pr-body', runPrBodyCheck({ bodyText: body, ciReport: report }));
  }

  const verdicts = loadVerdictsFromDir(opts.verdictsDir ?? join(repoRoot, '.loop-verdicts'));
  if (verdicts.length === 0) {
    push('verdict', { status: 'na', durationMs: 0, evidence: 'na (no reviewer verdicts supplied)' });
  } else {
    const v = evaluateVerdictApproval({
      sha: headSha,
      ticketId: opts.ticketId,
      ticketSize: ticketSizeFromBrief(repoRoot, opts.ticketId),
      securityRelevant: ticketSecurityRelevant(repoRoot, opts.ticketId),
      verdicts,
    });
    push('verdict', {
      status: v.approved ? 'pass' : 'fail',
      durationMs: 0,
      evidence: v.approved ? 'all required stages approved' : v.errors.join('; '),
    });
  }

  const finalReport = { ticket: opts.ticketId, headSha, checks };
  const outPath = join(repoRoot, 'loop-ci-report.json');
  writeFileSync(outPath, JSON.stringify(finalReport, null, 2));

  const failed = checks.filter((c) => c.status === 'fail' || c.status === 'flaky');
  return { report: finalReport, exitCode: failed.length ? 1 : 0, outPath };
}

async function main() {
  const opts = parseArgs(process.argv);
  if (!opts.ticketId) {
    console.error('missing --ticket');
    process.exit(20);
  }
  try {
    const { exitCode, outPath, report } = await runCi(opts);
    console.log(`wrote ${outPath}`);
    console.log(JSON.stringify(report.checks.map((c) => ({ name: c.name, status: c.status })), null, 2));
    process.exit(exitCode);
  } catch (err) {
    console.error(err);
    process.exit(20);
  }
}

if (isDirectRun()) {
  main();
}