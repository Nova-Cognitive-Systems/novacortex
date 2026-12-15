/**
 * Vitest global setup — runs once before all test files.
 * Creates a fresh admin token via the TokenService (directly into SurrealDB)
 * and exports it so integration tests can authenticate against the live API.
 */
import { request as httpRequest } from 'http';
import { request as httpsRequest } from 'https';
import { writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

export const TOKEN_FILE = join(tmpdir(), 'novacortex-test-token.txt');

type Closable = { close: () => Promise<unknown> };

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
  // Skip if caller already provided a token or no live API is expected
  if (process.env['API_TOKEN'] || process.env['CI_SKIP_LIVE']) return;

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
}
