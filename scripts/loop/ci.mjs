import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runAuthorship } from './check-authorship.mjs';
import { runDeps } from './check-deps.mjs';
import { runPrBody } from './check-pr-body.mjs';
import { runScope } from './check-scope.mjs';
import { runSecrets } from './check-secrets.mjs';
import { runTestsFirst } from './check-tests-first.mjs';
import { runVerdict } from './check-verdict.mjs';
import {
  diffNames,
  git,
  headSha,
  loadTicket,
  makeResult,
  parseArgs,
  readPkg,
  repoFrom,
  resolveBase,
  spawnCapture,
  withTree,
} from './lib.mjs';

const CHECKS = [
  'build', 'typecheck', 'lint', 'unit', 'tests-first', 'port-gate', 'regression',
  'bench-t1', 'authorship', 'secrets', 'scope', 'deps', 'container', 'pr-body', 'verdict',
];

const TYPECHECK_PACKAGES = ['core', 'api', 'mcp-server', 'cli', 'web', 'sdk-js'];
const REGRESSION_FILES = [
  'tests/core/embedding-paths.test.ts',
  'tests/api/namespace-isolation.test.ts',
  'tests/mcp/embedding-on.test.ts',
  'tests/mcp/namespace-isolation.test.ts',
  'tests/mcp/session-context.test.ts',
];
const LIVE = /ECONNREFUSED|fetch failed|ECONNRESET|ENOTFOUND|socket hang up|connect ECONN|qdrant|surreal/i;

function tail(run) {
  return `${run.stderr || ''}\n${run.stdout || ''}`.trim().slice(-2000);
}

function runBuild(repo) {
  const started = Date.now();
  if (existsSync(path.join(repo, 'tsconfig.json'))) {
    const run = spawnCapture('npm', ['run', 'build'], { cwd: repo });
    return makeResult('build', run.code === 0 ? 'pass' : 'fail', run.code === 0 ? 'npm run build' : tail(run), started);
  }
  for (const workspace of ['packages/core', 'packages/sdk-js']) {
    const run = spawnCapture('npm', ['run', 'build', `--workspace=${workspace}`], { cwd: repo });
    if (run.code !== 0) return makeResult('build', 'fail', tail(run), started);
  }
  return makeResult(
    'build',
    'pass',
    'fallback: .github/workflows/ci.yml sequence (build packages/core and packages/sdk-js); root build stays red until K.1',
    started,
  );
}

function runTypecheck(repo) {
  const started = Date.now();
  if (existsSync(path.join(repo, 'tsconfig.json'))) {
    const run = spawnCapture('npm', ['run', 'typecheck'], { cwd: repo });
    return makeResult('typecheck', run.code === 0 ? 'pass' : 'fail', run.code === 0 ? 'npm run typecheck' : tail(run), started);
  }
  const tsc = path.join(repo, 'node_modules', '.bin', 'tsc');
  for (const name of TYPECHECK_PACKAGES) {
    const cfg = path.join(repo, 'packages', name, 'tsconfig.json');
    if (!existsSync(cfg)) continue;
    const run = spawnCapture(tsc, ['--noEmit', '-p', cfg], { cwd: repo });
    if (run.code !== 0) return makeResult('typecheck', 'fail', `${name}: ${tail(run)}`, started);
  }
  return makeResult(
    'typecheck',
    'pass',
    'fallback: .github/workflows/ci.yml sequence (typecheck per package); root typecheck stays red until K.1',
    started,
  );
}

function runLint(repo) {
  const started = Date.now();
  const run = spawnCapture('npm', ['run', 'lint'], { cwd: repo });
  return makeResult('lint', run.code === 0 ? 'pass' : 'fail', run.code === 0 ? 'npm run lint' : tail(run), started);
}

function statusOf(value) {
  if (!value) return undefined;
  return typeof value === 'string' ? value : value.status;
}

function titleOf(key, value) {
  if (value && typeof value === 'object') return value.title || key;
  return key;
}

function parseNodeTest(output) {
  const map = new Map();
  for (const line of output.split('\n')) {
    const match = line.match(/^(not ok|ok) \d+ - (.+)$/);
    if (!match) continue;
    map.set(match[2].trim(), match[1] === 'ok' ? 'passed' : 'failed');
  }
  return map;
}

function indexVitest(json, root) {
  const map = new Map();
  for (const file of json.testResults ?? []) {
    const rel = path.relative(root, file.name).split(path.sep).join('/');
    const assertions = file.assertionResults ?? [];
    const failedAssertions = assertions.filter((test) => test.status === 'failed');
    if ((file.status === 'failed' || file.message) && failedAssertions.length === 0) {
      map.set(`${rel}::(file)`, {
        status: 'failed',
        file: rel,
        failure: file.message || 'suite file failed to load',
        title: rel,
      });
    }
    for (const test of assertions) {
      map.set(`${rel}::${test.fullName}`, {
        status: test.status,
        file: rel,
        failure: (test.failureMessages ?? []).join('\n'),
        title: test.fullName,
        fileStatus: file.status,
      });
    }
  }
  return map;
}

function flipped(left, right) {
  const names = [];
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const a = statusOf(left.get(key));
    const b = statusOf(right.get(key));
    if (String(key).endsWith('::(file)')) {
      if (a !== b) names.push(titleOf(key, left.get(key) || right.get(key)));
      continue;
    }
    if (a && b && a !== b) names.push(titleOf(key, left.get(key) || right.get(key)));
  }
  return names;
}

function regressions(head, base) {
  const problems = [];
  for (const [key, headRow] of head) {
    const baseRow = base.get(key);
    const headStatus = statusOf(headRow);
    const baseStatus = statusOf(baseRow);
    if (headStatus === 'failed' && baseStatus !== 'failed') problems.push(titleOf(key, headRow));
    if ((headStatus === 'skipped' || headStatus === 'pending') && baseStatus === 'passed') {
      problems.push(`${titleOf(key, headRow)} stopped running`);
    }
    const fileFailed = headRow && typeof headRow === 'object' && headRow.fileStatus === 'failed';
    if (
      fileFailed
      && (headStatus === 'skipped' || headStatus === 'pending')
      && baseStatus !== 'passed'
      && baseStatus !== 'skipped'
      && baseStatus !== 'pending'
    ) {
      problems.push(`${titleOf(key, headRow)} did not run`);
    }
  }
  for (const [key, baseRow] of base) {
    if (statusOf(baseRow) === 'passed' && !head.has(key)) problems.push(`${titleOf(key, baseRow)} missing`);
  }
  return problems;
}

function liveStackFiles(head, base) {
  const files = new Set();
  for (const [key, headRow] of head) {
    if (!headRow || typeof headRow === 'string' || headRow.status !== 'failed') continue;
    const baseRow = base.get(key);
    if (baseRow && statusOf(baseRow) === 'failed' && LIVE.test(headRow.failure || '')) files.add(headRow.file);
  }
  return [...files];
}

// One run of `npm test` of the repository. On a GitHub runner the suite takes
// 500 to 590 seconds, so 600 seconds ended runs that were not stuck.
export const VITEST_TIMEOUT_MS = 900_000;

function vitestTimeout() {
  const raw = Number(process.env.LOOP_VITEST_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : VITEST_TIMEOUT_MS;
}

function runVitest(cwd, outFile) {
  return spawnCapture('npm', ['test', '--', '--reporter=json', '--reporter=default', `--outputFile=${outFile}`], {
    cwd,
    timeout: vitestTimeout(),
  });
}

function unhandledCount(run) {
  const text = `${run?.stdout || ''}\n${run?.stderr || ''}`;
  let count = 0;
  for (const match of text.matchAll(/Vitest caught (\d+) unhandled error/g)) count += Number(match[1]);
  return count;
}

function readVitest(file, root) {
  if (!existsSync(file)) throw new Error(`vitest report missing: ${file}`);
  return indexVitest(JSON.parse(readFileSync(file, 'utf8')), root);
}

function scriptAt(repo, ref) {
  try {
    const pkg = JSON.parse(git(repo, ['show', `${ref}:package.json`]));
    return pkg.scripts?.test ?? '';
  } catch {
    return '';
  }
}

function unitTimeout() {
  const raw = Number(process.env.LOOP_UNIT_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 180_000;
}

// The base may still import a dependency the branch removed, and its test setup
// builds the web app, which needs real packages in the tree. So the base tree
// installs its own dependencies.
const BASE_TREE = { ownDeps: true };

function died(run) {
  return !run || run.code == null;
}

function droppedVitest(args, repo, started) {
  const timeout = unitTimeout();
  const first = spawnCapture('npm', ['test'], { cwd: repo, timeout });
  const second = spawnCapture('npm', ['test'], { cwd: repo, timeout });
  if (died(first) || died(second)) return makeResult('unit', 'fail', 'test run did not finish', started);
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-unit-'));
  try {
    let baseMap = new Map();
    const base = resolveBase(repo, args.base);
    withTree(repo, base, (tree) => {
      for (const rel of ['packages/core', 'packages/sdk-js']) {
        const built = buildPackage(tree, rel);
        if (built.code !== 0) throw new Error(`base build failed for ${rel}: ${tail(built)}`);
      }
      const baseFile = path.join(dir, 'base.json');
      const baseRun = runVitest(tree, baseFile);
      if (died(baseRun)) throw new Error('base test run did not finish');
      baseMap = readVitest(baseFile, tree);
    }, BASE_TREE);
    const problems = ['head wrote no vitest report'];
    for (const [key, row] of baseMap) {
      const status = statusOf(row);
      if (status === 'passed' || status === 'failed') problems.push(`${titleOf(key, row)} missing`);
    }
    return makeResult('unit', 'fail', problems.slice(0, 40).join('; '), started);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runUnit(args) {
  const started = Date.now();
  const repo = repoFrom(args);
  const pkg = readPkg(repo);
  const script = pkg.scripts?.test ?? '';
  if (!script) return makeResult('unit', 'na', 'no test script', started);
  if (!script.includes('vitest')) {
    const baseRef = args.base ? resolveBase(repo, args.base) : '';
    if (baseRef && scriptAt(repo, baseRef).includes('vitest')) return droppedVitest(args, repo, started);
    const timeout = unitTimeout();
    const first = spawnCapture('npm', ['test'], { cwd: repo, timeout });
    const second = spawnCapture('npm', ['test'], { cwd: repo, timeout });
    if (died(first) || died(second)) return makeResult('unit', 'fail', 'test run did not finish', started);
    const left = parseNodeTest(`${first.stdout}\n${first.stderr}`);
    const right = parseNodeTest(`${second.stdout}\n${second.stderr}`);
    const flips = flipped(left, right);
    if (flips.length) return makeResult('unit', 'flaky', flips.join(', '), started);
    let baseMap = new Map();
    let baseCode = 0;
    if (args.base) {
      const base = resolveBase(repo, args.base);
      withTree(repo, base, (tree) => {
        const baseRun = spawnCapture('npm', ['test'], { cwd: tree, timeout });
        if (died(baseRun)) throw new Error('base test run did not finish');
        baseMap = parseNodeTest(`${baseRun.stdout}\n${baseRun.stderr}`);
        baseCode = baseRun.code || 0;
      }, BASE_TREE);
    }
    const problems = [];
    for (const [name, status] of right) {
      if (status === 'failed' && baseMap.get(name) !== 'failed') problems.push(name);
    }
    for (const [name, status] of baseMap) {
      if ((status === 'passed' || status === 'failed') && !right.has(name)) problems.push(`${name} missing`);
    }
    const headCode = second.code || first.code || 0;
    if (headCode && !baseCode) problems.push(`test exit ${headCode}`);
    if (problems.length) return makeResult('unit', 'fail', problems.join(', '), started);
    return makeResult('unit', 'pass', 'two runs agreed', started);
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-unit-'));
  try {
    const firstFile = path.join(dir, 'run1.json');
    const secondFile = path.join(dir, 'run2.json');
    const firstRun = runVitest(repo, firstFile);
    const secondRun = runVitest(repo, secondFile);
    if (died(firstRun) || died(secondRun)) return makeResult('unit', 'fail', 'test run did not finish', started);
    const first = readVitest(firstFile, repo);
    const second = readVitest(secondFile, repo);
    const flips = flipped(first, second);
    if (flips.length) return makeResult('unit', 'flaky', flips.join(', '), started);
    let baseMap = new Map();
    let baseRun = { code: 0, stdout: '', stderr: '' };
    if (args.base) {
      const base = resolveBase(repo, args.base);
      withTree(repo, base, (tree) => {
        for (const rel of ['packages/core', 'packages/sdk-js']) {
          const built = buildPackage(tree, rel);
          if (built.code !== 0) throw new Error(`base build failed for ${rel}: ${tail(built)}`);
        }
        const baseFile = path.join(dir, 'base.json');
        baseRun = runVitest(tree, baseFile);
        baseMap = readVitest(baseFile, tree);
      }, BASE_TREE);
    }
    const headUnhandled = Math.max(unhandledCount(firstRun), unhandledCount(secondRun));
    if (headUnhandled > unhandledCount(baseRun)) {
      return makeResult('unit', 'fail', 'unhandled error in the test run', started);
    }
    const problems = regressions(second, baseMap);
    if (problems.length) return makeResult('unit', 'fail', problems.slice(0, 40).join('; '), started);
    const indexedFailures = [...second.values()].filter((row) => row && row.status === 'failed');
    if (indexedFailures.length === 0 && (firstRun.code || secondRun.code)) {
      return makeResult('unit', 'fail', `vitest exit ${secondRun.code || firstRun.code}`, started);
    }
    const unavailable = liveStackFiles(second, baseMap);
    const evidence = unavailable.length
      ? `no regression against ${args.base}. na (live stack not available): ${unavailable.join(', ')}`
      : `no regression against ${args.base || 'the two runs'}`;
    return makeResult('unit', 'pass', evidence, started);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runPortGate(repo) {
  const started = Date.now();
  const pkg = readPkg(repo);
  if (!pkg.scripts?.['port:gate']) return makeResult('port-gate', 'na', 'not built yet', started);
  const run = spawnCapture('npm', ['run', 'port:gate'], { cwd: repo, timeout: 600_000 });
  if (run.code === 0) return makeResult('port-gate', 'pass', 'npm run port:gate', started);
  return makeResult('port-gate', 'fail', `port:gate exit ${run.code ?? 'null'}\n${tail(run)}`, started);
}

function runRegression(repo) {
  const started = Date.now();
  const present = REGRESSION_FILES.filter((file) => existsSync(path.join(repo, file)));
  if (present.length === 0) return makeResult('regression', 'na', 'not built yet', started);
  const pkg = readPkg(repo);
  const run = pkg.scripts?.test
    ? spawnCapture('npm', ['test', '--', ...present], { cwd: repo, timeout: 600_000 })
    : spawnCapture(process.execPath, ['--test', ...present], { cwd: repo, timeout: 600_000 });
  if (run.code === 0) return makeResult('regression', 'pass', present.join(', '), started);
  return makeResult('regression', 'fail', `exit ${run.code ?? 'null'}\n${tail(run)}`, started);
}

const MINI_RESULT = 'out/mini.json';
const MINI_BASELINES = [
  'scripts/benchmark/baselines/p0-mini.json',
  'scripts/benchmark/baselines/b-new-mini.json',
  'scripts/benchmark/baselines/b-old-mini.json',
];
const SUMMARY_TYPES = ['F', 'P', 'T', 'Z'];

function readReportJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function usableBenchReport(file) {
  const report = readReportJson(file);
  if (!report || report.schema !== 1) return false;
  const summary = report.summary;
  if (!summary || typeof summary !== 'object') return false;
  if (typeof summary.total !== 'number' || !Number.isFinite(summary.total)) return false;
  if (!SUMMARY_TYPES.every((type) => typeof summary[type] === 'number' && Number.isFinite(summary[type]))) {
    return false;
  }
  return Array.isArray(report.questions);
}

function benchPair(repo) {
  if (!usableBenchReport(path.join(repo, MINI_RESULT))) return null;
  const baseline = MINI_BASELINES.find((rel) => usableBenchReport(path.join(repo, rel)));
  if (!baseline) return null;
  return { result: MINI_RESULT, baseline };
}

function benchSection(text) {
  const start = text.search(/^## Benchmark threshold\s*$/m);
  if (start < 0) return '';
  const rest = text.slice(start);
  const end = rest.slice(1).search(/\n## [^#]/);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

function benchTargets(args, repo) {
  if (!args?.ticket) return {};
  let ticket;
  try {
    ticket = loadTicket(repo, args.ticket, args.brief, args.base);
  } catch {
    return {};
  }
  const section = benchSection(ticket.text || '');
  const total = section.match(/--target-total\s+(\d+)/);
  const z = section.match(/--target-z\s+(\d+)/);
  return { total: total?.[1], z: z?.[1] };
}

function runBench(args) {
  const repo = repoFrom(args);
  const started = Date.now();
  const script = path.join(repo, 'scripts', 'benchmark', 'compare.mjs');
  if (!existsSync(script)) return makeResult('bench-t1', 'na', 'not built yet', started);
  // A tier-1 pair is out/mini.json plus a schema-1 baseline. Those files exist
  // only after a run that can see the corpus. Missing or unusable files mean
  // the corpus, baseline or result is not in this environment. Do not start
  // compare.mjs without both paths, and do not start run.mjs or a vault target
  // that needs a service or an API key.
  const pair = benchPair(repo);
  if (!pair) return makeResult('bench-t1', 'na', 'corpus not available', started);
  const argv = [script, '--result', pair.result, '--baseline', pair.baseline];
  const targets = benchTargets(args, repo);
  if (targets.total != null) argv.push('--target-total', targets.total);
  if (targets.z != null) argv.push('--target-z', targets.z);
  const run = spawnCapture(process.execPath, argv, { cwd: repo, timeout: 600_000 });
  if (run.code === 0) return makeResult('bench-t1', 'pass', 'compare.mjs', started);
  return makeResult('bench-t1', 'fail', `compare.mjs exit ${run.code ?? 'null'}`, started);
}

function isContainerFile(file) {
  const base = path.basename(file);
  return base === 'Dockerfile'
    || base.startsWith('Dockerfile.')
    || base.startsWith('docker-compose')
    || base === 'compose.yml'
    || base === 'compose.yaml';
}

function runContainer(args) {
  const started = Date.now();
  const repo = repoFrom(args);
  const changed = diffNames(repo, args.base).filter(isContainerFile);
  if (changed.length === 0) return makeResult('container', 'na', 'Dockerfile and Compose unchanged', started);
  const docker = spawnCapture('docker', ['version'], { timeout: 15_000 });
  if (docker.code !== 0) return makeResult('container', 'na', 'docker not available', started);
  const build = spawnCapture('docker', ['build', '-t', 'loop-ci-check', repo], { cwd: repo, timeout: 600_000 });
  if (build.code !== 0) return makeResult('container', 'fail', `docker build failed\n${tail(build)}`, started);
  const inspected = spawnCapture('docker', ['image', 'inspect', '--format', '{{.Config.User}}', 'loop-ci-check'], { timeout: 60_000 });
  const user = (inspected.stdout || '').trim();
  const userName = user.split(':')[0];
  if (inspected.code !== 0 || userName === '' || userName === 'root' || userName === '0') {
    return makeResult('container', 'fail', `image user is ${user || 'root'}`, started);
  }
  const compose = spawnCapture('docker', ['compose', 'config', '--services'], { cwd: repo, timeout: 60_000 });
  if (compose.code !== 0) return makeResult('container', 'fail', `docker compose config failed\n${tail(compose)}`, started);
  const services = compose.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  if (services.length !== 1) {
    return makeResult('container', 'fail', `docker compose config shows ${services.length} services`, started);
  }
  return makeResult('container', 'pass', `image user ${user}; one service ${services[0]}`, started);
}

function buildPackage(repo, rel) {
  const dir = path.join(repo, rel);
  if (!existsSync(path.join(dir, 'package.json'))) return { code: 0, stdout: '', stderr: '' };
  return spawnCapture('npm', ['run', 'build'], { cwd: dir, timeout: 300_000 });
}

function runPrBodyInCi(args, checks) {
  if (!args.body) return runPrBody(args);
  const preliminary = runPrBody(args);
  if (preliminary.status !== 'pass') return preliminary;
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-pr-body-'));
  try {
    const reportPath = path.join(dir, 'report.json');
    const report = {
      ticket: args.ticket,
      headSha: headSha(repoFrom(args)),
      checks: [...checks, { name: 'pr-body', status: 'pass', durationMs: 0, evidence: 'headings present' }],
    };
    writeFileSync(reportPath, JSON.stringify(report));
    return runPrBody({ ...args, report: reportPath });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runOne(name, args, checks) {
  if (name === 'build') return runBuild(repoFrom(args));
  if (name === 'typecheck') return runTypecheck(repoFrom(args));
  if (name === 'lint') return runLint(repoFrom(args));
  if (name === 'unit') return runUnit(args);
  if (name === 'tests-first') return runTestsFirst(args);
  if (name === 'port-gate') return runPortGate(repoFrom(args));
  if (name === 'regression') return runRegression(repoFrom(args));
  if (name === 'bench-t1') return runBench(args);
  if (name === 'authorship') return runAuthorship(args);
  if (name === 'secrets') return runSecrets(args);
  if (name === 'scope') return runScope(args);
  if (name === 'deps') return runDeps(args);
  if (name === 'container') return runContainer(args);
  if (name === 'pr-body') return runPrBodyInCi(args, checks);
  if (name === 'verdict') {
    if (!args.verdicts) return { ...makeResult('verdict', 'na', 'verdicts not available', Date.now()), approved: false };
    return runVerdict(args);
  }
  throw new Error(`unknown check ${name}`);
}

function selected(args) {
  if (!args.checks || args.checks === 'true') return CHECKS;
  const names = String(args.checks).split(',').map((name) => name.trim()).filter(Boolean);
  const unknown = names.filter((name) => !CHECKS.includes(name));
  if (unknown.length) throw new Error(`unknown check: ${unknown.join(', ')}`);
  return names;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.ticket) throw new Error('--ticket is required');
  const repo = repoFrom(args);
  args.base = resolveBase(repo, args.base);
  const names = selected(args);
  const checks = [];
  for (const name of names) {
    checks.push(runOne(name, args, checks));
  }
  const report = { ticket: args.ticket, headSha: headSha(repo), checks };
  const out = args.out ? path.resolve(args.out) : path.join(repo, 'loop-ci-report.json');
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report)}\n`);
  const bad = checks.some((check) => check.status === 'fail' || check.status === 'flaky');
  process.exit(bad ? 1 : 0);
}

const isMain = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));
if (isMain) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`${err.stack || err}\n`);
    process.exit(20);
  }
}
