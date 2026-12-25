/**
 * Stand-in for a v2 target that accepts every import and then answers its
 * PMF export with whatever the test hands it. With it a test can put the
 * target into a state the real import never leaves behind and see whether
 * the command notices.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface TargetDocument {
  memories: unknown[];
  relations: unknown[];
}

export interface TargetStub {
  url: string;
  /** Synthetic value the stub accepts as bearer token. */
  token: string;
  /** Method and path of every request, in order. */
  requests: string[];
  /** What the export of a namespace answers. */
  held: Record<string, unknown>;
  close(): Promise<void>;
}

export async function startTargetStub(): Promise<TargetStub> {
  const stub: TargetStub = {
    url: '',
    token: ['synthetic', 'target', 'stub', 'token'].join('-'),
    requests: [],
    held: {},
    close: async () => {},
  };
  const server = createServer((req, res) => {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    };
    const { pathname } = new URL(req.url ?? '/', 'http://target.invalid');
    stub.requests.push(`${req.method} ${pathname}`);
    if (req.headers.authorization !== `Bearer ${stub.token}`) {
      send(401, { error: 'unauthorized', message: 'Invalid or missing token' });
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method === 'POST' && pathname === '/memories/import/legacy') {
        const document = JSON.parse(Buffer.concat(chunks).toString('utf8')) as TargetDocument;
        const memories = document.memories.length;
        const relations = document.relations.length;
        send(200, {
          memories: { total: memories, created: memories, unchanged: 0, diverged: 0 },
          relations: { total: relations, created: relations, unchanged: 0, deferred: 0, diverged: 0 },
        });
        return;
      }
      if (req.method === 'POST' && pathname === '/memories/embeddings/generate') {
        send(200, { status: 'started' });
        return;
      }
      const match = pathname.match(/^\/memories\/export\/([^/]+)\/pmf$/);
      if (req.method === 'GET' && match) {
        const document = stub.held[decodeURIComponent(match[1]!)];
        if (document) send(200, document);
        else send(404, { error: 'not_found' });
        return;
      }
      send(404, { error: 'not_found' });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  stub.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stub.close = () => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return stub;
}
