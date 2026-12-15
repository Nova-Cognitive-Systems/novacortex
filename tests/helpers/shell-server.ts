import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startShell, type RunningShell } from '../../packages/shell/src/main.js';

/** REST routes are mounted under this prefix (Q-02). Callers must not hard-code it. */
export const REST_PREFIX = '/api/v1';

export interface ShellServer {
  baseUrl: string;
  adminToken: string;
  dataDir: string;
  restPrefix: string;
  restart(): Promise<void>;
  stop(): Promise<void>;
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

function shellEnv(dataDir: string, port: number): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    NOVACORTEX_DATA_DIR: dataDir,
    NOVACORTEX_PORT: String(port),
  };
}

async function listen(dataDir: string, port: number): Promise<RunningShell> {
  return startShell({
    mode: 'serve',
    env: shellEnv(dataDir, port),
    log: () => {},
  });
}

function readToken(dataDir: string): string {
  return readFileSync(path.join(dataDir, 'admin-token'), 'utf8').trim();
}

export async function startShellServer(options?: { dataDir?: string }): Promise<ShellServer> {
  const dataDir = options?.dataDir ?? mkdtempSync(path.join(tmpdir(), 'nc-shell-'));
  const ownsDir = options?.dataDir === undefined;
  let port = await freePort();
  let running = await listen(dataDir, port);
  let stopped = false;
  const server: ShellServer = {
    baseUrl: `http://127.0.0.1:${port}`,
    adminToken: readToken(dataDir),
    dataDir,
    restPrefix: REST_PREFIX,
    async restart() {
      await running.close();
      port = await freePort();
      running = await listen(dataDir, port);
      server.baseUrl = `http://127.0.0.1:${port}`;
      stopped = false;
    },
    async stop() {
      if (!stopped) {
        stopped = true;
        await running.close();
      }
      if (ownsDir) rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return server;
}
