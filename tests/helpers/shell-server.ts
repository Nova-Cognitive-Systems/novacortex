import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startShell, type RunningShell } from '../../packages/shell/src/main.js';

/** REST routes are mounted under this prefix (Q-02). Callers must not hard-code it. */
export const REST_PREFIX = '/api/v1';

export type TestLicenseTier = 'free' | 'pro' | 'enterprise';

export interface ShellServer {
  baseUrl: string;
  /** Base URL plus the REST prefix. */
  restUrl: string;
  adminToken: string;
  dataDir: string;
  restPrefix: string;
  restart(): Promise<void>;
  stop(): Promise<void>;
}

export interface ShellServerOptions {
  dataDir?: string;
  /**
   * Activates a synthetic license of this tier through the license route.
   * Without it the shell runs unregistered, with a limit of 3 namespaces.
   */
  license?: TestLicenseTier;
  /** Extra variables of the shell schema, for example EMBEDDING_URL. */
  env?: Record<string, string>;
}

const PUBKEY_ENV = 'NOVACORTEX_LICENSE_PUBKEY';
let testKey: { privateKey: KeyObject; publicKey: string } | undefined;

function base64url(value: Buffer): string {
  return value.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Signs a license with a key pair made for this process. The public half is
 * put into the environment, where the license service reads it on each call.
 * Nothing is committed and the key never leaves the test process.
 */
export function issueTestLicense(tier: TestLicenseTier): string {
  if (!testKey) {
    const pair = generateKeyPairSync('ed25519');
    testKey = {
      privateKey: pair.privateKey,
      publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    };
  }
  process.env[PUBKEY_ENV] = testKey.publicKey;
  const payload = base64url(Buffer.from(JSON.stringify({
    v: 1,
    tier,
    email: 'test@example.invalid',
    iat: Math.floor(Date.now() / 1000),
  })));
  const signature = sign(null, Buffer.from(payload), testKey.privateKey);
  return `nclic.${payload}.${base64url(signature)}`;
}

/**
 * Activates a synthetic license on a running shell. The new limit applies to the next request.
 * `clientAddress` is sent as X-Forwarded-For. With TRUST_PROXY=true a test file that has used
 * up the per-address budget of 127.0.0.1 can still reach the route.
 */
export async function activateTestLicense(
  server: Pick<ShellServer, 'restUrl' | 'adminToken'>,
  tier: TestLicenseTier,
  clientAddress?: string,
): Promise<void> {
  const response = await fetch(`${server.restUrl}/license/activate`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${server.adminToken}`,
      'Content-Type': 'application/json',
      ...(clientAddress ? { 'X-Forwarded-For': clientAddress } : {}),
    },
    body: JSON.stringify({ key: issueTestLicense(tier) }),
  });
  if (response.status !== 200) throw new Error(`test license activation failed with ${response.status}`);
}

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

/** Env for `startShell({ mode: 'serve' })` in tests; disables background processor work. */
export function testServeShellEnv(
  dataDir: string,
  port: number,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    NODE_ENV: 'test',
    NOVACORTEX_DATA_DIR: dataDir,
    NOVACORTEX_PORT: String(port),
    NOVACORTEX_RUN_PROCESSOR: 'false',
    ...extra,
  };
}

function sessionEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ['NOVACORTEX_SESSION_NOW_MS', 'NOVACORTEX_SESSION_TTL_MS'] as const) {
    const value = process.env[key];
    if (value !== undefined && value !== '') out[key] = value;
  }
  return out;
}

function shellEnv(dataDir: string, port: number, extra?: Record<string, string>): Record<string, string> {
  return testServeShellEnv(dataDir, port, { ...sessionEnv(), ...extra });
}

async function listen(dataDir: string, port: number, extra?: Record<string, string>): Promise<RunningShell> {
  return startShell({
    mode: 'serve',
    env: shellEnv(dataDir, port, extra),
    log: () => {},
  });
}

function readToken(dataDir: string): string {
  return readFileSync(path.join(dataDir, 'admin-token'), 'utf8').trim();
}

export async function startShellServer(options?: ShellServerOptions): Promise<ShellServer> {
  const dataDir = options?.dataDir ?? mkdtempSync(path.join(tmpdir(), 'nc-shell-'));
  const ownsDir = options?.dataDir === undefined;
  const previousPubkey = process.env[PUBKEY_ENV];
  let port = await freePort();
  let running = await listen(dataDir, port, options?.env);
  let stopped = false;
  const server: ShellServer = {
    baseUrl: `http://127.0.0.1:${port}`,
    restUrl: `http://127.0.0.1:${port}${REST_PREFIX}`,
    adminToken: readToken(dataDir),
    dataDir,
    restPrefix: REST_PREFIX,
    async restart() {
      await running.close();
      port = await freePort();
      running = await listen(dataDir, port, options?.env);
      server.baseUrl = `http://127.0.0.1:${port}`;
      server.restUrl = `http://127.0.0.1:${port}${REST_PREFIX}`;
      stopped = false;
    },
    async stop() {
      if (!stopped) {
        stopped = true;
        await running.close();
      }
      if (options?.license) {
        if (previousPubkey === undefined) delete process.env[PUBKEY_ENV];
        else process.env[PUBKEY_ENV] = previousPubkey;
      }
      if (ownsDir) rmSync(dataDir, { recursive: true, force: true });
    },
  };
  if (options?.license) {
    try {
      await activateTestLicense(server, options.license);
    } catch (error) {
      await server.stop();
      throw error;
    }
  }
  return server;
}
