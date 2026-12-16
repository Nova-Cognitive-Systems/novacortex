import { existsSync } from 'node:fs';
import path from 'node:path';
import { analyze } from '../port/test-diff-guard.mjs';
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

function listedTestPath(file) {
  return file.includes('/tests/')
    || file.includes('/fixtures/')
    || file.includes('/__fixtures__/')
    || /\.test\.[A-Za-z0-9]+$/.test(file);
}

function isTestOrFixture(file, ticket) {
  if (file.startsWith('tests/') || file.startsWith('fixtures/') || file.startsWith('__fixtures__/')) return true;
  if (!ticket) return false;
  const listed = ticket.scope.some((pattern) => matchPath(file, pattern))
    || ticket.files.some((pattern) => matchPath(file, pattern));
  return listed && listedTestPath(file);
}

function limitMs(fallback) {
  const raw = Number(process.env.LOOP_TEST_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function classify(run) {
  if (run.missingRunner) return { ok: false, reason: 'no runner for the acceptance tests' };
  if (run.code == null || run.error || run.signal) return { ok: false, reason: 'test run did not finish' };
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
    ], { cwd: tree, timeout: limitMs(300_000) });
  }
  if (typescript) {
    return { code: 1, stdout: '', stderr: 'no runner for the acceptance tests', missingRunner: true };
  }
  if (/\.(mjs|cjs|js)$/.test(file)) {
    return spawnCapture(process.execPath, ['--test', file], { cwd: tree, timeout: limitMs(120_000) });
  }
  return { code: 1, stdout: '', stderr: 'no runner for the acceptance tests', missingRunner: true };
}

function showFile(repo, ref, file) {
  try {
    return git(repo, ['show', `${ref}:${file}`]);
  } catch {
    return null;
  }
}

function loosened(before, after) {
  if (before == null && after == null) return [];
  if (before != null && after == null) return ['deleted test file'];
  const left = analyze(before ?? '');
  const right = analyze(after ?? '');
  if (before == null) {
    const added = [];
    for (const key of ['skip', 'skipIf', 'todo', 'only']) {
      if (right.counts[key] > 0) added.push(`new .${key}`);
    }
    return added;
  }
  const violations = [];
  if (right.counts.expect < left.counts.expect) violations.push('expect( count decreased');
  for (const key of ['skip', 'skipIf', 'todo', 'only']) {
    if (right.counts[key] > left.counts[key]) violations.push(`new .${key}`);
  }
  for (let index = 0; index < right.timeouts.length; index += 1) {
    const previous = left.timeouts[index] ?? 30_000;
    if (right.timeouts[index] > previous) {
      violations.push(`timeout raised from ${previous} to ${right.timeouts[index]}`);
    }
  }
  const rest = [...right.literals];
  for (const literal of left.literals) {
    const at = rest.indexOf(literal);
    if (at < 0) {
      violations.push('changed expected value');
      break;
    }
    rest.splice(at, 1);
  }
  return violations;
}

function isTestFile(file) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file);
}

// Heuristic over the diff after the first commit. It flags a deleted test
// file, a rename of a test file to a non-test name, a drop in it/test calls,
// a higher timeout, a removed or rewritten expect literal, and new skip
// forms: .skip, .skipIf, .todo, .only, `{ skip: true }`, runIf(false),
// skipIf(true), .fails, xit, xdescribe, and xtest.
// It does not catch a skip built by concatenation, a marker that appears
// only inside a string or a comment, a test moved into a helper, an
// assertion weakened without a literal change, or a drop the brief names
// by file path together with "delete" or "remove".
const SKIP_MARKS = [
  ['skip option', /\{[^{}]*\bskip\s*:\s*true\b/g],
  ['runIf(false)', /\brunIf\s*\(\s*false\s*\)/g],
  ['skipIf(true)', /\bskipIf\s*\(\s*true\s*\)/g],
  ['.fails', /\b(?:it|test|describe)\s*\.\s*fails\b/g],
  ['xit', /\bxit\s*\(/g],
  ['xdescribe', /\bxdescribe\s*\(/g],
  ['xtest', /\bxtest\s*\(/g],
];

function codeText(source) {
  const text = source || '';
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i = Math.min(text.length, i + 2);
      out += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (quote === '`' && text[i] === '$' && text[i + 1] === '{') {
          i += 2;
          let depth = 1;
          while (i < text.length && depth > 0) {
            if (text[i] === '{') depth += 1;
            else if (text[i] === '}') depth -= 1;
            if (depth > 0) out += text[i];
            i += 1;
          }
          continue;
        }
        if (text[i] === quote) {
          i += 1;
          break;
        }
        if (text[i] === '\n') out += '\n';
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function markCounts(source) {
  const counts = new Map();
  const text = codeText(source);
  for (const [label, re] of SKIP_MARKS) {
    counts.set(label, [...text.matchAll(new RegExp(re.source, 'g'))].length);
  }
  return counts;
}

function briefAllowsDrop(ticket, file) {
  const text = ticket?.text || '';
  if (!file || !text.includes(file)) return false;
  return /\b(?:delete|remove)\b/i.test(text);
}

function compareTexts(before, after, file, ticket) {
  const violations = loosened(before, after);
  if (before == null && after != null) {
    for (const [label, count] of markCounts(after)) {
      if (count > 0) violations.push(label);
    }
    return violations;
  }
  if (before == null || after == null) return violations;
  const left = analyze(before);
  const right = analyze(after);
  if ((right.counts.it + right.counts.test) < (left.counts.it + left.counts.test) && !briefAllowsDrop(ticket, file)) {
    violations.push('it/test count decreased');
  }
  const leftMarks = markCounts(before);
  for (const [label, count] of markCounts(after)) {
    if (count > (leftMarks.get(label) || 0)) violations.push(label);
  }
  return violations;
}

function laterWeakening(repo, firstSha, ticket) {
  const raw = git(repo, [
    '-c', 'core.quotePath=false',
    'diff', '--name-status', '-M', firstSha, 'HEAD',
  ]);
  const problems = [];
  for (const line of raw.split('\n').filter(Boolean)) {
    const parts = line.split('\t');
    const status = parts[0] || '';
    if (status.startsWith('R') || status.startsWith('C')) {
      const from = parts[1];
      const to = parts[2];
      if (!from || !to) continue;
      if (isTestFile(from) && !isTestFile(to)) {
        problems.push(`${from}: deleted test file`);
        continue;
      }
      if (isTestFile(from) && isTestFile(to)) {
        const before = showFile(repo, firstSha, from);
        const after = showFile(repo, 'HEAD', to);
        for (const item of compareTexts(before, after, to, ticket)) problems.push(`${to}: ${item}`);
      }
      continue;
    }
    const file = parts[1];
    if (!file || !isTestFile(file)) continue;
    if (status === 'D') {
      problems.push(`${file}: deleted test file`);
      continue;
    }
    const before = status === 'A' ? null : showFile(repo, firstSha, file);
    const after = showFile(repo, 'HEAD', file);
    for (const item of compareTexts(before, after, file, ticket)) problems.push(`${file}: ${item}`);
  }
  return problems;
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
    if (run.missingRunner || run.error || run.signal || run.code == null) {
      return {
        code: run.code,
        error: run.error,
        signal: run.signal,
        missingRunner: run.missingRunner,
        stdout,
        stderr,
      };
    }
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
  if (!classified.ok) return makeResult('tests-first', 'fail', classified.reason, started);
  const weakened = laterWeakening(repo, sha, brief);
  if (weakened.length) return makeResult('tests-first', 'fail', weakened.join('; '), started);
  return makeResult('tests-first', 'pass', classified.reason, started);
}

runCli(import.meta.url, runTestsFirst);
