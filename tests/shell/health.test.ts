import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../packages/shell/src/http/app.js';
import { startShell } from '../../packages/shell/src/main.js';

const dirs: string[] = [];
const servers: Server[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'nc-health-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function listen(app: ReturnType<typeof createApp>): Promise<{ server: Server; port: number }> {
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  return { server, port: address.port };
}

describe('GET /health', () => {
  it('returns only the status when no token is sent', async () => {
    const { port } = await listen(createApp());
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/application\/json/);
    expect(text).toBe('{"status":"healthy"}');
    expect(Object.keys(JSON.parse(text))).toEqual(['status']);
  });

  it('reserves /api/v1, /mcp and the UI slot without counters or namespace names', async () => {
    const { port } = await listen(createApp());
    for (const route of ['/api/v1', '/mcp', '/']) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`);
      const text = await response.text();
      expect(response.status).toBeLessThan(500);
      expect(text).not.toMatch(/namespace|totalMemories|counters|"stats"/i);
    }
  });

  it('serves health in serve mode and does not listen in worker mode', async () => {
    const dataDir = tempDir();
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
    const address = probe.address();
    if (!address || typeof address === 'string') throw new Error('missing port');
    const port = address.port;
    await new Promise<void>((resolve, reject) => {
      probe.close((error) => (error ? reject(error) : resolve()));
    });

    const env = {
      NOVACORTEX_DATA_DIR: dataDir,
      NOVACORTEX_PORT: String(port),
    };
    const worker = await startShell({ mode: 'worker', env, log: () => {} });
    await worker.close();
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();

    const lines: string[] = [];
    const serve = await startShell({ mode: 'serve', env, log: (line) => lines.push(line) });
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      expect(await response.text()).toBe('{"status":"healthy"}');
      expect(lines.join('\n')).not.toContain('namespace');
    } finally {
      await serve.close();
    }
  });

  it('reports unavailable when the local embedding worker cannot start', async () => {
    const dataDir = tempDir();
    const workerFile = path.join(dataDir, 'broken-worker.mjs');
    writeFileSync(workerFile, [
      "import { parentPort } from 'node:worker_threads';",
      'if (!parentPort) throw new Error(\'embedding worker failed: no parent\');',
      'throw new Error(\'embedding worker failed: forced\');',
      '',
    ].join('\n'));
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
    const address = probe.address();
    if (!address || typeof address === 'string') throw new Error('missing port');
    const port = address.port;
    await new Promise<void>((resolve, reject) => {
      probe.close((error) => (error ? reject(error) : resolve()));
    });
    const lines: string[] = [];
    const serve = await startShell({
      mode: 'serve',
      env: {
        NOVACORTEX_DATA_DIR: dataDir,
        NOVACORTEX_PORT: String(port),
      },
      log: (line) => lines.push(line),
      embeddingWorkerModule: workerFile,
    });
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      const text = await response.text();
      expect(response.status).toBe(503);
      expect(text).toBe('{"status":"unavailable"}');
      expect(text).not.toContain('healthy');
      expect(lines.join('\n')).not.toContain(workerFile);
    } finally {
      await serve.close();
    }
  });

  it('does not download a missing model unless NODE_ENV is production', async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response('no', { status: 500 });
    };
    try {
      const idle = await startShell({
        mode: 'worker',
        env: { NOVACORTEX_DATA_DIR: tempDir() },
        log: () => {},
      });
      await idle.close();
      expect(calls).toBe(0);
      const production = await startShell({
        mode: 'worker',
        env: { NOVACORTEX_DATA_DIR: tempDir(), NODE_ENV: 'production' },
        log: () => {},
      });
      await production.close();
      expect(calls).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('rejects an embedding key with a line break and does not log it', async () => {
    const lineA = 'dummy-key-line-a';
    const lineB = 'dummy-key-line-b';
    const lines: string[] = [];
    await expect(startShell({
      mode: 'worker',
      env: {
        NOVACORTEX_DATA_DIR: tempDir(),
        EMBEDDING_URL: 'http://127.0.0.1:9/v1',
        EMBEDDING_MODEL: 'm',
        EMBEDDING_API_KEY: `${lineA}\n${lineB}`,
      },
      log: (line) => lines.push(line),
    })).rejects.toThrow(/not valid/);
    const text = lines.join('\n');
    expect(text).not.toContain(lineA);
    expect(text).not.toContain(lineB);
  });

  it('closes the server and exits 0 when asked to shut down', async () => {
    const main = await import('../../packages/shell/src/main.js');
    expect(typeof main.requestShutdown).toBe('function');
    let closed = false;
    let code: number | undefined;
    main.requestShutdown(async () => {
      closed = true;
    }, (value: number) => {
      code = value;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(true);
    expect(code).toBe(0);
  });
});
