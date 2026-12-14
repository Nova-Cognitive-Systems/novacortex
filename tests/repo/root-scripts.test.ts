import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(import.meta.dirname, '../..');
const CI_WORKFLOW = path.join(REPO, '.github/workflows/ci.yml');
const SPAWN_MAX_BUFFER = 64 * 1024 * 1024;

function runRootScript(script: 'build' | 'typecheck') {
  return spawnSync('npm', ['run', script], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: SPAWN_MAX_BUFFER,
    env: { ...process.env, CI: '1' },
  });
}

describe('root package scripts', () => {
  it('npm run build exits 0 without printing CLI help', () => {
    const run = runRootScript('build');
    const combined = `${run.stdout}\n${run.stderr}`;
    expect(run.status, combined).toBe(0);
    expect(combined.toLowerCase()).not.toMatch(/tsc:\s*the typescript compiler|usage:\s*tsc/);
  }, 600_000);

  it('npm run typecheck exits 0 without printing CLI help', () => {
    const run = runRootScript('typecheck');
    const combined = `${run.stdout}\n${run.stderr}`;
    expect(run.status, combined).toBe(0);
    expect(combined.toLowerCase()).not.toMatch(/tsc:\s*the typescript compiler|usage:\s*tsc/);
  }, 120_000);

  it('CI workflow runs root build and root typecheck', () => {
    const workflow = readFileSync(CI_WORKFLOW, 'utf8');
    expect(workflow).toMatch(/name:\s*Root build[\s\S]*run:\s*npm run build/);
    expect(workflow).toMatch(/name:\s*Root typecheck[\s\S]*run:\s*npm run typecheck/);
  });
});