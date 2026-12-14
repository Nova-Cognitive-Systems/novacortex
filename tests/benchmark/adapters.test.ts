import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createLegacyAdapter, parseSearchHits } from '../../scripts/benchmark/adapters/legacy.mjs';
import { createShellAdapter } from '../../scripts/benchmark/adapters/shell.mjs';
import { runVault } from '../../scripts/benchmark/vault/run.mjs';

const SEARCH_BODY = {
  data: [
    { score: 0.9, memory: { content: 'BODY_MARKER_c44d', metadata: { tags: ['note:n01'] } } },
    { score: 0.4, memory: { content: 'distractor', metadata: { tags: ['note:n02'] } } },
  ],
};

const EXPECTED_HITS = [
  { noteId: 'n01', score: 0.9 },
  { noteId: 'n02', score: 0.4 },
];

interface Seen {
  method: string;
  url: string;
  body: { content?: string; tags?: string[]; namespace?: string; query?: string };
  authorization: string | undefined;
}

async function withServer(
  onRequest: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: Seen['body'] = {};
    if (raw) body = JSON.parse(raw) as Seen['body'];
    seen.push({
      method: req.method ?? '',
      url: req.url ?? '',
      body,
      authorization: req.headers.authorization,
    });
    (req as IncomingMessage & { jsonBody?: Seen['body'] }).jsonBody = body;
    onRequest(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function serveFixture(req: IncomingMessage, res: ServerResponse) {
  if (req.method === 'POST' && (req.url === '/memories' || req.url === '/api/v1/memories')) {
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end('{}');
    return;
  }
  if (req.method === 'POST' && (req.url === '/search' || req.url === '/api/v1/search')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(SEARCH_BODY));
    return;
  }
  res.writeHead(404);
  res.end();
}

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));

describe('search scores', () => {
  it('drops a hit that has no numeric score instead of storing 0', () => {
    expect(parseSearchHits({
      data: [
        { memory: { metadata: { tags: ['note:n01'] } } },
        { score: 0.4, memory: { metadata: { tags: ['note:n02'] } } },
      ],
    })).toEqual([{ noteId: 'n02', score: 0.4 }]);
  });
});

describe('target adapters', () => {
  it('both adapters return the same result format for the same fixture', async () => {
    const server = await withServer(serveFixture);
    try {
      const legacy = createLegacyAdapter({ baseUrl: server.url, token: 'tok', namespace: 'ns' });
      const shell = createShellAdapter({
        baseUrl: `${server.url}/api/v1`,
        token: 'tok',
        namespace: 'ns',
      });
      const legacyHits = await legacy.search('synthetic query', 10);
      const shellHits = await shell.search('synthetic query', 10);
      expect(legacyHits).toEqual(EXPECTED_HITS);
      expect(shellHits).toEqual(legacyHits);
      expect(JSON.stringify(legacyHits)).not.toContain('BODY_MARKER_c44d');
      expect(JSON.stringify(shellHits)).not.toContain('BODY_MARKER_c44d');
    } finally {
      await server.close();
    }
  });

  it('the legacy adapter needs no shell', async () => {
    const src = readFileSync(fileURLToPath(new URL('../../scripts/benchmark/adapters/legacy.mjs', import.meta.url)), 'utf8');
    expect(src).not.toContain('packages/shell');
    expect(src).not.toContain('adapters/shell');
    expect(src).not.toContain('shell.mjs');

    const server = await withServer(serveFixture);
    try {
      const legacy = createLegacyAdapter({ baseUrl: server.url, token: 'tok', namespace: 'fixture' });
      await legacy.ingest([{ noteId: 'n01', chunkId: 'n01#0', text: 'synthetic chunk' }]);
      const hits = await legacy.search('synthetic query', 5);
      expect(hits).toEqual(EXPECTED_HITS);
      const ingest = server.seen.find((row) => row.url === '/memories');
      expect(ingest?.method).toBe('POST');
      expect(ingest?.authorization).toBe('Bearer tok');
      expect(ingest?.body.namespace).toBe('fixture');
      expect(ingest?.body.tags).toContain('note:n01');
      expect(ingest?.body.content).toBe('synthetic chunk');
      expect(server.seen.some((row) => row.url.startsWith('/api/v1'))).toBe(false);
    } finally {
      await server.close();
    }
  });

  it('the shell adapter uses the given base URL and does not invent a prefix', async () => {
    const shellSrc = readFileSync(
      fileURLToPath(new URL('../../scripts/benchmark/adapters/shell.mjs', import.meta.url)),
      'utf8',
    );
    expect(shellSrc).not.toContain('/api/v1');

    const server = await withServer(serveFixture);
    try {
      const prefixed = createShellAdapter({
        baseUrl: `${server.url}/api/v1`,
        token: 'tok',
        namespace: 'ns',
      });
      await prefixed.search('synthetic query', 5);
      expect(server.seen.at(-1)?.url).toBe('/api/v1/search');

      const bare = createShellAdapter({ baseUrl: server.url, token: 'tok', namespace: 'ns' });
      await bare.search('synthetic query', 5);
      expect(server.seen.at(-1)?.url).toBe('/search');
    } finally {
      await server.close();
    }
  });

  it('reads NOVACORTEX_URL and NOVACORTEX_TOKEN when arguments are omitted', async () => {
    const server = await withServer(serveFixture);
    const previousUrl = process.env['NOVACORTEX_URL'];
    const previousToken = process.env['NOVACORTEX_TOKEN'];
    process.env['NOVACORTEX_URL'] = server.url;
    process.env['NOVACORTEX_TOKEN'] = 'env-token';
    try {
      const legacy = createLegacyAdapter({ namespace: 'ns' });
      await legacy.search('synthetic query', 5);
      expect(server.seen.at(-1)?.authorization).toBe('Bearer env-token');
      expect(server.seen.at(-1)?.url).toBe('/search');
    } finally {
      if (previousUrl === undefined) delete process.env['NOVACORTEX_URL'];
      else process.env['NOVACORTEX_URL'] = previousUrl;
      if (previousToken === undefined) delete process.env['NOVACORTEX_TOKEN'];
      else process.env['NOVACORTEX_TOKEN'] = previousToken;
      await server.close();
    }
  });

  it('replaces the namespace before each ingest so a second run does not duplicate chunks', async () => {
    const server = await withServer((req, res) => {
      res.writeHead(req.method === 'DELETE' ? 200 : 201, { 'content-type': 'application/json' });
      res.end(req.method === 'DELETE' ? JSON.stringify({ memoriesDeleted: 0 }) : '{}');
    });
    try {
      const legacy = createLegacyAdapter({ baseUrl: server.url, token: 'tok', namespace: 'fixture' });
      const chunk = { noteId: 'n01', chunkId: 'n01#0', text: 'alpha' };
      await legacy.ingest([chunk]);
      await legacy.ingest([chunk]);
      expect(server.seen.map((row) => `${row.method} ${row.url}`)).toEqual([
        'DELETE /namespaces/fixture',
        'POST /memories',
        'DELETE /namespaces/fixture',
        'POST /memories',
      ]);
    } finally {
      await server.close();
    }
  });

  it('repeats DELETE until a namespace of more than 1000 memories reports empty', async () => {
    const page = 1000;
    let remaining = 1001;
    const counts: number[] = [];
    const server = await withServer((req, res) => {
      if (req.method === 'DELETE') {
        const deleted = Math.min(page, remaining);
        remaining -= deleted;
        counts.push(deleted);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ memoriesDeleted: deleted }));
        return;
      }
      res.writeHead(201);
      res.end('{}');
    });
    try {
      const legacy = createLegacyAdapter({ baseUrl: server.url, token: 'tok', namespace: 'fixture' });
      await legacy.ingest([{ noteId: 'n01', chunkId: 'n01#0', text: 'alpha' }]);
      expect(counts).toEqual([1000, 1, 0]);
      expect(remaining).toBe(0);
      const postAt = server.seen.findIndex((row) => row.method === 'POST');
      expect(postAt).toBe(counts.length);
    } finally {
      await server.close();
    }
  });

  it('throws and does not ingest when DELETE never reports an empty namespace', async () => {
    const server = await withServer((req, res) => {
      if (req.method === 'DELETE') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ memoriesDeleted: 1000 }));
        return;
      }
      res.writeHead(201);
      res.end('{}');
    });
    try {
      const shell = createShellAdapter({ baseUrl: server.url, token: 'tok', namespace: 'fixture' });
      await expect(shell.ingest([{ noteId: 'n01', chunkId: 'n01#0', text: 'alpha' }])).rejects.toThrow(/empty/);
      expect(server.seen.some((row) => row.method === 'POST')).toBe(false);
    } finally {
      await server.close();
    }
  });

  it('waits until search mode is semantic and returns that mode', async () => {
    let searches = 0;
    const server = await withServer((req, res) => {
      if (req.url === '/search') {
        searches += 1;
        const ready = searches >= 2;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(ready
          ? { data: [{ score: 0.8, memory: { metadata: { tags: ['note:n01'] } } }], count: 1, mode: 'semantic' }
          : { data: [{ memory: { metadata: { tags: ['note:n09'] } } }], count: 1, mode: 'text' }));
        return;
      }
      res.writeHead(200);
      res.end('{}');
    });
    try {
      const legacy = createLegacyAdapter({ baseUrl: server.url, token: 'tok', namespace: 'fixture' });
      const ready = await legacy.waitForSemantic({ attempts: 4, delayMs: 0 });
      expect(ready.mode).toBe('semantic');
      expect(ready.hits).toEqual([{ noteId: 'n01', score: 0.8 }]);
      expect(searches).toBeGreaterThan(1);
    } finally {
      await server.close();
    }
  });

  it('accepts hybrid as an embedding-backed mode', async () => {
    const server = await withServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        data: [{ score: 0.7, memory: { metadata: { tags: ['note:n01'] } } }],
        count: 1,
        mode: 'hybrid',
      }));
    });
    try {
      const shell = createShellAdapter({ baseUrl: server.url, token: 'tok', namespace: 'fixture' });
      const ready = await shell.waitForSemantic({ attempts: 2, delayMs: 0 });
      expect(ready.mode).toBe('hybrid');
    } finally {
      await server.close();
    }
  });

  it('throws when search stays on the text fallback', async () => {
    const server = await withServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        data: [{ memory: { metadata: { tags: ['note:n01'] } } }],
        count: 1,
        mode: 'text',
      }));
    });
    try {
      const legacy = createLegacyAdapter({ baseUrl: server.url, token: 'tok', namespace: 'fixture' });
      await expect(legacy.waitForSemantic({ attempts: 2, delayMs: 0 })).rejects.toThrow(/text/);
    } finally {
      await server.close();
    }
  });

  it('keeps waiting when semantic hits do not cover the ingested chunks', async () => {
    const server = await withServer((req, res) => {
      const tags = (req as IncomingMessage & { jsonBody?: Seen['body'] }).jsonBody?.tags ?? [];
      res.writeHead(200, { 'content-type': 'application/json' });
      if (tags.includes('chunk:n01#0')) {
        res.end(JSON.stringify({ data: [], count: 0, mode: 'semantic' }));
        return;
      }
      res.end(JSON.stringify({
        data: [{ score: 0.5, memory: { metadata: { tags: ['note:n99'] } } }],
        count: 1,
        mode: 'semantic',
      }));
    });
    try {
      const legacy = createLegacyAdapter({ baseUrl: server.url, token: 'tok', namespace: 'fixture' });
      await expect(legacy.waitForSemantic({
        attempts: 2,
        delayMs: 0,
        chunks: [{ noteId: 'n01', chunkId: 'n01#0' }],
      })).rejects.toThrow(/scored/);
    } finally {
      await server.close();
    }
  });

  it('does not treat an empty semantic response as a finished index', async () => {
    const server = await withServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [], count: 0, mode: 'semantic' }));
    });
    try {
      const legacy = createLegacyAdapter({ baseUrl: server.url, token: 'tok', namespace: 'fixture' });
      await expect(legacy.waitForSemantic({ attempts: 2, delayMs: 0 })).rejects.toThrow(/semantic/);
    } finally {
      await server.close();
    }
  });

  it('reads the embedding model and dimension from server health at the origin', async () => {
    const server = await withServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        search: { embeddings: { status: 'ok', model: 'text-embedding-3-small', dimension: 1536 } },
      }));
    });
    try {
      const shell = createShellAdapter({
        baseUrl: `${server.url}/api/v1`,
        token: 'tok',
        namespace: 'fixture',
      });
      await expect(shell.embeddingProfile()).resolves.toEqual({
        model: 'text-embedding-3-small',
        dim: 1536,
      });
      expect(server.seen.map((row) => row.url)).toEqual(['/health']);
    } finally {
      await server.close();
    }
  });

  it('refuses an embedding profile the server has not marked ready', async () => {
    const server = await withServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        search: { embeddings: { status: 'disabled', model: 'text-embedding-3-small' } },
      }));
    });
    try {
      const legacy = createLegacyAdapter({ baseUrl: server.url, token: 'tok', namespace: 'fixture' });
      await expect(legacy.embeddingProfile()).rejects.toThrow(/embedding/);
    } finally {
      await server.close();
    }
  });
});

describe('remote vault run', () => {
  const remoteOptions = {
    questionsPath: join(fixtures, 'questions.json'),
    vaultPath: join(fixtures, 'vault'),
    manifestPath: join(fixtures, 'manifest.json'),
    namespace: 'fixture',
    tier: 'mini' as const,
    target: 'legacy' as const,
  };

  it('records the model, dimension and search mode the server reports', async () => {
    let searches = 0;
    const server = await withServer((req, res) => {
      if (req.url === '/search') {
        searches += 1;
        const tags = (req as IncomingMessage & { jsonBody?: Seen['body'] }).jsonBody?.tags ?? [];
        const chunkTag = tags.find((tag) => tag.startsWith('chunk:'));
        res.writeHead(200, { 'content-type': 'application/json' });
        if (chunkTag) {
          const noteId = chunkTag.slice('chunk:'.length).split('#')[0];
          res.end(JSON.stringify({
            data: [{ score: 0.9, memory: { metadata: { tags: [`note:${noteId}`, chunkTag] } } }],
            count: 1,
            mode: 'semantic',
          }));
          return;
        }
        const ready = searches > 1;
        res.end(JSON.stringify(ready
          ? { data: [{ score: 0.9, memory: { metadata: { tags: ['note:n01'] } } }], count: 1, mode: 'semantic' }
          : { data: [], count: 0, mode: 'text' }));
        return;
      }
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          search: { embeddings: { status: 'ok', model: 'text-embedding-3-small', dimension: 1536 } },
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(req.method === 'DELETE' ? JSON.stringify({ memoriesDeleted: 0 }) : '{}');
    });
    try {
      const result = await runVault({
        ...remoteOptions,
        baseUrl: server.url,
        token: 'tok',
        embedWait: { attempts: 4, delayMs: 0 },
      });
      expect(result.embedding).toEqual({ model: 'text-embedding-3-small', dim: 1536, mode: 'semantic' });
    } finally {
      await server.close();
    }
  });

  it('throws and writes no file when the server stays on text fallback', async () => {
    const out = join(mkdtempSync(join(tmpdir(), 'vault-text-')), 'out.json');
    const server = await withServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.method === 'DELETE') {
        res.end(JSON.stringify({ memoriesDeleted: 0 }));
        return;
      }
      res.end(JSON.stringify({
        data: [{ memory: { metadata: { tags: ['note:n01'] } } }],
        count: 1,
        mode: 'text',
      }));
    });
    try {
      await expect(runVault({
        ...remoteOptions,
        baseUrl: server.url,
        token: 'tok',
        out,
        embedWait: { attempts: 2, delayMs: 0 },
      })).rejects.toThrow(/text/);
      expect(() => readFileSync(out, 'utf8')).toThrow();
    } finally {
      await server.close();
    }
  });
});
