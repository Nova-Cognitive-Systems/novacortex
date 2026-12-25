import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyze, assertRef, checkFiles, parseArgs } from './test-diff-guard.mjs';

const BUILD_ORDER = ['packages/core', 'packages/sdk-js', 'packages/cli', 'packages/shell'];
const RUNNABLE = new Set(['ported', 'deviating']);

function manifestPath(repo, given) {
  if (given && given !== true) return path.resolve(given);
  return path.join(repo, 'tests/port/manifest.json');
}

function loadManifest(file) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`manifest unreadable: ${file}`);
  }
  if (!parsed || !Array.isArray(parsed.modules)) throw new Error('manifest has no modules');
  return parsed;
}

function gitText(repo, spec) {
  const result = spawnSync('git', ['show', spec], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) return null;
  return result.stdout ?? '';
}

function entriesOf(manifest) {
  const rows = [];
  for (const mod of manifest?.modules ?? []) {
    for (const entry of mod.files ?? []) rows.push(entry);
  }
  return rows;
}

function runnableEntries(manifest, moduleId) {
  return entriesOf(manifest).filter((entry) => {
    if (!RUNNABLE.has(entry.status)) return false;
    if (moduleId && entry.module !== moduleId) return false;
    return true;
  });
}

function deviationFiles(manifest) {
  const files = new Set();
  for (const entry of manifest.knownDeviations ?? []) {
    if (typeof entry.file === 'string') files.add(entry.file);
  }
  return files;
}

function guardTargets(repo, base, manifest) {
  const names = new Set();
  for (const entry of entriesOf(manifest)) {
    if (RUNNABLE.has(entry.status)) names.add(entry.file);
  }
  const baseText = gitText(repo, `${base}:tests/port/manifest.json`);
  if (baseText) {
    try {
      for (const entry of entriesOf(JSON.parse(baseText))) {
        if (RUNNABLE.has(entry.status)) names.add(entry.file);
      }
    } catch {
      /* a base manifest that does not parse is ignored; the head manifest still applies */
    }
  }
  return [...names];
}

function printCoverage(manifest) {
  const counts = { open: 0, ported: 0, deviating: 0 };
  let total = 0;
  for (const entry of entriesOf(manifest)) {
    total += 1;
    if (Object.prototype.hasOwnProperty.call(counts, entry.status)) counts[entry.status] += 1;
  }
  const covered = counts.ported + counts.deviating;
  process.stdout.write(`coverage ${covered}/${total}\n`);
  process.stdout.write(`open ${counts.open}\n`);
  process.stdout.write(`ported ${counts.ported}\n`);
  process.stdout.write(`deviating ${counts.deviating}\n`);
}

function latestMtime(dir) {
  if (!existsSync(dir)) return 0;
  let latest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) latest = Math.max(latest, latestMtime(abs));
    else latest = Math.max(latest, statSync(abs).mtimeMs);
  }
  return latest;
}

function ensureBuilt(repo, rel) {
  const src = path.join(repo, rel, 'src');
  const distMain = path.join(repo, rel, 'dist', 'main.js');
  const distIndex = path.join(repo, rel, 'dist', 'index.js');
  const dist = existsSync(distMain) ? distMain : distIndex;
  if (existsSync(dist) && latestMtime(src) <= statSync(dist).mtimeMs) return;
  const result = spawnSync('npm', ['run', 'build'], {
    cwd: path.join(repo, rel),
    encoding: 'utf8',
    timeout: 300_000,
  });
  if (result.status !== 0) {
    throw new Error(`build failed for ${rel}`);
  }
}

function packagesFor(repo, files, bootShell) {
  const needed = new Set();
  if (bootShell) needed.add('packages/shell');
  for (const file of files) {
    const abs = path.resolve(repo, file);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, 'utf8');
    if (/@memory-stack\/core|packages\/core\/(?:dist|src)/.test(text)) needed.add('packages/core');
    if (/packages\/sdk-js\/(?:dist|src)/.test(text)) needed.add('packages/sdk-js');
    if (/packages\/cli\/(?:dist|src)/.test(text)) needed.add('packages/cli');
    if (/packages\/shell\/(?:dist|src)/.test(text)) needed.add('packages/shell');
  }
  return BUILD_ORDER.filter((item) => needed.has(item) && existsSync(path.join(repo, item, 'package.json')));
}

function restPrefix(repo) {
  const file = path.join(repo, 'tests/helpers/shell-server.ts');
  const text = readFileSync(file, 'utf8');
  const match = text.match(/export const REST_PREFIX = '([^']+)';/);
  if (!match) throw new Error('REST_PREFIX missing from tests/helpers/shell-server.ts');
  return match[1];
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function portGateNeedsWebUi(files) {
  return files.some((file) => file.includes('web-proxy'));
}

/** When port:gate is spawned from vitest (gate.test --all), globalSetup already serves the UI on WEB_URL. */
function reuseNestedLiveShell(serveWeb) {
  if (!serveWeb) return null;
  const baseUrl = (process.env.WEB_URL ?? '').trim().replace(/\/$/, '');
  const restUrl = (process.env.NOVACORTEX_TEST_REST_URL ?? process.env.NOVACORTEX_REST_URL ?? '')
    .trim()
    .replace(/\/$/, '');
  const token = (process.env.NOVACORTEX_TEST_TOKEN ?? process.env.API_TOKEN ?? '').trim();
  if (!baseUrl || !restUrl || !token) return null;
  return {
    baseUrl,
    restUrl,
    token,
    async stop() {},
  };
}

function ensureWebProductionBuild(repo) {
  const webPkgDir = path.join(repo, 'packages/web');
  const buildId = path.join(webPkgDir, '.next/BUILD_ID');
  const inputs = ['package.json', 'next.config.ts', 'tsconfig.json'].map((name) => path.join(webPkgDir, name));
  if (existsSync(buildId)) {
    const builtAt = statSync(buildId).mtimeMs;
    const stale = inputs.some((file) => existsSync(file) && statSync(file).mtimeMs > builtAt);
    if (!stale) return;
  }
  const env = { ...process.env };
  delete env.TURBOPACK;
  const result = spawnSync('npm', ['run', 'build', '--workspace=packages/web'], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 600_000,
    env,
  });
  if (result.status !== 0) {
    const out = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.slice(-4000);
    throw new Error(`packages/web production build failed:\n${out}`);
  }
}

async function bootShell(repo, { serveWeb = false } = {}) {
  ensureBuilt(repo, 'packages/shell');
  const dist = path.join(repo, 'packages/shell/dist/main.js');
  const mod = await import(pathToFileURL(dist).href);
  const dataDir = mkdtempSync(path.join(tmpdir(), 'port-gate-data-'));
  const port = await freePort();
  const shellEnv = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    NOVACORTEX_DATA_DIR: dataDir,
    NOVACORTEX_PORT: String(port),
  };
  if (serveWeb) shellEnv.NOVACORTEX_SERVE_WEB = '1';
  const running = await mod.startShell({
    mode: 'serve',
    env: shellEnv,
    log() {},
  });
  try {
    const prefix = restPrefix(repo);
    const baseUrl = `http://127.0.0.1:${port}`;
    return {
      baseUrl,
      restUrl: `${baseUrl}${prefix}`,
      token: readFileSync(path.join(dataDir, 'admin-token'), 'utf8').trim(),
      async stop() {
        await running.close();
        rmSync(dataDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }
}

function declaredTests(file) {
  const info = analyze(readFileSync(file, 'utf8'));
  return info.counts.it + info.counts.test;
}

function interpretReport(repo, files, report, vitestStatus) {
  if (!report || !Array.isArray(report.testResults)) return 20;
  const problems = [];
  for (const file of files) {
    const abs = path.resolve(repo, file);
    const row = report.testResults.find((item) => item.name === abs);
    if (!row) {
      problems.push(file);
      continue;
    }
    const assertions = row.assertionResults ?? [];
    const failed = assertions.some((item) => item.status === 'failed');
    const skipped = assertions.some((item) => item.status !== 'passed' && item.status !== 'failed');
    const ran = assertions.filter((item) => item.status === 'passed' || item.status === 'failed').length;
    let declared = 0;
    try {
      declared = declaredTests(abs);
    } catch {
      declared = assertions.length;
    }
    if (failed || skipped || ran < declared || (row.status === 'failed' && assertions.length === 0)) {
      problems.push(file);
    }
  }
  if (problems.length) {
    process.stdout.write('port-gate: tests red\n');
    for (const file of problems) process.stdout.write(`red ${file}\n`);
    return 1;
  }
  if (vitestStatus !== 0) return 20;
  process.stdout.write('port-gate: tests green\n');
  return 0;
}

async function runVitestBatch(repo, files, serveWeb) {
  if (files.length === 0) return 0;
  let shell = reuseNestedLiveShell(serveWeb);
  const reused = Boolean(shell);
  if (!shell && serveWeb) ensureWebProductionBuild(repo);
  const reportDir = mkdtempSync(path.join(tmpdir(), 'port-gate-report-'));
  const reportFile = path.join(reportDir, 'report.json');
  try {
    if (!shell) shell = await bootShell(repo, { serveWeb });
    const vitest = path.join(repo, 'node_modules', 'vitest', 'vitest.mjs');
    if (!existsSync(vitest)) throw new Error('vitest is not installed');
    const env = { ...process.env };
    delete env.WEB_URL;
    delete env.NOVACORTEX_TEST_REST_URL;
    delete env.NOVACORTEX_TEST_TOKEN;
    env.NOVACORTEX_BASE_URL = shell.baseUrl;
    env.NOVACORTEX_REST_URL = shell.restUrl;
    env.NOVACORTEX_TEST_REST_URL = shell.restUrl;
    env.NOVACORTEX_TEST_TOKEN = shell.token;
    env.API_URL = shell.restUrl;
    env.API_TOKEN = shell.token;
    if (serveWeb) env.WEB_URL = shell.baseUrl;
    const result = spawnSync(process.execPath, [
      '--experimental-vm-modules',
      vitest,
      'run',
      '--config', 'tests/vitest.config.ts',
      '--fileParallelism=false',
      '--reporter=json',
      `--outputFile=${reportFile}`,
      ...files,
    ], {
      cwd: repo,
      encoding: 'utf8',
      env,
      timeout: 600_000,
    });
    if (!existsSync(reportFile)) return 20;
    const report = JSON.parse(readFileSync(reportFile, 'utf8'));
    return interpretReport(repo, files, report, result.status);
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
    if (!reused && shell) await shell.stop();
  }
}

async function runModuleTests(repo, entries) {
  const files = entries.map((entry) => entry.file);
  for (const rel of packagesFor(repo, files, true)) ensureBuilt(repo, rel);
  const needWeb = portGateNeedsWebUi(files);
  const webFiles = files.filter((file) => file.includes('web-proxy'));
  const otherFiles = files.filter((file) => !file.includes('web-proxy'));
  if (needWeb && otherFiles.length > 0) {
    const first = await runVitestBatch(repo, otherFiles, false);
    if (first !== 0) return first;
    return runVitestBatch(repo, webFiles, true);
  }
  return runVitestBatch(repo, files, needWeb);
}

export async function gateMain(argv) {
  const args = parseArgs(argv);
  const repo = path.resolve(args.repo && args.repo !== true ? args.repo : process.cwd());
  const base = args.base && args.base !== true ? String(args.base) : 'origin/main';
  assertRef(repo, base);
  const manifest = loadManifest(manifestPath(repo, args.manifest));
  const showAll = args.all === true || args.all === 'true' || (args.module == null && args.file == null);
  if (showAll) printCoverage(manifest);
  const moduleId = args.module && args.module !== true ? String(args.module) : null;
  const violations = checkFiles(repo, base, guardTargets(repo, base, manifest), deviationFiles(manifest));
  if (violations.length) {
    for (const line of violations) process.stdout.write(`port-guard: ${line}\n`);
    return 30;
  }
  const selected = moduleId ? runnableEntries(manifest, moduleId) : (showAll ? runnableEntries(manifest, null) : []);
  if (selected.length === 0) return 0;
  return runModuleTests(repo, selected);
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isDirectRun()) {
  gateMain(process.argv.slice(2)).then((code) => {
    process.exit(code);
  }).catch((err) => {
    process.stderr.write(`${err.stack || err.message || err}\n`);
    process.exit(20);
  });
}
