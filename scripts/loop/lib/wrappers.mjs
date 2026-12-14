import { execSync, execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { changedFiles } from './git.mjs';
import { existingRegressionTestPaths } from './regression-paths.mjs';

function readPkgScripts(repoRoot) {
  const raw = readFileSync(join(repoRoot, 'package.json'), 'utf8');
  return JSON.parse(raw).scripts ?? {};
}

export function runPortGateCheck(repoRoot, ticketId) {
  const start = Date.now();
  const scripts = readPkgScripts(repoRoot);
  if (typeof scripts['port:gate'] !== 'string') {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (not built yet)' };
  }
  const moduleArg = ticketId && /^K\.\d+/.test(ticketId) ? ticketId : null;
  if (!moduleArg) {
    return {
      status: 'na',
      durationMs: Date.now() - start,
      evidence: 'na (port:gate requires a K ticket module id)',
    };
  }
  try {
    execFileSync('npm', ['run', 'port:gate', '--', '--module', moduleArg], { cwd: repoRoot, stdio: 'pipe' });
    return {
      status: 'pass',
      durationMs: Date.now() - start,
      evidence: `npm run port:gate -- --module ${moduleArg}`,
    };
  } catch (err) {
    return { status: 'fail', durationMs: Date.now() - start, evidence: `port:gate failed: ${err.message}` };
  }
}

export function runRegressionCheck(repoRoot) {
  const start = Date.now();
  const paths = existingRegressionTestPaths(repoRoot);
  if (paths.length === 0) {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (not built yet)' };
  }
  try {
    execFileSync(
      'node',
      [
        '--experimental-vm-modules',
        'node_modules/vitest/vitest.mjs',
        'run',
        ...paths,
        '--config',
        'tests/vitest.config.ts',
      ],
      { cwd: repoRoot, stdio: 'pipe' },
    );
    return { status: 'pass', durationMs: Date.now() - start, evidence: paths.join(', ') };
  } catch (err) {
    return { status: 'fail', durationMs: Date.now() - start, evidence: `regression failed: ${err.message}` };
  }
}

export function runBenchT1Check(repoRoot) {
  const start = Date.now();
  const scripts = readPkgScripts(repoRoot);
  if (typeof scripts['bench:compare'] !== 'string') {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (not built yet)' };
  }
  const corpusDir = join(repoRoot, 'scripts/benchmark/corpus');
  if (!existsSync(corpusDir)) {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (corpus not available)' };
  }
  const baseline = join(repoRoot, 'scripts/benchmark/baselines');
  if (!existsSync(baseline)) {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (baseline not available)' };
  }
  try {
    execSync('npm run bench:compare', { cwd: repoRoot, stdio: 'pipe' });
    return { status: 'pass', durationMs: Date.now() - start, evidence: 'npm run bench:compare' };
  } catch (err) {
    return { status: 'fail', durationMs: Date.now() - start, evidence: `bench:compare failed: ${err.message}` };
  }
}

const CONTAINER_PATH_RE = /(^|\/)(Dockerfile|docker-compose[^/]*\.ya?ml)$/i;

function dockerfileRunsAsRoot(repoRoot, dockerfilePath) {
  const content = readFileSync(join(repoRoot, dockerfilePath), 'utf8');
  const userLine = content.match(/^USER\s+(\S+)/im);
  if (!userLine) return true;
  const user = userLine[1].toLowerCase();
  return user === 'root' || user === '0';
}

export function runContainerCheck(repoRoot, baseRef, headRef) {
  const start = Date.now();
  const files = changedFiles(repoRoot, baseRef, headRef);
  const containerFiles = files.filter(
    (f) => CONTAINER_PATH_RE.test(f) || f === 'Dockerfile' || /^docker-compose/i.test(f),
  );
  if (containerFiles.length === 0) {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (no Dockerfile or compose change)' };
  }
  try {
    execFileSync('docker', ['version'], { stdio: 'pipe' });
  } catch {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (docker not available)' };
  }
  const dockerfile = containerFiles.find((f) => /dockerfile$/i.test(f)) ?? 'Dockerfile';
  if (existsSync(join(repoRoot, dockerfile)) && dockerfileRunsAsRoot(repoRoot, dockerfile)) {
    return { status: 'fail', durationMs: Date.now() - start, evidence: `${dockerfile} runs as root (no non-root USER)` };
  }
  try {
    execFileSync('docker', ['build', '-f', dockerfile, '.'], { cwd: repoRoot, stdio: 'pipe' });
  } catch (err) {
    return { status: 'fail', durationMs: Date.now() - start, evidence: `docker build failed: ${err.message}` };
  }
  const compose = containerFiles.find((f) => /compose/i.test(f));
  if (compose && existsSync(join(repoRoot, compose))) {
    try {
      const out = execFileSync('docker', ['compose', '-f', compose, 'config', '--format', 'json'], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      const cfg = JSON.parse(out);
      const services = Object.keys(cfg.services ?? {});
      if (services.length !== 1) {
        return {
          status: 'fail',
          durationMs: Date.now() - start,
          evidence: `compose must define exactly one service, found ${services.length}`,
        };
      }
    } catch (err) {
      return { status: 'fail', durationMs: Date.now() - start, evidence: `docker compose config failed: ${err.message}` };
    }
  }
  return { status: 'pass', durationMs: Date.now() - start, evidence: 'image builds; compose valid' };
}