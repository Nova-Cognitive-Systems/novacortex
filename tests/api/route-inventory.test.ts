/**
 * Route inventory, driven by the OpenAPI document of v1.3.2 (C-17).
 * Every path and method that K.7 owns must answer in the shell with a
 * documented status and must be protected by a scope.
 *
 * The shell runs unregistered here. POST /admin/migrate allows three calls
 * per minute and address, and this file makes exactly three. No other call
 * in this file may use a route with a per-address limit. A call without a
 * token to a route behind the tier limiter is counted per address as well,
 * in the same counter. The tier limiter is therefore switched off for this
 * file with the documented API_RATE_LIMIT override; namespace-limit.test.ts
 * covers the tier limiter.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mintToken, restClient, type RestCall, type RestClient, type RestReply } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

interface Operation {
  key: string;
  method: string;
  path: string;
  statuses: number[];
  secured: boolean;
}

type Owner = 'K.7' | 'earlier ticket' | 'K.8' | 'not ported';

const EARLIER = [/^\/health$/, /^\/stats$/, /^\/setup\//, /^\/auth\//, /^\/tokens/, /^\/license/, /^\/federation/];
const LATER = [/^\/memories\/import\/chat$/, /^\/memories\/ingest/, /^\/processor/, /^\/knowledge/, /^\/agent\/knowledge/];
const DROPPED = [/^\/health\/qdrant$/];

function ownerOf(path: string): Owner {
  if (DROPPED.some((pattern) => pattern.test(path))) return 'not ported';
  if (EARLIER.some((pattern) => pattern.test(path))) return 'earlier ticket';
  if (LATER.some((pattern) => pattern.test(path))) return 'K.8';
  return 'K.7';
}

function operationsOf(document: { paths?: Record<string, Record<string, unknown>> }): Operation[] {
  const list: Operation[] = [];
  for (const [path, item] of Object.entries(document.paths ?? {})) {
    for (const [method, raw] of Object.entries(item)) {
      const operation = raw as { responses?: Record<string, unknown>; security?: unknown[] };
      list.push({
        key: `${method.toUpperCase()} ${path}`,
        method: method.toUpperCase(),
        path,
        statuses: Object.keys(operation.responses ?? {}).map(Number),
        secured: Array.isArray(operation.security) && operation.security.length > 0,
      });
    }
  }
  return list;
}

/**
 * The legacy API package is gone (K.15). Its document is kept as the list of
 * paths, methods, documented statuses and security requirements, written
 * from the v1.3.2 generator before the package was removed.
 */
const V132_DOCUMENT = fileURLToPath(new URL('../fixtures/openapi-v1.3.2-routes.json', import.meta.url));
const legacy = operationsOf(JSON.parse(readFileSync(V132_DOCUMENT, 'utf8')) as never);

interface Ids {
  namespace: string;
  memory: string;
  other: string;
  relation: string;
  bucket: string;
  vector: number[];
  exported: unknown;
  pmf: unknown;
}

interface Step {
  /** Scope the route requires. */
  scope: string;
  /** Status of a valid call with the admin token. */
  ok: number;
  /** Path with the parameters filled in. */
  at: (ids: Ids) => string;
  call?: (ids: Ids) => RestCall;
}

const NS = 'inventory';
const fill = (template: string, ids: Ids): string => template
  .replace('{namespace}', ids.namespace)
  .replace('{agentId}', 'inventory-agent')
  .replace('{name}', 'inventory_made');

/** Valid calls in an order in which each one finds what it needs. */
const PLAN: Record<string, Step> = {
  'POST /admin/migrate': { scope: 'admin:*', ok: 200, at: () => '/admin/migrate' },
  'POST /memories': {
    scope: 'memories:write',
    ok: 201,
    at: () => '/memories',
    call: () => ({ body: { content: 'inventory created fact', memoryType: 'semantic', namespace: NS } }),
  },
  'GET /memories': { scope: 'memories:read', ok: 200, at: () => `/memories?namespace=${NS}` },
  'GET /memories/{namespace}/{id}': {
    scope: 'memories:read', ok: 200, at: (ids) => `/memories/${ids.namespace}/${ids.memory}`,
  },
  'PATCH /memories/{namespace}/{id}': {
    scope: 'memories:write',
    ok: 200,
    at: (ids) => `/memories/${ids.namespace}/${ids.memory}`,
    call: () => ({ body: { salience: 7 } }),
  },
  'GET /memories/{namespace}/{id}/current': {
    scope: 'memories:read', ok: 200, at: (ids) => `/memories/${ids.namespace}/${ids.memory}/current`,
  },
  'GET /memories/{namespace}/{id}/similar': {
    scope: 'memories:read', ok: 200, at: (ids) => `/memories/${ids.namespace}/${ids.memory}/similar`,
  },
  'POST /memories/relations': {
    scope: 'memories:write',
    ok: 201,
    at: () => '/memories/relations',
    call: (ids) => ({
      body: {
        fromNamespace: ids.namespace,
        fromMemoryId: ids.other,
        toNamespace: ids.namespace,
        toMemoryId: ids.memory,
        relationType: 'supports',
      },
    }),
  },
  'GET /memories/{namespace}/{id}/relations': {
    scope: 'memories:read', ok: 200, at: (ids) => `/memories/${ids.namespace}/${ids.memory}/relations`,
  },
  'DELETE /memories/relations/{id}': {
    scope: 'memories:write', ok: 204, at: (ids) => `/memories/relations/${ids.relation}`,
  },
  'GET /memories/export/{namespace}': {
    scope: 'memories:read', ok: 200, at: (ids) => `/memories/export/${ids.namespace}`,
  },
  'GET /memories/export/{namespace}/pmf': {
    scope: 'memories:read', ok: 200, at: (ids) => `/memories/export/${ids.namespace}/pmf`,
  },
  'POST /memories/import': {
    scope: 'memories:write', ok: 200, at: () => '/memories/import', call: (ids) => ({ body: ids.exported }),
  },
  'POST /memories/import/pmf': {
    scope: 'memories:write', ok: 200, at: () => '/memories/import/pmf', call: (ids) => ({ body: ids.pmf }),
  },
  'POST /memories/deduplicate': {
    scope: 'memories:write',
    ok: 200,
    at: () => '/memories/deduplicate',
    call: () => ({ body: { namespace: NS, dryRun: true } }),
  },
  'POST /search': {
    scope: 'memories:read',
    ok: 200,
    at: () => '/search',
    call: () => ({ body: { query: 'inventory', namespace: NS } }),
  },
  'POST /memories/search': {
    scope: 'memories:read',
    ok: 200,
    at: () => '/memories/search',
    call: (ids) => ({ body: { vector: ids.vector, namespace: NS } }),
  },
  'DELETE /memories/{namespace}/{id}': {
    scope: 'memories:write', ok: 204, at: (ids) => `/memories/${ids.namespace}/${ids.other}`,
  },
  'GET /namespaces': { scope: 'namespaces:read', ok: 200, at: () => '/namespaces' },
  'POST /namespaces': {
    scope: 'namespaces:write',
    ok: 201,
    at: () => '/namespaces',
    call: () => ({ body: { name: 'inventory_made', description: 'made by the inventory' } }),
  },
  'DELETE /namespaces/{name}': {
    scope: 'namespaces:write', ok: 200, at: () => '/namespaces/inventory_made',
  },
  'GET /buckets': { scope: 'buckets:read', ok: 200, at: () => '/buckets' },
  'POST /buckets': {
    scope: 'buckets:write',
    ok: 201,
    at: () => '/buckets',
    call: () => ({ body: { name: 'Inventory made bucket', namespace: NS, agents: [] } }),
  },
  'GET /buckets/{id}': { scope: 'buckets:read', ok: 200, at: (ids) => `/buckets/${ids.bucket}` },
  'PATCH /buckets/{id}': {
    scope: 'buckets:write',
    ok: 200,
    at: (ids) => `/buckets/${ids.bucket}`,
    call: () => ({ body: { description: 'changed by the inventory' } }),
  },
  'POST /buckets/{id}/agents': {
    scope: 'buckets:write',
    ok: 200,
    at: (ids) => `/buckets/${ids.bucket}/agents`,
    call: () => ({ body: { agentId: 'inventory-agent' } }),
  },
  'DELETE /buckets/{id}/agents/{agentId}': {
    scope: 'buckets:write', ok: 200, at: (ids) => `/buckets/${ids.bucket}/agents/inventory-agent`,
  },
  // A call without a file is answered with the documented 400. Storing a
  // document needs the knowledge service, which K.8 ports.
  'POST /buckets/{id}/upload': {
    scope: 'buckets:write', ok: 400, at: (ids) => `/buckets/${ids.bucket}/upload`, call: () => ({ body: {} }),
  },
  'GET /buckets/{id}/history': {
    scope: 'buckets:read', ok: 200, at: (ids) => `/buckets/${ids.bucket}/history`,
  },
  'GET /buckets/{id}/documents': {
    scope: 'buckets:read', ok: 200, at: (ids) => `/buckets/${ids.bucket}/documents`,
  },
  'DELETE /buckets/{id}': { scope: 'buckets:write', ok: 200, at: (ids) => `/buckets/${ids.bucket}` },
  // Both answers are documented: 200 starts the run, 400 means no embedder is configured.
  'POST /memories/embeddings/generate': {
    scope: 'memories:write', ok: 200, at: () => '/memories/embeddings/generate',
  },
};

/** The owned operations of the v1.3.2 document, in the order of the plan. */
const owned = legacy
  .filter((operation) => ownerOf(operation.path) === 'K.7')
  .sort((a, b) => Object.keys(PLAN).indexOf(a.key) - Object.keys(PLAN).indexOf(b.key));

const READING = new Set(['POST /search', 'POST /memories/search']);
const isWrite = (operation: Operation): boolean => operation.method !== 'GET' && !READING.has(operation.key);

let server: ShellServer;
let rest: RestClient;
const savedRateLimit = process.env['API_RATE_LIMIT'];
const ids: Ids = {
  namespace: NS,
  memory: 'missing-memory',
  other: 'missing-other',
  relation: 'missing-relation',
  bucket: 'missing-bucket',
  vector: [0.1, 0.2, 0.3],
  exported: { formatVersion: '1.0', memories: [], relations: [], checksum: '' },
  pmf: { header: { magic: 'NCPMF' }, memories: [], relations: [] },
};

function send(operation: Operation, call: RestCall): Promise<RestReply> {
  const step = PLAN[operation.key]!;
  return rest(operation.method, fill(step.at(ids), ids), { ...(step.call?.(ids) ?? {}), ...call });
}

beforeAll(async () => {
  process.env['API_RATE_LIMIT'] = 'off';
  server = await startShellServer();
  rest = restClient(server);
});

afterAll(async () => {
  if (savedRateLimit === undefined) delete process.env['API_RATE_LIMIT'];
  else process.env['API_RATE_LIMIT'] = savedRateLimit;
  await server?.stop();
});

describe('route inventory of the v1.3.2 OpenAPI document', () => {
  it('assigns every documented operation to one owner and plans every owned one', () => {
    const counts: Record<Owner, number> = { 'K.7': 0, 'earlier ticket': 0, 'K.8': 0, 'not ported': 0 };
    for (const operation of legacy) counts[ownerOf(operation.path)] += 1;

    expect(legacy.length).toBe(72);
    expect(counts).toEqual({ 'K.7': 32, 'earlier ticket': 17, 'K.8': 22, 'not ported': 1 });
    expect(Object.keys(PLAN).sort()).toEqual(owned.map((operation) => operation.key).sort());
    for (const operation of owned) {
      expect(operation.secured, `${operation.key} is documented as protected`).toBe(true);
      expect(operation.statuses, `${operation.key} documents 401`).toContain(401);
      expect(operation.statuses, `${operation.key} documents its success status`).toContain(PLAN[operation.key]!.ok);
    }
  });

  it('answers 401 without a token on every owned operation', async () => {
    for (const operation of owned) {
      const reply = await send(operation, { token: null });
      expect(reply.status, operation.key).toBe(401);
      expect(reply.body.error, operation.key).toBe('missing_token');
    }
  });

  it('answers 403 with a token that lacks the scope on every owned operation', async () => {
    const outsider = await mintToken('knowledge-ingest');
    for (const operation of owned) {
      const reply = await send(operation, { token: outsider });
      expect(reply.status, operation.key).toBe(403);
      expect(reply.body.error, operation.key).toBe('insufficient_scope');
      expect(reply.body.required, operation.key).toContain(PLAN[operation.key]!.scope);
    }
  });

  it('answers every owned operation with its documented success status', async () => {
    const first = await rest('POST', '/memories', {
      body: { content: 'inventory first fact', memoryType: 'semantic', namespace: NS },
    });
    const second = await rest('POST', '/memories', {
      body: { content: 'inventory second fact', memoryType: 'semantic', namespace: NS },
    });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    ids.memory = first.body.id.id;
    ids.other = second.body.id.id;
    const stored = await rest('GET', `/memories/${NS}/${ids.memory}`);
    if (Array.isArray(stored.body.embedding) && stored.body.embedding.length > 0) {
      ids.vector = stored.body.embedding;
    } else {
      const seeded = await rest('POST', '/memories', {
        body: { content: 'inventory vector fact', memoryType: 'semantic', namespace: NS, embedding: ids.vector },
      });
      expect(seeded.status).toBe(201);
    }

    const answered: string[] = [];
    for (const operation of owned) {
      const key = operation.key;
      const reply = await send(operation, {});
      if (key === 'POST /memories/embeddings/generate') {
        expect([200, 400], key).toContain(reply.status);
      } else {
        expect(reply.status, `${key}: ${reply.text.slice(0, 200)}`).toBe(PLAN[key]!.ok);
      }
      expect(operation.statuses, key).toContain(reply.status);
      answered.push(key);
      if (key === 'POST /memories/relations') ids.relation = reply.body.id;
      if (key === 'GET /memories/export/{namespace}') ids.exported = reply.body;
      if (key === 'GET /memories/export/{namespace}/pmf') ids.pmf = reply.body;
      if (key === 'POST /buckets') ids.bucket = reply.body.bucket.id;
    }
    expect(answered.length).toBe(32);
  });

  it('answers the documented 404 for an unknown memory, relation or bucket', async () => {
    const missing: Array<[string, string, RestCall?]> = [
      ['GET', `/memories/${NS}/no-such-memory`],
      ['PATCH', `/memories/${NS}/no-such-memory`, { body: { salience: 3 } }],
      ['DELETE', `/memories/${NS}/no-such-memory`],
      ['GET', `/memories/${NS}/no-such-memory/current`],
      ['DELETE', '/memories/relations/no-such-relation'],
      ['GET', '/buckets/no-such-bucket'],
      ['DELETE', '/buckets/no-such-bucket'],
      ['POST', '/buckets/no-such-bucket/upload', { body: {} }],
      ['GET', '/buckets/no-such-bucket/history'],
      ['GET', '/buckets/no-such-bucket/documents'],
    ];
    for (const [method, path, call] of missing) {
      const reply = await rest(method, path, call);
      expect(reply.status, `${method} ${path}`).toBe(404);
      expect(typeof reply.body.error, `${method} ${path}`).toBe('string');
    }
  });

  it('refuses every writing operation for a read-only token', async () => {
    const reader = await mintToken('admin-readonly');
    const writes = owned.filter((operation) => isWrite(operation) && operation.key !== 'POST /admin/migrate');
    expect(writes.length).toBe(17);
    for (const operation of writes) {
      const reply = await send(operation, { token: reader });
      expect(reply.status, operation.key).toBe(403);
      expect(reply.body.error, operation.key).toBe('insufficient_scope');
    }
    const reads = owned.filter((operation) => !isWrite(operation));
    expect(reads.length).toBe(14);
    for (const operation of reads) {
      const reply = await send(operation, { token: reader });
      expect([200, 404], operation.key).toContain(reply.status);
    }
  });

  it('serves its own OpenAPI document in version 2.0.0 with every owned operation', async () => {
    const reply = await rest('GET', '/openapi.json', { token: null });
    expect(reply.status).toBe(200);
    expect(reply.body.info.version).toBe('2.0.0');
    expect(reply.body.components.securitySchemes.BearerAuth.scheme).toBe('bearer');
    const served = operationsOf(reply.body);
    const byKey = new Map(served.map((operation) => [operation.key, operation]));
    for (const operation of owned) {
      const ported = byKey.get(operation.key);
      expect(ported, `${operation.key} is in the shell document`).toBeDefined();
      expect(ported!.secured, `${operation.key} is protected in the shell document`).toBe(true);
      for (const status of operation.statuses) {
        expect(ported!.statuses, `${operation.key} keeps status ${status}`).toContain(status);
      }
    }
    for (const operation of served) {
      expect(ownerOf(operation.path), `${operation.key} is served by the shell`).not.toBe('not ported');
      expect(ownerOf(operation.path), `${operation.key} is served by the shell`).not.toBe('K.8');
    }
  });

  it('serves the interactive documentation next to the document', async () => {
    const response = await fetch(`${server.restUrl}/docs/`);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(html).toContain('NovaCortex API Docs');
  });
});
