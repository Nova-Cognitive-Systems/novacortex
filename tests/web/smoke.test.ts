/**
 * Web UI smoke: same-origin login flow and memories list (K.12 / C-14).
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

let WEB_URL = webTestUrl();
let webAvailable = false;

beforeAll(async () => {
  webAvailable = await isWebUiAvailable();
  WEB_URL = webTestUrl();
});

afterAll(async () => {
  await stopDedicatedWebTestShell();
});

describe('web smoke', () => {
  it('serves the app root as HTML', async () => {
    expect(webAvailable).toBe(true);
    const res = await fetch(`${WEB_URL}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<!DOCTYPE html');
    expect(html).toMatch(/NovaCortex/i);
  });

  it('login page loads and mentions the admin-token path', async () => {
    expect(webAvailable).toBe(true);
    const res = await fetch(`${WEB_URL}/login`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<!DOCTYPE html');
    expect(html).toMatch(/NovaCortex/i);
    expect(html).toContain('/data/admin-token');
  });

  it('stores a memory and lists it via same-origin /api/v1 with the admin token', async () => {
    expect(webAvailable).toBe(true);
    expect(webApiToken()).toBeTruthy();

    const marker = `web-smoke-${Date.now()}`;
    const created = await fetch(`${WEB_URL}/api/v1/memories`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${webApiToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        content: marker,
        memoryType: 'working',
        namespace: 'default',
        salience: 5,
      }),
    });
    expect(created.status).toBe(201);

    const whoami = await fetch(`${WEB_URL}/api/v1/auth/whoami`, {
      headers: { Authorization: `Bearer ${webApiToken()}` },
    });
    expect(whoami.status).toBe(200);

    const list = await fetch(`${WEB_URL}/api/v1/memories?namespace=default&limit=50`, {
      headers: { Authorization: `Bearer ${webApiToken()}` },
    });
    expect(list.status).toBe(200);
    const payload = await list.json() as { data: Array<{ content?: string }> };
    expect(payload.data.some((row) => row.content === marker)).toBe(true);
  });

  it('serves the /memories app shell used by the client-side list after login', async () => {
    expect(webAvailable).toBe(true);
    const page = await fetch(`${WEB_URL}/memories`);
    expect(page.status).toBe(200);
    const memoriesHtml = await page.text();
    expect(memoriesHtml).toContain('<!DOCTYPE html');
    expect(memoriesHtml).toMatch(/memories\/page/);
    expect(memoriesHtml).toContain('href="/memories"');
  });
});

describe('shell-next-prepare-lock', () => {
  it('serializes concurrent prepare work per web directory', async () => {
    const { withNextPrepareLock } = await import('../../packages/web/shell-next-prepare-lock.js');
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-lock-'));
    try {
      let active = 0;
      let peak = 0;
      const work = async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 80));
        active -= 1;
      };
      await Promise.all([
        withNextPrepareLock(dir, work),
        withNextPrepareLock(dir, work),
      ]);
      expect(peak).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hostId in owner.json does not embed the pid', async () => {
    const { withNextPrepareLock } = await import('../../packages/web/shell-next-prepare-lock.js');
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-lock-owner-'));
    try {
      await withNextPrepareLock(dir, async () => {
        const ownerPath = path.join(dir, '.next/.nc-prepare-lock/owner.json');
        const { readFile } = await import('node:fs/promises');
        const payload = JSON.parse(await readFile(ownerPath, 'utf8')) as { hostId?: string; pid?: number };
        expect(payload.pid).toBe(process.pid);
        expect(payload.hostId).not.toContain(String(process.pid));
        expect(payload.hostId).not.toContain(':');
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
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