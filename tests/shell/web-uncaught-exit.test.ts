/**
 * Regression: Next.js prepare() registers log-only uncaughtException handlers; the shell
 * must still exit on a later uncaught error after serving UI (K.12 / Pass-3 R2).
 */
import { spawn, type ChildProcess, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { ensureWebProductionBuild } from '../helpers/ensure-web-production-build.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const shellEntry = path.join(repoRoot, 'packages/shell/dist/main.js');
const tscEntry = path.join(repoRoot, 'node_modules/typescript/lib/tsc.js');

function buildShell(): void {
  execFileSync(process.execPath, [tscEntry, '-p', 'packages/shell/tsconfig.json', '--pretty', 'false'], {
    cwd: repoRoot,
    stdio: 'pipe',
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function waitUntilHealthy(port: number): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('shell did not become healthy');
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { code: number | null; timedOut: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ code: null, timedOut: true });
    }, timeoutMs);
    child.once('close', (code) => finish({ code, timedOut: false }));
  });
}

describe('web uncaughtException exits process', () => {
  beforeAll(() => {
    buildShell();
    ensureWebProductionBuild();
  });

  it('exits 1 after GET /login when a deliberate uncaught error is triggered', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-uncaught-'));
    const port = await freePort();
    const child = spawn(process.execPath, [shellEntry, 'serve'], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        NOVACORTEX_DATA_DIR: dataDir,
        NOVACORTEX_PORT: String(port),
        NOVACORTEX_SERVE_WEB: '1',
        NOVACORTEX_INTERNAL_TEST_UNCAUGHT: '1',
        NOVACORTEX_RUN_PROCESSOR: 'false',
      },
    });
    try {
      await waitUntilHealthy(port);
      const login = await fetch(`http://127.0.0.1:${port}/login`);
      expect(login.status).toBe(200);
      const trigger = await fetch(`http://127.0.0.1:${port}/api/v1/internal-test/trigger-uncaught`);
      expect(trigger.status).toBe(200);
      const outcome = await waitForExit(child, 30_000);
      expect(outcome.timedOut).toBe(false);
      expect(outcome.code).toBe(1);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 120_000);
});