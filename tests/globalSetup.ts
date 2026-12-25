/**
 * Vitest global setup — runs once before all test files.
 *
 * Ported REST tests run against the shell. The setup boots it in this process
 * through tests/helpers/shell-server.ts, with a synthetic enterprise license
 * so the namespace and request limits of the unregistered tier do not cut the
 * ported suites short, and exports its REST URL and admin token as
 * NOVACORTEX_TEST_REST_URL and NOVACORTEX_TEST_TOKEN.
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

type Stoppable = { stop: () => Promise<void> };

let shell: Stoppable | null = null;

/**
 * A nested vitest run inherits the variables and reuses the outer shell.
 * A boot failure is not swallowed: a ported test must never fall back to
 * the legacy API without anyone noticing.
 */
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const webBuildIdFile = join(repoRoot, 'packages/web/.next/BUILD_ID');

function nestedShellReady(): boolean {
  return Boolean(process.env[SHELL_URL_ENV] && process.env[SHELL_TOKEN_ENV]);
}

async function startShell(): Promise<void> {
  if (shell) return;
  if (nestedShellReady()) return;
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

export async function setup(): Promise<void> {
  if (process.env['CI_SKIP_LIVE']) return;
  if (nestedShellReady()) return;
  await startShell();
}

export async function teardown(): Promise<void> {
  await stopShell();
}