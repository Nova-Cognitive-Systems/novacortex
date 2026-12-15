/**
 * A dimension change at start enqueues a reindex job. The sink is in memory
 * and idempotent by key. The schema file keeps the probed dimension.
 */
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  InMemoryJobSink,
  openDimensionSchema,
  reconcileEmbeddingDimension,
  reportEmbeddingDimension,
} from '../../packages/shell/src/embeddings/probe.js';

const MODEL_ID = 'Xenova/multilingual-e5-small';

describe('embedding dimension probe', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('enqueues a reindex job when the model dimension changes', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-dim-'));
    dirs.push(dir);
    const schema = openDimensionSchema(dir);
    schema.write({ modelId: 'previous-model', dimension: 8, reindexKey: null });
    const jobs = new InMemoryJobSink();
    const lines: string[] = [];
    const input = {
      modelId: MODEL_ID,
      probe: async () => ({ status: 'ok' as const, dimension: 32 }),
      schema,
      jobs,
      log: (line: string) => lines.push(line),
    };

    const first = await reconcileEmbeddingDimension(input);
    expect(first.status).toBe('ok');
    if (first.status !== 'ok') return;
    expect(first.dimension).toBe(32);
    expect(first.reindex).toEqual({ created: true });

    const stored = openDimensionSchema(dir).read();
    expect(stored).toEqual({
      modelId: MODEL_ID,
      dimension: 32,
      reindexKey: `${MODEL_ID}:32`,
    });
    expect(jobs.list()).toEqual([
      {
        kind: 'reindex',
        key: `${MODEL_ID}:32`,
        payload: {
          modelId: MODEL_ID,
          dimension: 32,
          previousModelId: 'previous-model',
          previousDimension: 8,
        },
      },
    ]);
    expect(lines.join('\n')).toContain('8');
    expect(lines.join('\n')).toContain('32');

    const second = await reconcileEmbeddingDimension(input);
    expect(second.status).toBe('ok');
    if (second.status !== 'ok') return;
    expect(second.reindex).toEqual({ created: false });
    expect(jobs.list()).toHaveLength(1);
  });
});

describe('remote embedding probe', () => {
  const dirs: string[] = [];
  const servers: Server[] = [];

  afterEach(async () => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
      server.close(() => resolve());
    })));
  });

  async function stub(): Promise<{ url: string; requests: { authorization?: string; body: string }[] }> {
    const requests: { authorization?: string; body: string }[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        requests.push({
          authorization: request.headers.authorization,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3], index: 0 }] }));
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    return { url: `http://127.0.0.1:${port}/v1`, requests };
  }

  it('does not send OPENAI_API_KEY to a custom embedding URL', async () => {
    const { url, requests } = await stub();
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-emb-auth-'));
    dirs.push(dir);
    const previousKey = process.env['OPENAI_API_KEY'];
    const previousModel = process.env['EMBEDDING_MODEL'];
    process.env['OPENAI_API_KEY'] = 'sk-legacy-value';
    process.env['EMBEDDING_MODEL'] = 'builtin:local';
    const lines: string[] = [];
    try {
      await reportEmbeddingDimension({
        dataDir: dir,
        model: 'builtin:local',
        embeddingUrl: url,
        log: (line) => lines.push(line),
      });
    } finally {
      if (previousKey === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = previousKey;
      if (previousModel === undefined) delete process.env['EMBEDDING_MODEL'];
      else process.env['EMBEDDING_MODEL'] = previousModel;
    }
    expect(requests).toEqual([]);
    expect(lines.join('\n')).toContain('embedding probe disabled');
  });

  it('stores the remote model id that the endpoint receives', async () => {
    const { url, requests } = await stub();
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-emb-model-'));
    dirs.push(dir);
    const previousKey = process.env['OPENAI_API_KEY'];
    const previousModel = process.env['EMBEDDING_MODEL'];
    process.env['OPENAI_API_KEY'] = 'sk-legacy-value';
    process.env['EMBEDDING_MODEL'] = 'builtin:local';
    try {
      await reportEmbeddingDimension({
        dataDir: dir,
        model: 'builtin:local',
        embeddingUrl: url,
        embeddingApiKey: 'sk-explicit-value',
        log: () => {},
      });
    } finally {
      if (previousKey === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = previousKey;
      if (previousModel === undefined) delete process.env['EMBEDDING_MODEL'];
      else process.env['EMBEDDING_MODEL'] = previousModel;
    }
    expect(requests).toHaveLength(1);
    expect(requests[0]?.authorization).toBe('Bearer sk-explicit-value');
    const body = JSON.parse(requests[0]?.body ?? '{}') as { model?: string };
    expect(body.model).toBe('text-embedding-3-small');
    const stored = JSON.parse(readFileSync(path.join(dir, 'embedding-schema.json'), 'utf8')) as { modelId?: string };
    expect(stored.modelId).toBe('text-embedding-3-small');
  });

  it('does not log credentials carried by the embedding URL', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-emb-secret-'));
    dirs.push(dir);
    const password = 'dummy-pass-7k2m';
    const user = 'dummy-user-7k2m';
    const querySecret = 'query-secret-7k2m';
    const lines: string[] = [];
    await reportEmbeddingDimension({
      dataDir: dir,
      model: 'text-embedding-3-small',
      embeddingUrl: `http://${user}:${password}@127.0.0.1:9/v1?api_key=${querySecret}`,
      embeddingApiKey: 'sk-explicit-value',
      log: (line) => lines.push(line),
    });
    const text = lines.join('\n');
    expect(text).toContain('embedding probe unreachable');
    expect(text).not.toContain(password);
    expect(text).not.toContain(user);
    expect(text).not.toContain(querySecret);
    expect(text).not.toContain('sk-explicit-value');
  });

  it('does not log an embedding key that contains a line break', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-emb-key-'));
    dirs.push(dir);
    const lineA = 'dummy-key-line-a';
    const lineB = 'dummy-key-line-b';
    const lines: string[] = [];
    const logs: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logs.push(args.map((part) => String(part)).join(' '));
    };
    try {
      await reportEmbeddingDimension({
        dataDir: dir,
        model: 'm',
        embeddingUrl: 'http://127.0.0.1:9/v1',
        embeddingApiKey: `${lineA}\n${lineB}`,
        log: (line) => lines.push(line),
      });
    } finally {
      console.error = original;
    }
    const text = `${lines.join('\n')}\n${logs.join('\n')}`;
    expect(text).toContain('embedding probe unreachable');
    expect(text).not.toContain(lineA);
    expect(text).not.toContain(lineB);
  });
});
