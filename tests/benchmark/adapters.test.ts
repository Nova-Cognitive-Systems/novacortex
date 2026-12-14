import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createLegacyAdapter } from '../../scripts/benchmark/adapters/legacy.mjs';
import { createShellAdapter } from '../../scripts/benchmark/adapters/shell.mjs';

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
  body: { content?: string; tags?: string[]; namespace?: string };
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
});
