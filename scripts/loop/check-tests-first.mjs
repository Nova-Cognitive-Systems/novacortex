import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  git,
  loadTicket,
  makeResult,
  matchPath,
  repoFrom,
  resolveBase,
  runCli,
  spawnCapture,
  withTree,
} from './lib.mjs';

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isTestOrFixture(file, ticket) {
  if (file.startsWith('tests/')) return true;
  if (file.startsWith('fixtures/') || file.startsWith('__fixtures__/')) return true;
  if (!ticket) return false;
  return ticket.scope.some((pattern) => matchPath(file, pattern))
    || ticket.files.some((pattern) => matchPath(file, pattern));
}

function classify(run) {
  if (run.code == null) return { ok: false, reason: 'test run did not finish' };
  if (run.code === 0) return { ok: false, reason: 'acceptance tests already green' };
  const out = `${run.stdout}\n${run.stderr}`;
  if (/Cannot find package/.test(out) && !/AssertionError|ERR_ASSERTION/.test(out)) {
    return { ok: false, reason: 'wrong reason: import error' };
  }
  if (/SyntaxError/.test(out) && !/AssertionError|ERR_ASSERTION|missing functionality/.test(out)) {
    return { ok: false, reason: 'wrong reason: syntax error' };
  }
  return { ok: true, reason: 'acceptance tests failed for missing functionality' };
}

function runOne(tree, file) {
  const typescript = file.endsWith('.ts') || file.endsWith('.tsx');
  const vitestConfig = path.join(tree, 'tests', 'vitest.config.ts');
  const vitestBin = path.join(tree, 'node_modules', 'vitest', 'vitest.mjs');
  if (typescript && existsSync(vitestConfig) && existsSync(vitestBin)) {
    return spawnCapture(process.execPath, [
      '--experimental-vm-modules',
      vitestBin,
      'run',
      '--config', 'tests/vitest.config.ts',
      '--fileParallelism=false',
      file,
    ], { cwd: tree, timeout: 300_000 });
  }
  if (/\.(mjs|cjs|js)$/.test(file)) {
    return spawnCapture(process.execPath, ['--test', file], { cwd: tree, timeout: 120_000 });
  }
  return { code: 1, stdout: '', stderr: 'no runner for the acceptance tests' };
}

function runTests(tree, files) {
  const testFiles = files.filter((file) => /\.test\.(mjs|cjs|js|ts|tsx|jsx)$/.test(file));
  if (testFiles.length === 0) {
    return { code: 0, stdout: '', stderr: 'no test files' };
  }
  const green = [];
  let stdout = '';
  let stderr = '';
  for (const file of testFiles) {
    const run = runOne(tree, file);
    stdout += run.stdout || '';
    stderr += run.stderr || '';
    if (run.code == null) return { code: null, stdout, stderr: `${stderr}\ntest run did not finish` };
    if (run.code === 0) green.push(file);
  }
  if (green.length) {
    return { code: 0, stdout, stderr: `${stderr}\nacceptance tests already green: ${green.join(', ')}` };
  }
  return { code: 1, stdout, stderr };
}

export function runTestsFirst(args) {
  const started = Date.now();
  const repo = repoFrom(args);
  const base = resolveBase(repo, args.base);
  const ticket = args.ticket;
  if (!ticket) throw new Error('--ticket is required');
  let brief = null;
  try {
    brief = loadTicket(repo, ticket, args.brief, base);
  } catch {
    brief = null;
  }
  const list = git(repo, ['rev-list', '--reverse', `${base}..HEAD`]);
  const commits = list.split('\n').filter(Boolean);
  if (commits.length === 0) {
    return makeResult('tests-first', 'fail', 'test commit missing', started);
  }
  const sha = commits[0];
  const subject = git(repo, ['log', '-1', '--format=%s', sha]);
  const expected = new RegExp(`^test\\(${escapeRegExp(ticket)}\\):\\s+\\S`);
  if (!expected.test(subject)) {
    return makeResult('tests-first', 'fail', `first commit subject is not test(${ticket}): (got: ${subject})`, started);
  }
  const files = git(repo, ['diff-tree', '--no-commit-id', '--name-only', '-r', sha]).split('\n').filter(Boolean);
  const codeFiles = files.filter((file) => !isTestOrFixture(file, brief));
  if (codeFiles.length) {
    return makeResult('tests-first', 'fail', `first commit changes code: ${codeFiles.join(', ')}`, started);
  }
  const outcome = withTree(repo, sha, (tree) => runTests(tree, files));
  const classified = classify(outcome);
  return makeResult('tests-first', classified.ok ? 'pass' : 'fail', classified.reason, started);
}

runCli(import.meta.url, runTestsFirst);
