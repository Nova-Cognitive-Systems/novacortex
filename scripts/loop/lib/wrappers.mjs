import { execSync, execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { changedFiles } from './git.mjs';

function readPkgScripts(repoRoot) {
  const raw = readFileSync(join(repoRoot, 'package.json'), 'utf8');
  return JSON.parse(raw).scripts ?? {};
}

export function runPortGateCheck(repoRoot) {
  const start = Date.now();
  const scripts = readPkgScripts(repoRoot);
  if (typeof scripts['port:gate'] !== 'string') {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (not built yet)' };
  }
  try {
    execSync('npm run port:gate', { cwd: repoRoot, stdio: 'pipe' });
    return { status: 'pass', durationMs: Date.now() - start, evidence: 'npm run port:gate' };
  } catch (err) {
    return { status: 'fail', durationMs: Date.now() - start, evidence: `port:gate failed: ${err.message}` };
  }
}

export function runRegressionCheck(repoRoot) {
  const start = Date.now();
  const regressionDir = join(repoRoot, 'tests/regression');
  if (!existsSync(regressionDir)) {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (not built yet)' };
  }
  try {
    execFileSync(
      'node',
      [
        '--experimental-vm-modules',
        'node_modules/vitest/vitest.mjs',
        'run',
        'tests/regression',
        '--config',
        'tests/vitest.config.ts',
      ],
      { cwd: repoRoot, stdio: 'pipe' },
    );
    return { status: 'pass', durationMs: Date.now() - start, evidence: 'tests/regression' };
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
  try {
    execSync('npm run bench:compare', { cwd: repoRoot, stdio: 'pipe' });
    return { status: 'pass', durationMs: Date.now() - start, evidence: 'npm run bench:compare' };
  } catch (err) {
    return { status: 'fail', durationMs: Date.now() - start, evidence: `bench:compare failed: ${err.message}` };
  }
}

const CONTAINER_PATH_RE = /(^|\/)(Dockerfile|docker-compose[^/]*\.ya?ml)$/i;

export function runContainerCheck(repoRoot, baseRef, headRef) {
  const start = Date.now();
  const files = changedFiles(repoRoot, baseRef, headRef);
  const touchesContainer = files.some((f) => CONTAINER_PATH_RE.test(f) || f === 'Dockerfile' || f.startsWith('docker-compose'));
  if (!touchesContainer) {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (no Dockerfile or compose change)' };
  }
  try {
    execFileSync('docker', ['version'], { stdio: 'pipe' });
  } catch {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (docker not available)' };
  }
  return {
    status: 'na',
    durationMs: Date.now() - start,
    evidence: 'na (container check not implemented for this ticket)',
  };
}