/**
 * Vitest global setup — runs once before all test files.
 *
 * Ported REST tests run against the shell. The setup boots it in this process
 * through tests/helpers/shell-server.ts, with a synthetic enterprise license
 * so the namespace and request limits of the unregistered tier do not cut the
 * ported suites short, and exports its REST URL and admin token as
 * NOVACORTEX_TEST_REST_URL and NOVACORTEX_TEST_TOKEN. The same shell serves
 * the web UI from a production build, and WEB_URL is its origin.
 *
 * Tests that are not ported yet still talk to the legacy API. For them the
 * setup keeps creating an admin token via the legacy TokenService (directly
 * into SurrealDB) when a legacy API answers on API_URL.
 */
import { request as httpRequest } from 'http';
import { request as httpsRequest } from 'https';
import { writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

export const TOKEN_FILE = join(tmpdir(), 'novacortex-test-token.txt');

export const SHELL_URL_ENV = 'NOVACORTEX_TEST_REST_URL';
export const SHELL_TOKEN_ENV = 'NOVACORTEX_TEST_TOKEN';
export const WEB_URL_ENV = 'WEB_URL';

type Closable = { close: () => Promise<unknown> };
type Stoppable = { stop: () => Promise<void> };

let shell: Stoppable | null = null;
let inheritedWebUrl: string | undefined;

/**
 * A nested vitest run inherits the variables and reuses the outer shell,
 * together with its WEB_URL. A run that starts its own shell serves the web
 * UI from it, on the same origin as the REST routes, and points WEB_URL at
 * it: an inherited WEB_URL of another server is never used with this shell.
 * A boot failure is not swallowed: a ported test must never fall back to
 * the legacy API without anyone noticing.
 */
async function startShell(): Promise<void> {
  if (process.env[SHELL_URL_ENV] && process.env[SHELL_TOKEN_ENV]) return;
  const { ensureWebBuild } = await import('./helpers/web.js');
  ensureWebBuild();
  const { startShellServer } = await import('./helpers/shell-server.js');
  const server = await startShellServer({ license: 'enterprise', env: { NOVACORTEX_SERVE_WEB: '1' } });
  shell = server;
  inheritedWebUrl = process.env[WEB_URL_ENV];
  process.env[SHELL_URL_ENV] = server.restUrl;
  process.env[SHELL_TOKEN_ENV] = server.adminToken;
  process.env[WEB_URL_ENV] = server.baseUrl;
}

async function stopShell(): Promise<void> {
  const current = shell;
  shell = null;
  if (!current) return;
  delete process.env[SHELL_URL_ENV];
  delete process.env[SHELL_TOKEN_ENV];
  if (inheritedWebUrl === undefined) delete process.env[WEB_URL_ENV];
  else process.env[WEB_URL_ENV] = inheritedWebUrl;
  try {
    await current.stop();
  } catch (err) {
    console.warn('[globalSetup] Could not stop the shell:', (err as Error).message);
  }
}

let database: Closable | null = null;

async function closeDatabase(): Promise<void> {
  const current = database;
  database = null;
  if (!current) return;
  try {
    await current.close();
  } catch (err) {
    console.warn('[globalSetup] Could not close database connection:', (err as Error).message);
  }
}

function healthOk(apiUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(apiUrl);
    } catch {
      resolve(false);
      return;
    }
    const request = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = request(
      parsed,
      { method: 'GET', timeout: 2000, agent: false },
      (res) => {
        res.resume();
        const status = res.statusCode ?? 0;
        resolve(status >= 200 && status < 300);
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

export async function setup(): Promise<void> {
  if (process.env['CI_SKIP_LIVE']) return;
  await startShell();
  await setupLegacyToken();
}

async function setupLegacyToken(): Promise<void> {
  // Skip if caller already provided a token
  if (process.env['API_TOKEN']) return;

  const apiUrl = process.env['API_URL'] ?? 'http://localhost:3001';

  // Quick connectivity check — if API isn't up, tests will handle it gracefully.
  // agent:false so the probe does not leave a keep-alive socket behind.
  if (!(await healthOk(`${apiUrl}/health`))) return;

  // Try to create a fresh admin token via the TokenService directly in SurrealDB.
  // This avoids needing to consume the one-time bootstrap code.
  try {
    const { TokenService } = await import('../packages/api/src/services/token-service.js');
    const { resolveSurrealConfig } = await import('@memory-stack/core');
    const { Surreal } = await import('surrealdb');
    const cfg = resolveSurrealConfig();
    const real = new Surreal();
    database = real;

    // Same URL shape as TokenService.connect. The client is created here so
    // teardown can close the socket TokenService would otherwise keep open.
    let wsUrl = cfg.url.replace(/^http/, 'ws');
    if (!/\/rpc\/?$/.test(wsUrl)) {
      wsUrl = `${wsUrl.replace(/\/+$/, '')}/rpc`;
    }
    await real.connect(new URL(wsUrl), {
      versionCheck: false,
      namespace: cfg.namespace,
      database: cfg.database,
      authentication: { username: cfg.user, password: cfg.pass },
    });
    const svc = new TokenService(real as never);
    await svc.connect(cfg);

    const { token } = await svc.create({ template: 'admin-full', name: 'vitest-ci' });
    writeFileSync(TOKEN_FILE, token, 'utf8');
    process.env['API_TOKEN'] = token;

    console.log('[globalSetup] Created vitest admin token');
  } catch (err) {
    console.warn('[globalSetup] Could not create test token:', (err as Error).message);
    await closeDatabase();
  }
}

export async function teardown(): Promise<void> {
  await closeDatabase();
  await stopShell();
}
