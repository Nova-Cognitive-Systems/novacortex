/**
 * Vitest global setup — runs once before all test files.
 *
 * Ported REST tests run against the shell. The setup boots it in this process
 * through tests/helpers/shell-server.ts, with a synthetic enterprise license
 * so the namespace and request limits of the unregistered tier do not cut the
 * ported suites short, and exports its REST URL and admin token as
 * NOVACORTEX_TEST_REST_URL and NOVACORTEX_TEST_TOKEN.
 *
 * Tests that are not ported yet still talk to the legacy API. For them the
 * setup keeps creating an admin token via the legacy TokenService (directly
 * into SurrealDB) when a legacy API answers on API_URL.
 */
import { request as httpRequest } from 'http';
import { request as httpsRequest } from 'https';
import { existsSync } from 'fs';
import { writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'node:url';

export const TOKEN_FILE = join(tmpdir(), 'novacortex-test-token.txt');

export const SHELL_URL_ENV = 'NOVACORTEX_TEST_REST_URL';
export const SHELL_TOKEN_ENV = 'NOVACORTEX_TEST_TOKEN';

type Closable = { close: () => Promise<unknown> };
type Stoppable = { stop: () => Promise<void> };

let shell: Stoppable | null = null;

/**
 * A nested vitest run inherits the variables and reuses the outer shell.
 * A boot failure is not swallowed: a ported test must never fall back to
 * the legacy API without anyone noticing.
 */
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const webBuildIdFile = join(repoRoot, 'packages/web/.next/BUILD_ID');

async function startShell(): Promise<void> {
  if (shell) return;
  const { startShellServer } = await import('./helpers/shell-server.js');
  const { ensureWebProductionBuild } = await import('./helpers/ensure-web-production-build.js');
  ensureWebProductionBuild();
  const serveWeb = existsSync(webBuildIdFile);
  // Shared shell must not use NODE_ENV=production; it enables hybrid search and breaks sdk-js.
  const server = await startShellServer({
    license: 'enterprise',
    env: serveWeb ? { NOVACORTEX_SERVE_WEB: '1' } : undefined,
  });
  shell = server;
  process.env[SHELL_URL_ENV] = server.restUrl;
  process.env[SHELL_TOKEN_ENV] = server.adminToken;
  // Port gate boots a shell in its parent process and blocks with spawnSync, so that
  // process cannot pump HTTP I/O. Tests must use a shell started on vitest's event loop.
  process.env['NOVACORTEX_BASE_URL'] = server.baseUrl;
  process.env['API_URL'] = server.restUrl;
  process.env['API_TOKEN'] = server.adminToken;
  if (serveWeb) process.env['WEB_URL'] = server.baseUrl;
}

async function stopShell(): Promise<void> {
  const current = shell;
  shell = null;
  if (!current) return;
  delete process.env[SHELL_URL_ENV];
  delete process.env[SHELL_TOKEN_ENV];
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
