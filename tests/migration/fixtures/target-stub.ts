/**
 * Stand-in for a v2 target that accepts every import and then answers its
 * PMF export with whatever the test hands it. With it a test can put the
 * target into a state the real import never leaves behind and see whether
 * the command notices.
 *
 * A read of one memory by its id answers from `records`, in the form of the
 * v2 route. A test that sets `records` apart from `held` plays a target
 * whose export does not show what it stores.
 *
 * `startTargetProxy` stands in front of a real v2 server and changes only
 * the PMF exports that pass through it.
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
  /** What the target stores, per namespace, for a read by id. Without it, `held`. */
  records?: Record<string, unknown>;
  close(): Promise<void>;
}

type Row = Record<string, any>;

/** A memory of a PMF document as `GET /memories/:namespace/:id` of v2 answers it. */
function storedMemory(memory: Row, relations: Row[]): Row {
  return {
    id: { id: memory['id'], namespace: memory['namespace'] },
    content: memory['content'],
    contentHash: memory['contentHash'],
    memoryType: memory['memoryType'],
    createdAt: memory['created'],
    accessedAt: memory['accessed'],
    version: memory['version'],
    ...(memory['invalidated'] ? { invalidatedAt: memory['invalidated'] } : {}),
    metadata: memory['metadata'],
    relations: relations.map((relation) => ({
      id: relation['id'],
      fromMemory: { id: relation['from'], namespace: relation['fromNs'] },
      toMemory: { id: relation['to'], namespace: relation['toNs'] },
      relationType: relation['type'],
      strength: relation['strength'],
      bidirectional: relation['bidirectional'],
      metadata: relation['metadata'] ?? {},
      createdAt: relation['created'],
    })),
  };
}

function readById(records: Record<string, unknown>, namespace: string, id: string, withRelations: boolean): Row | undefined {
  const documents = Object.values(records) as Row[];
  const memory = ((records[namespace] as Row | undefined)?.['memories'] as Row[] | undefined)?.find((candidate) => candidate['id'] === id);
  if (!memory) return undefined;
  const touching = new Map<string, Row>();
  for (const document of documents) {
    for (const relation of document['relations'] as Row[]) {
      const isEnd = (relation['from'] === id && relation['fromNs'] === namespace) || (relation['to'] === id && relation['toNs'] === namespace);
      if (isEnd) touching.set(relation['id'], relation);
    }
  }
  return storedMemory(memory, withRelations ? [...touching.values()] : []);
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
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://target.invalid');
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
      const item = pathname.match(/^\/memories\/([^/]+)\/([^/]+)$/);
      if (req.method === 'GET' && item) {
        const found = readById(stub.records ?? stub.held, decodeURIComponent(item[1]!), decodeURIComponent(item[2]!), searchParams.get('includeRelations') === 'true');
        if (found) send(200, found);
        else send(404, { error: 'Memory not found' });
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

export interface TargetProxy {
  url: string;
  /** Method and path of every request, in order. */
  requests: string[];
  close(): Promise<void>;
}

/**
 * Passes every request on to a v2 server and hands each PMF export to
 * `change` on the way back. Everything else the command reads is the answer
 * of the real server.
 */
export async function startTargetProxy(upstream: () => string, change: (document: any) => unknown): Promise<TargetProxy> {
  const proxy: TargetProxy = { url: '', requests: [], close: async () => {} };
  const server = createServer((req, res) => {
    const { pathname, search } = new URL(req.url ?? '/', 'http://target.invalid');
    proxy.requests.push(`${req.method} ${pathname}`);
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      void (async () => {
        const headers: Record<string, string> = {};
        for (const name of ['authorization', 'content-type', 'accept']) {
          const value = req.headers[name];
          if (typeof value === 'string') headers[name] = value;
        }
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const reply = await fetch(`${upstream()}${pathname}${search}`, { method: req.method, headers, body });
        let text = await reply.text();
        if (req.method === 'GET' && reply.status === 200 && /^\/memories\/export\/[^/]+\/pmf$/.test(pathname)) {
          text = JSON.stringify(change(JSON.parse(text)));
        }
        res.writeHead(reply.status, { 'Content-Type': reply.headers.get('content-type') ?? 'application/json' }).end(text);
      })().catch((error: unknown) => {
        res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'bad_gateway', message: String(error) }));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  proxy.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  proxy.close = () => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return proxy;
}
