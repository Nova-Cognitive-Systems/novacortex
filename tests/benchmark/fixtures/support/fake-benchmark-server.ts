import http from 'node:http';
import { URL } from 'node:url';

type StoredChunk = {
  noteId: string;
  chunkIndex: number;
  text: string;
  namespace: string;
  memoryId: string;
  embedded: boolean;
  embedding?: number[];
};

const embedBackfillRequested = new Set<string>();
const vectorPollCount = new Map<string, number>();

function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function scoreQuery(query: string, text: string): number {
  const q = new Set(tokenize(query));
  const t = tokenize(text);
  let score = 0;
  for (const w of t) {
    if (q.has(w)) score += 1;
  }
  return score;
}

function rankChunkHits(store: StoredChunk[], namespace: string, query: string, limit: number) {
  const scoped = store.filter((c) => c.namespace === namespace);
  return scoped
    .map((c) => ({
      noteId: c.noteId,
      chunkIndex: c.chunkIndex,
      score: scoreQuery(query, c.text),
    }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const n = a.noteId.localeCompare(b.noteId);
      if (n !== 0) return n;
      return a.chunkIndex - b.chunkIndex;
    })
    .slice(0, limit);
}

function namespaceSearchMode(store: StoredChunk[], namespace: string) {
  const scoped = store.filter((c) => c.namespace === namespace);
  if (scoped.length === 0) return 'substring';
  return scoped.every((c) => c.embedded) ? 'fixture-lexical' : 'substring';
}

function maybeAdvanceEmbedding(store: StoredChunk[], namespace: string, memoryId: string) {
  if (!embedBackfillRequested.has(namespace)) return;
  const polls = (vectorPollCount.get(namespace) ?? 0) + 1;
  vectorPollCount.set(namespace, polls);
  if (polls < 2) return;
  for (const c of store) {
    if (c.namespace === namespace && c.memoryId === memoryId) {
      c.embedded = true;
      c.embedding = c.embedding ?? [0.25, 0.5, 0.75];
    }
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

function authOk(req: http.IncomingMessage, token: string): boolean {
  const h = req.headers.authorization || '';
  return h === `Bearer ${token}`;
}

type RouteMode = 'legacy' | 'shell-root' | 'shell-prefixed';

function createHandler(store: StoredChunk[], token: string, routeMode: RouteMode) {
  const allowPath = (pathname: string, bare: string, prefixed: string) => {
    if (routeMode === 'legacy') return pathname === bare || pathname === prefixed;
    if (routeMode === 'shell-root') return pathname === bare;
    return pathname === prefixed;
  };

  return async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(
        JSON.stringify({
          search: { mode: 'semantic', embeddings: { model: 'fixture', dimension: 8, status: 'ok' } },
        })
      );
      return;
    }

    if (!authOk(req, token)) {
      res.writeHead(401, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    if (
      req.method === 'POST' &&
      allowPath(pathname, '/memories/embeddings/generate', '/api/v1/memories/embeddings/generate')
    ) {
      for (const c of store) embedBackfillRequested.add(c.namespace);
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ status: 'started' }));
      return;
    }

    const memGet = pathname.match(/^\/(?:api\/v1\/)?memories\/([^/]+)\/([^/]+)$/);
    if (req.method === 'GET' && memGet) {
      const bareOk = routeMode !== 'shell-prefixed' || pathname.startsWith('/api/v1/');
      const prefOk = routeMode !== 'shell-root';
      if ((pathname.startsWith('/api/v1/') && !prefOk) || (!pathname.startsWith('/api/v1/') && routeMode === 'shell-prefixed')) {
        res.writeHead(404, { Connection: 'close' });
        res.end();
        return;
      }
      if (!bareOk && !pathname.startsWith('/api/v1/')) {
        res.writeHead(404, { Connection: 'close' });
        res.end();
        return;
      }
      const namespace = decodeURIComponent(memGet[1]);
      const memoryId = decodeURIComponent(memGet[2]);
      maybeAdvanceEmbedding(store, namespace, memoryId);
      const row = store.find((c) => c.namespace === namespace && c.memoryId === memoryId);
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(
        JSON.stringify({
          embedding: row?.embedded ? row.embedding ?? [1] : undefined,
          metadata: { tags: row ? [`note:${row.noteId}`] : [] },
        })
      );
      return;
    }

    if (req.method === 'POST' && allowPath(pathname, '/memories', '/api/v1/memories')) {
      const body = JSON.parse(await readBody(req));
      const noteId = body.tags?.find((t: string) => t.startsWith('note:'))?.slice(5) || 'unknown';
      const chunkIndex = body.metadata?.chunkIndex ?? 0;
      const namespace = body.namespace;
      const memoryId = `mem-${store.length + 1}`;
      const embedded = Boolean(body.embedding?.length);
      for (let i = store.length - 1; i >= 0; i--) {
        const c = store[i];
        if (c.namespace === namespace && c.noteId === noteId && c.chunkIndex === chunkIndex) {
          store.splice(i, 1);
        }
      }
      store.push({
        noteId,
        chunkIndex,
        text: body.content,
        namespace,
        memoryId,
        embedded,
        embedding: embedded ? body.embedding : undefined,
      });
      res.writeHead(201, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ id: { id: memoryId } }));
      return;
    }

    if (req.method === 'POST' && allowPath(pathname, '/search', '/api/v1/search')) {
      const body = JSON.parse(await readBody(req));
      const t0 = Date.now();
      const hits = rankChunkHits(store, body.namespace, body.query, body.limit ?? 5);
      const mode = namespaceSearchMode(store, body.namespace);
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(
        JSON.stringify({
          data: hits.map((h, i) => ({
            score: hits.length - i,
            memory: {
              content: '[redacted]',
              metadata: { tags: [`note:${h.noteId}`, `chunk:${h.chunkIndex}`] },
            },
          })),
          count: hits.length,
          mode,
          latencyMs: Date.now() - t0,
        })
      );
      return;
    }

    res.writeHead(404, { Connection: 'close' });
    res.end();
  };
}

export async function createFakeBenchmarkServer() {
  const store: StoredChunk[] = [];
  const token = 'test-token';

  const legacyServer = http.createServer(createHandler(store, token, 'legacy'));
  const shellServer = http.createServer(createHandler(store, token, 'shell-root'));
  const shellPrefixedServer = http.createServer(createHandler(store, token, 'shell-prefixed'));

  await Promise.all([
    new Promise<void>((r) => legacyServer.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => shellServer.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => shellPrefixedServer.listen(0, '127.0.0.1', () => r())),
  ]);

  const legacyPort = (legacyServer.address() as { port: number }).port;
  const shellPort = (shellServer.address() as { port: number }).port;
  const shellPrefixedPort = (shellPrefixedServer.address() as { port: number }).port;

  return {
    legacyBaseUrl: `http://127.0.0.1:${legacyPort}`,
    shellBaseUrl: `http://127.0.0.1:${shellPort}`,
    shellBaseUrlPrefixed: `http://127.0.0.1:${shellPrefixedPort}/api/v1`,
    getStore: () => store,
    async close() {
      await Promise.all([
        new Promise<void>((r) => legacyServer.close(() => r())),
        new Promise<void>((r) => shellServer.close(() => r())),
        new Promise<void>((r) => shellPrefixedServer.close(() => r())),
      ]);
    },
  };
}