/**
 * Stand-in for the REST API of a v1.3.2 instance, as far as the migration
 * reads it: `GET /namespaces`, `GET /stats` and
 * `GET /memories/export/:namespace/pmf`, each behind a bearer token.
 * The routes sit at the root, v1.3.2 had no REST prefix.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sealPmf } from './build-legacy-fixture.mjs';

export interface LegacyDocument {
  memories: Array<{ memoryType: string }>;
  relations: unknown[];
}

export interface LegacyStub {
  url: string;
  /** Synthetic value the stub accepts as bearer token. */
  token: string;
  /** Method and path of every request, in order. */
  requests: string[];
  /** Requests that came without the accepted token. */
  rejected: number;
  /**
   * Set by a test to answer something else than the documents say. It gets
   * the path, how often that path was asked so far (1 for the first time) and
   * the regular body. `undefined` keeps the regular answer.
   */
  answer?: (pathname: string, nth: number, body: any) => { status?: number; body: unknown } | undefined;
  close(): Promise<void>;
}

export async function startLegacyStub(documents: Record<string, LegacyDocument>): Promise<LegacyStub> {
  const stub: LegacyStub = {
    url: '',
    token: ['synthetic', 'legacy', 'source', 'token'].join('-'),
    requests: [],
    rejected: 0,
    close: async () => {},
  };
  const asked = new Map<string, number>();
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://legacy.invalid');
    const send = (status: number, body: unknown): void => {
      let reply: { status?: number; body: unknown } | undefined;
      if (status === 200) {
        asked.set(pathname, (asked.get(pathname) ?? 0) + 1);
        reply = stub.answer?.(pathname, asked.get(pathname)!, body);
      }
      res.writeHead(reply?.status ?? status, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply ? reply.body : body));
    };
    stub.requests.push(`${req.method} ${pathname}`);
    if (req.headers.authorization !== `Bearer ${stub.token}`) {
      stub.rejected += 1;
      send(401, { error: 'unauthorized', message: 'Invalid or missing token' });
      return;
    }
    if (req.method !== 'GET') {
      send(405, { error: 'method_not_allowed' });
      return;
    }
    if (pathname === '/namespaces') {
      // v1.3.2 always lists `default`, also when it holds no memory.
      const names = [...new Set(['default', ...Object.keys(documents)])].sort();
      send(200, { data: names, count: names.length, limit: 3, remaining: 0, tier: 'unregistered', upgrade: null });
      return;
    }
    if (pathname === '/stats') {
      const byNamespace: Record<string, number> = {};
      const byType: Record<string, number> = {};
      for (const [name, document] of Object.entries(documents)) {
        byNamespace[name] = document.memories.length;
        for (const memory of document.memories) byType[memory.memoryType] = (byType[memory.memoryType] ?? 0) + 1;
      }
      const total = Object.values(byNamespace).reduce((sum, count) => sum + count, 0);
      send(200, { total, byNamespace, byType, recentActivity: { created: 0, updated: 0 } });
      return;
    }
    const match = pathname.match(/^\/memories\/export\/([^/]+)\/pmf$/);
    if (match) {
      const namespace = decodeURIComponent(match[1]!);
      send(200, documents[namespace] ?? sealPmf(namespace, [], []));
      return;
    }
    send(404, { error: 'not_found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  stub.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stub.close = () => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return stub;
}
