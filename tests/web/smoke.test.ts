/**
 * Web UI served by the shell (K.12).
 *
 * The first block runs against the shell with the web UI that
 * tests/globalSetup.ts starts, in the same run and on the same origin as
 * tests/e2e/web-proxy.test.ts (C-14). A missing UI fails the block in
 * beforeAll. The other blocks start their own shells and pin how the shell
 * loads the UI: opt-in, production build only, one preparation at a time,
 * and an uncaught exception ends the process.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { withPrepareLock } from '../../packages/shell/src/http/app.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';
import { requireWebUi, webToken } from '../helpers/web.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const shellEntry = path.join(repoRoot, 'packages', 'shell', 'src', 'main.ts');

const scratch: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('web UI on the shell origin', () => {
  let url = '';
  const auth = (): Record<string, string> => ({ Authorization: `Bearer ${webToken()}` });

  beforeAll(async () => {
    url = await requireWebUi();
  });

  it('is the origin of the REST routes of the same shell', async () => {
    expect(url).toBe(new URL(process.env['NOVACORTEX_TEST_REST_URL'] ?? '').origin);
    const health = await fetch(`${url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'healthy' });
  });

  it('opens the start page, which leads to the login page', async () => {
    const first = await fetch(`${url}/`, { redirect: 'manual' });
    expect(first.status).toBe(307);
    expect(first.headers.get('location')).toBe('/login');
    const res = await fetch(`${url}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<!DOCTYPE html');
    expect(html).toContain('NovaCortex');
  });

  it('shows the hint about /data/admin-token on the login page', async () => {
    const res = await fetch(`${url}/login`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<!DOCTYPE html');
    expect(html).toContain('Access Token');
    expect(html).toContain('/data/admin-token');
  });

  it('logs in with the admin token and lists a stored memory', async () => {
    // The requests of the login form and of the memories list, on the UI origin.
    const whoami = await fetch(`${url}/api/v1/auth/whoami`, { headers: auth() });
    expect(whoami.status).toBe(200);
    const refused = await fetch(`${url}/api/v1/auth/whoami`, { headers: { Authorization: 'Bearer nc_pat_not-a-real-token1' } });
    expect(refused.status).toBe(401);

    const marker = `web smoke ${Date.now()} ${Math.random().toString(16).slice(2)}`;
    const namespace = 'test_web_smoke';
    const created = await fetch(`${url}/api/v1/memories`, {
      method: 'POST',
      headers: { ...auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: marker, memoryType: 'working', namespace, salience: 3 }),
    });
    expect(created.status).toBe(201);

    const list = await fetch(`${url}/api/v1/memories?namespace=${namespace}&limit=50`, { headers: auth() });
    expect(list.status).toBe(200);
    const body = await list.json() as { data: Array<{ content?: string }>; count: number };
    expect(body.data.map((memory) => memory.content)).toContain(marker);
  });

  it('serves the memories page that renders the list in the browser', async () => {
    const res = await fetch(`${url}/memories`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<!DOCTYPE html');
    expect(html).toContain('href="/memories"');
    const script = html.match(/src="(\/_next\/static\/[^"]+\.js)"/)?.[1];
    expect(script).toBeTruthy();
    const asset = await fetch(`${url}${script}`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('javascript');
  });

  it('loads its fonts from its own origin, never from a font CDN', async () => {
    const html = await (await fetch(`${url}/login`)).text();
    expect(html).not.toContain('fonts.googleapis.com');
    expect(html).not.toContain('fonts.gstatic.com');
    const sheets = [...html.matchAll(/href="(\/_next\/static\/[^"]+\.css)"/g)].map((match) => match[1]);
    expect(sheets.length).toBeGreaterThan(0);
    let css = '';
    for (const sheet of sheets) css += await (await fetch(`${url}${sheet}`)).text();
    expect(css).not.toContain('fonts.googleapis.com');
    expect(css).not.toContain('fonts.gstatic.com');
    const fonts = [...new Set([...css.matchAll(/url\(["']?([^"')]+\.woff2)["']?\)/g)].map((match) => match[1]))];
    expect(fonts).toContain('/fonts/outfit-latin-400-normal.woff2');
    for (const font of fonts) {
      expect(font.startsWith('/'), font).toBe(true);
      const file = await fetch(`${url}${font}`);
      expect(file.status, font).toBe(200);
      expect(file.headers.get('content-type'), font).toBe('font/woff2');
    }
  });

  it('answers an unknown /api/v1 path with the JSON 404, not with a page of the UI', async () => {
    for (const method of ['GET', 'POST']) {
      const res = await fetch(`${url}/api/v1/no-such-route`, { method, headers: auth() });
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(await res.json()).toEqual({ status: 'not_found' });
    }
  });
});

describe('web UI start', () => {
  async function tryStart(env: Record<string, string>, dataDir: string): Promise<{ server?: ShellServer; error?: unknown }> {
    try {
      return { server: await startShellServer({ dataDir, env }) };
    } catch (error) {
      return { error };
    }
  }

  it('is opt-in: without NOVACORTEX_SERVE_WEB the shell serves the API only', async () => {
    const server = await startShellServer();
    try {
      const res = await fetch(`${server.baseUrl}/`);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(await res.json()).toEqual({ status: 'not_found' });
      expect((await fetch(`${server.baseUrl}/login`)).status).toBe(404);
    } finally {
      await server.stop();
    }
  });

  it('stops without a production build, and the next start serves the UI', async () => {
    const dataDir = tempDir('nc-web-start-');
    const failed = await tryStart({ NOVACORTEX_SERVE_WEB: '1', NOVACORTEX_WEB_DIR: tempDir('nc-web-empty-') }, dataDir);
    await failed.server?.stop();
    expect(failed.server).toBeUndefined();
    expect(failed.error).toBeInstanceOf(Error);
    expect((failed.error as Error).message).toContain('no production build');
    expect((failed.error as Error).message).toContain('NOVACORTEX_WEB_DEV=1');

    const next = await tryStart({ NOVACORTEX_SERVE_WEB: '1' }, dataDir);
    try {
      expect(next.error).toBeUndefined();
      const res = await fetch(`${next.server?.baseUrl}/login`);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('<!DOCTYPE html');
    } finally {
      await next.server?.stop();
    }
  });
});

describe('web UI prepare lock', () => {
  const lockOf = (dir: string) => path.join(dir, '.next', 'prepare.lock');

  function plantLock(dir: string, owner: { hostId: string; pid: number; token: string }): string {
    const lock = lockOf(dir);
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify(owner));
    return lock;
  }

  it('lets one holder run at a time for a web directory', async () => {
    const dir = tempDir('nc-web-lock-');
    let active = 0;
    let peak = 0;
    const order: string[] = [];
    const work = (name: string) => async () => {
      active += 1;
      peak = Math.max(peak, active);
      order.push(`${name} in`);
      await new Promise((resolve) => setTimeout(resolve, 60));
      order.push(`${name} out`);
      active -= 1;
      return name;
    };
    const results = await Promise.all([
      withPrepareLock(dir, work('a')),
      withPrepareLock(dir, work('b')),
      withPrepareLock(dir, work('c')),
    ]);
    expect(results).toEqual(['a', 'b', 'c']);
    expect(peak).toBe(1);
    expect(order).toHaveLength(6);
    for (let index = 0; index < order.length; index += 2) {
      expect(order[index + 1]).toBe(order[index]?.replace(' in', ' out'));
    }
    expect(existsSync(lockOf(dir))).toBe(false);
  });

  it('records the host name and the pid apart, and removes the lock after a failure', async () => {
    const dir = tempDir('nc-web-lock-');
    let owner: { hostId?: string; pid?: number; token?: string } = {};
    await expect(withPrepareLock(dir, async () => {
      owner = JSON.parse(readFileSync(path.join(lockOf(dir), 'owner.json'), 'utf8'));
      throw new Error('prepare failed');
    })).rejects.toThrow('prepare failed');
    expect(owner.hostId).toBe(hostname());
    expect(owner.pid).toBe(process.pid);
    expect(owner.token).toMatch(/^[0-9a-f]{16}$/);
    expect(existsSync(lockOf(dir))).toBe(false);
  });

  it('takes over a lock whose owner on this host is gone', async () => {
    const gone = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
    expect(gone.status).toBe(0);
    for (const pid of [gone.pid, process.pid]) {
      const dir = tempDir('nc-web-lock-');
      plantLock(dir, { hostId: hostname(), pid, token: 'left-over' });
      let ran = false;
      await withPrepareLock(dir, async () => {
        ran = true;
      }, 2_000);
      expect(ran, `pid ${pid}`).toBe(true);
      expect(existsSync(lockOf(dir))).toBe(false);
    }
  });

  it('waits for a live owner on another host, then gives up and leaves its lock alone', async () => {
    const dir = tempDir('nc-web-lock-');
    const lock = plantLock(dir, { hostId: `not-${hostname()}`, pid: process.pid, token: 'other-host' });
    let ran = false;
    const started = Date.now();
    await expect(withPrepareLock(dir, async () => {
      ran = true;
    }, 300)).rejects.toThrow('timed out waiting for the web UI prepare lock');
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
    expect(ran).toBe(false);
    expect(JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')).token).toBe('other-host');
    expect(readdirSync(path.dirname(lock))).toEqual(['prepare.lock']);
  });
});

function freePort(): Promise<number> {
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

function exitOf(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
}

describe('uncaught exception with the web UI loaded', () => {
  it('ends the shell with exit code 1 instead of logging and serving on', async () => {
    const dir = tempDir('nc-web-fatal-');
    // Stands in for a bug anywhere in the process: the signal handler throws outside every request.
    const preload = path.join(dir, 'throw-on-signal.mjs');
    writeFileSync(preload, "process.on('SIGUSR2', () => { throw new Error('deliberate uncaught exception'); });\n");
    const port = await freePort();
    const child = spawn(process.execPath, ['--import', 'tsx/esm', '--import', preload, shellEntry, 'serve'], {
      cwd: repoRoot,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        NOVACORTEX_DATA_DIR: path.join(dir, 'data'),
        NOVACORTEX_PORT: String(port),
        NOVACORTEX_RUN_PROCESSOR: 'false',
        NOVACORTEX_SERVE_WEB: '1',
      },
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const exited = exitOf(child);
    try {
      let login = 0;
      const deadline = Date.now() + 20_000;
      while (login === 0 && child.exitCode === null && Date.now() < deadline) {
        login = await fetch(`http://127.0.0.1:${port}/login`).then((res) => res.status, () => 0);
        if (login === 0) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(login, stderr).toBe(200);

      child.kill('SIGUSR2');
      const outcome = await Promise.race([
        exited,
        new Promise<'still running'>((resolve) => setTimeout(() => resolve('still running'), 5_000)),
      ]);
      expect(outcome, stderr).toEqual({ code: 1, signal: null });
      expect(stderr).toContain('uncaughtException:');
      expect(stderr).toContain('deliberate uncaught exception');
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  });
});
