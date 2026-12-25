import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

/** The Next.js app the shell serves. */
export const WEB_DIR = path.join(repoRoot, 'packages', 'web');

/** Written by every build, never tracked. They are not inputs of the build. */
const NOT_AN_INPUT = new Set(['node_modules', '.next', 'next-env.d.ts', 'tsconfig.tsbuildinfo']);

function newestChange(entry: string): number {
  const info = statSync(entry);
  if (!info.isDirectory()) return info.mtimeMs;
  let newest = 0;
  for (const name of readdirSync(entry)) {
    if (!NOT_AN_INPUT.has(name)) newest = Math.max(newest, newestChange(path.join(entry, name)));
  }
  return newest;
}

function buildIsCurrent(): boolean {
  const built = statSync(path.join(WEB_DIR, '.next', 'BUILD_ID'), { throwIfNoEntry: false });
  if (!built) return false;
  const inputs = Math.max(newestChange(WEB_DIR), statSync(path.join(repoRoot, 'package-lock.json')).mtimeMs);
  return inputs <= built.mtimeMs;
}

/**
 * Makes the production build of the web app when there is none or a file of
 * the app is newer than the last one. A build that is older than its sources
 * is never served. The build runs with the bundler Next.js picks on its own:
 * TURBOPACK is removed, because a process that has loaded Next.js passes its
 * own value on. A failed build throws.
 */
export function ensureWebBuild(): void {
  if (buildIsCurrent()) return;
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' };
  delete env['TURBOPACK'];
  const result = spawnSync('npm', ['run', 'build', '--workspace=packages/web'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env,
  });
  if (result.status !== 0) {
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim().slice(-4000);
    throw new Error(`web production build failed (${result.error?.message ?? `exit ${result.status}`}):\n${output}`);
  }
}

/**
 * Origin of the web UI under test. tests/globalSetup.ts serves the UI from
 * the test shell and exports WEB_URL; a nested run inherits it. Without
 * WEB_URL the origin of the test shell is used. There is no fixed fallback:
 * a run without either variable fails.
 */
export function webUrl(): string {
  const explicit = process.env['WEB_URL'];
  if (explicit) return explicit.replace(/\/+$/, '');
  const rest = process.env['NOVACORTEX_TEST_REST_URL'];
  if (!rest) throw new Error('no web UI origin: neither WEB_URL nor NOVACORTEX_TEST_REST_URL is set');
  return new URL(rest).origin;
}

/** Admin token of the shell that serves the web UI. */
export function webToken(): string {
  const token = process.env['NOVACORTEX_TEST_TOKEN'];
  if (!token) throw new Error('NOVACORTEX_TEST_TOKEN is not set: no token for the shell behind the web UI');
  return token;
}

/**
 * For beforeAll: returns the origin when it answers `/` with an HTML document
 * and throws otherwise. A web test never passes without a UI to talk to.
 */
export async function requireWebUi(): Promise<string> {
  const url = webUrl();
  let response: Response;
  try {
    response = await fetch(`${url}/`);
  } catch (error) {
    throw new Error(`web UI is not reachable at ${url}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const type = response.headers.get('content-type') ?? 'no content type';
  await response.arrayBuffer();
  if (response.status !== 200 || !type.includes('text/html')) {
    throw new Error(`web UI is not served at ${url}: GET / answered ${response.status} (${type})`);
  }
  return url;
}
