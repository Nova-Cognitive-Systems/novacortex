/**
 * Vitest global setup — runs once before all test files.
 *
 * REST tests run against the shell. The setup boots it in this process
 * through tests/helpers/shell-server.ts, with a synthetic enterprise license
 * so the namespace and request limits of the unregistered tier do not cut the
 * ported suites short, and exports its REST URL and admin token as
 * NOVACORTEX_TEST_REST_URL and NOVACORTEX_TEST_TOKEN. The same shell serves
 * the web UI from a production build, and WEB_URL is its origin.
 */
import { tmpdir } from 'os';
import { join } from 'path';

/** Read by a ported v1.3.2 test as a fallback. Nothing writes it any more. */
export const TOKEN_FILE = join(tmpdir(), 'novacortex-test-token.txt');

export const SHELL_URL_ENV = 'NOVACORTEX_TEST_REST_URL';
export const SHELL_TOKEN_ENV = 'NOVACORTEX_TEST_TOKEN';
export const WEB_URL_ENV = 'WEB_URL';

type Stoppable = { stop: () => Promise<void> };

let shell: Stoppable | null = null;
let inheritedWebUrl: string | undefined;

/**
 * A nested vitest run inherits the variables and reuses the outer shell,
 * together with its WEB_URL. A run that starts its own shell serves the web
 * UI from it, on the same origin as the REST routes, and points WEB_URL at
 * it: an inherited WEB_URL of another server is never used with this shell.
 * A boot failure is not swallowed: a test must never run without the shell
 * it expects and pass without anyone noticing.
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

export async function setup(): Promise<void> {
  if (process.env['CI_SKIP_LIVE']) return;
  await startShell();
}

export async function teardown(): Promise<void> {
  await stopShell();
}
