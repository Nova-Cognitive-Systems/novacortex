import http from 'node:http';
import { URL } from 'node:url';

type StoredChunk = { noteId: string; chunkIndex: number; text: string; namespace: string };

const pendingEmbedding = new Set<string>();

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

/** Chunk-level ranking (duplicate note ids allowed), matching real vector search pages. */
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

export async function createFakeBenchmarkServer() {
  const store: StoredChunk[] = [];
  const token = 'test-token';

  const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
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

    const isEmbedGen =
      req.method === 'POST' &&
      (pathname === '/memories/embeddings/generate' || pathname === '/api/v1/memories/embeddings/generate');
    if (isEmbedGen) {
      pendingEmbedding.clear();
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    const isMemories =
      req.method === 'POST' && (pathname === '/memories' || pathname === '/api/v1/memories');
    if (isMemories) {
      const body = JSON.parse(await readBody(req));
      const noteId = body.tags?.find((t: string) => t.startsWith('note:'))?.slice(5) || 'unknown';
      const chunkIndex = body.metadata?.chunkIndex ?? 0;
      const namespace = body.namespace;
      pendingEmbedding.add(namespace);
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
      });
      if (body.embedding?.length) {
        pendingEmbedding.delete(namespace);
      }
      res.writeHead(201, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ id: { id: `mem-${store.length}` } }));
      return;
    }

    const isSearch =
      req.method === 'POST' && (pathname === '/search' || pathname === '/api/v1/search');
    if (isSearch) {
      const body = JSON.parse(await readBody(req));
      const t0 = Date.now();
      const hits = rankChunkHits(store, body.namespace, body.query, body.limit ?? 5);
      const mode = pendingEmbedding.has(body.namespace) ? 'substring' : 'fixture-lexical';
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

  const legacyServer = http.createServer((req, res) => void handler(req, res));
  const shellServer = http.createServer((req, res) => void handler(req, res));

  await Promise.all([
    new Promise<void>((r) => legacyServer.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => shellServer.listen(0, '127.0.0.1', () => r())),
  ]);

  const legacyPort = (legacyServer.address() as { port: number }).port;
  const shellPort = (shellServer.address() as { port: number }).port;

  return {
    legacyBaseUrl: `http://127.0.0.1:${legacyPort}`,
    /** Shell base URL without a hard-coded API prefix (C-02). */
    shellBaseUrl: `http://127.0.0.1:${shellPort}`,
    shellBaseUrlPrefixed: `http://127.0.0.1:${shellPort}/api/v1`,
    getStore: () => store,
    async close() {
      await Promise.all([
        new Promise<void>((r) => legacyServer.close(() => r())),
        new Promise<void>((r) => shellServer.close(() => r())),
      ]);
    },
  };
}