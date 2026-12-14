import http from 'node:http';
import { URL } from 'node:url';

type StoredChunk = { noteId: string; chunkIndex: number; text: string; namespace: string };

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

function rankChunks(store: StoredChunk[], namespace: string, query: string, limit: number) {
  const scoped = store.filter((c) => c.namespace === namespace);
  const scored = scoped
    .map((c) => ({ noteId: c.noteId, score: scoreQuery(query, c.text) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.noteId.localeCompare(b.noteId);
    });
  const seen = new Set<string>();
  const ranked: string[] = [];
  for (const row of scored) {
    if (seen.has(row.noteId)) continue;
    seen.add(row.noteId);
    ranked.push(row.noteId);
    if (ranked.length >= limit) break;
  }
  return ranked;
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
    if (!authOk(req, token)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    const pathname = url.pathname;

    const isMemories =
      req.method === 'POST' && (pathname === '/memories' || pathname === '/api/v1/memories');
    if (isMemories) {
      const body = JSON.parse(await readBody(req));
      const noteId = body.tags?.find((t: string) => t.startsWith('note:'))?.slice(5) || 'unknown';
      const chunkIndex = body.metadata?.chunkIndex ?? 0;
      const namespace = body.namespace;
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
      res.writeHead(201, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ id: { id: `mem-${store.length}` } }));
      return;
    }

    const isSearch =
      req.method === 'POST' && (pathname === '/search' || pathname === '/api/v1/search');
    if (isSearch) {
      const body = JSON.parse(await readBody(req));
      const t0 = Date.now();
      const rankedNoteIds = rankChunks(store, body.namespace, body.query, body.limit ?? 5);
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(
        JSON.stringify({
          data: rankedNoteIds.map((noteId, i) => ({
            score: rankedNoteIds.length - i,
            memory: { content: '[redacted]', metadata: { tags: [`note:${noteId}`] } },
          })),
          count: rankedNoteIds.length,
          mode: 'fixture-lexical',
          latencyMs: Date.now() - t0,
        })
      );
      return;
    }

    res.writeHead(404);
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
    shellBaseUrl: `http://127.0.0.1:${shellPort}/api/v1`,
    async close() {
      await Promise.all([
        new Promise<void>((r) => legacyServer.close(() => r())),
        new Promise<void>((r) => shellServer.close(() => r())),
      ]);
    },
  };
}