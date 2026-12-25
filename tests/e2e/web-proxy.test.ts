/**
 * Web Proxy E2E Tests
 * Tests the Next.js UI served from the shell on the same origin as /api/v1 (K.12).
 */
import { spawn, type ChildProcess, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { parseConfig } from '../../packages/shell/src/config.js';
import { ensureWebProductionBuild } from '../helpers/ensure-web-production-build.js';
import { isWebUiAvailable, stopDedicatedWebTestShell, webApiToken, webTestUrl } from '../helpers/web-test-runtime.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const shellEntry = path.join(repoRoot, 'packages/shell/dist/main.js');
const tscEntry = path.join(repoRoot, 'node_modules/typescript/lib/tsc.js');

function buildShellForCrashTest(): void {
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

export { ensureWebProductionBuild };

let WEB_URL = webTestUrl();
let webAvailable = false;

beforeAll(async () => {
  webAvailable = await isWebUiAvailable();
  WEB_URL = webTestUrl();
});

afterAll(async () => {
  await stopDedicatedWebTestShell();
});

async function webApi<T = unknown>(path: string, options?: RequestInit): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(webApiToken() ? { Authorization: `Bearer ${webApiToken()}` } : {}),
    ...(options?.headers as Record<string, string> | undefined),
  };
  const res = await fetch(`${WEB_URL}/api/v1${path}`, { ...options, headers });
  const text = await res.text();
  const data = text ? JSON.parse(text) as T : undefined as T;
  return { status: res.status, data };
}

describe('Web Proxy Route', () => {
  it('proxies /api/v1/health to backend', async () => {
    expect(webAvailable).toBe(true);
    const { status, data } = await webApi<{ status: string }>('/health');
    expect(status).toBe(200);
    expect(data.status).toBe('healthy');
  });

  it('proxies /api/v1/stats to backend', async () => {
    expect(webAvailable).toBe(true);
    const { status, data } = await webApi<{ total: number }>('/stats');
    expect(status).toBe(200);
    expect(typeof data.total).toBe('number');
  });

  it('proxies /api/v1/memories GET to backend', async () => {
    expect(webAvailable).toBe(true);
    const { status, data } = await webApi<{ data: unknown[]; count: number }>('/memories');
    expect(status).toBe(200);
    expect(Array.isArray(data.data)).toBe(true);
  });

  it('proxies /api/v1/memories POST to backend', async () => {
    expect(webAvailable).toBe(true);
    const { status, data } = await webApi<{ id: { id: string } }>('/memories', {
      method: 'POST',
      body: JSON.stringify({
        content: 'E2E proxy test memory',
        memoryType: 'working',
        namespace: 'test_e2e_proxy',
        salience: 3,
      }),
    });
    expect(status).toBe(201);
    expect(data.id.id).toBeTruthy();
  });

  it('proxies /api/v1/namespaces to backend', async () => {
    expect(webAvailable).toBe(true);
    const { status, data } = await webApi<{ data: string[] }>('/namespaces');
    expect(status).toBe(200);
    expect(Array.isArray(data.data)).toBe(true);
  });
});

describe('Web Pages', () => {
  const pages = ['/', '/memories', '/graph', '/knowledge', '/namespaces', '/settings', '/agents', '/processor'];

  for (const page of pages) {
    it(`GET ${page} returns 200`, async () => {
      expect(webAvailable).toBe(true);
      const res = await fetch(`${WEB_URL}${page}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('<!DOCTYPE html');
    });
  }
});

describe('web feature flags in parseConfig', () => {
  it('accepts only 0 or 1 for NOVACORTEX_SERVE_WEB and NOVACORTEX_WEB_DEV', () => {
    expect(parseConfig({ NOVACORTEX_SERVE_WEB: '1' }).config.NOVACORTEX_SERVE_WEB).toBe(true);
    expect(parseConfig({ NOVACORTEX_WEB_DEV: '0' }).config.NOVACORTEX_WEB_DEV).toBe(false);
    expect(() => parseConfig({ NOVACORTEX_SERVE_WEB: 'true' })).toThrow();
    expect(() => parseConfig({ NOVACORTEX_WEB_DEV: 'yes' })).toThrow();
  });
});

describe('web uncaughtException exits process', () => {
  beforeAll(() => {
    buildShellForCrashTest();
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