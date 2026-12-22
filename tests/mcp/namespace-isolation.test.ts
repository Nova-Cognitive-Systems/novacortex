/**
 * Namespace isolation over MCP (C-21). With a token bound to namespace A no
 * reading tool ever answers with a hit, an id, a relation or a version from
 * namespace B, and no writing tool changes B. The same holds for an unbound
 * token that calls `/mcp/A/`.
 *
 * The embedder is on, and B holds the nearest neighbours of every query, so a
 * search that forgets the namespace would return B first.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  STUB_DIMENSION,
  callTool,
  mcpRequest,
  startEmbeddingStub,
  type EmbeddingStub,
  type ToolReply,
} from '../helpers/mcp.js';
import { createMemory, mintToken, restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const A = 'iso_alpha';
const B = 'iso_beta';
const QUERY = 'feline napping couch';

let stub: EmbeddingStub;
let server: ShellServer;
let rest: RestClient;
let reader: string;
let writer: string;
const ids = {
  a1: '', a2: '', a3: '', b1: '', b2: '', b3: '',
  relationA: '', relationB: '', crossRelation: '', crossSupersedes: '',
};

async function relate(from: [string, string], to: [string, string], relationType = 'related_to'): Promise<string> {
  const reply = await rest('POST', '/memories/relations', {
    body: {
      fromNamespace: from[0],
      fromMemoryId: from[1],
      toNamespace: to[0],
      toMemoryId: to[1],
      relationType,
    },
  });
  expect(reply.status).toBe(201);
  return reply.body.id as string;
}

/** Nothing of namespace B may appear in an answer to a caller confined to A. */
function expectNothingOfB(reply: ToolReply, label: string): void {
  expect(reply.text, label).not.toContain(B);
  expect(reply.text, label).not.toContain('beta hidden');
  for (const id of [ids.b1, ids.b2, ids.b3, ids.relationB, ids.crossRelation, ids.crossSupersedes]) {
    if (id) expect(reply.text, label).not.toContain(id);
  }
}

function expectForbidden(reply: ToolReply, label: string): void {
  expect(reply.isError, label).toBe(true);
  expect(reply.data.code, label).toBe('forbidden_namespace');
  expect(typeof reply.data.message, label).toBe('string');
  expect(typeof reply.data.hint, label).toBe('string');
  expectNothingOfB(reply, label);
}

function expectNotFound(reply: ToolReply, label: string): void {
  expect(reply.isError, label).toBe(true);
  expect(reply.data.code, label).toBe('not_found');
  expectNothingOfB(reply, label);
}

async function count(namespace: string): Promise<number> {
  const reply = await rest('GET', `/memories?namespace=${namespace}&limit=100&includeInvalidated=true`);
  expect(reply.status).toBe(200);
  return reply.body.count as number;
}

async function contentOf(namespace: string, id: string): Promise<string> {
  const reply = await rest('GET', `/memories/${namespace}/${id}`);
  expect(reply.status).toBe(200);
  return reply.body.content as string;
}

beforeAll(async () => {
  stub = await startEmbeddingStub();
  server = await startShellServer({
    license: 'enterprise',
    env: { EMBEDDING_URL: stub.url, EMBEDDING_API_KEY: stub.apiKey },
  });
  rest = restClient(server);
  ids.a1 = await createMemory(rest, A, 'alpha visible fact one: ships in the harbour');
  ids.a2 = await createMemory(rest, A, 'alpha visible fact two: the payment deadline');
  ids.a3 = await createMemory(rest, A, 'alpha visible fact three: an old invoice');
  ids.b1 = await createMemory(rest, B, 'beta hidden fact one: the cat sleeps on the sofa');
  ids.b2 = await createMemory(rest, B, 'beta hidden fact two: a kitten dozing on the settee');
  ids.b3 = await createMemory(rest, B, 'beta hidden fact three: the new invoice');
  ids.relationA = await relate([A, ids.a1], [A, ids.a2]);
  ids.relationB = await relate([B, ids.b1], [B, ids.b2]);
  await relate([B, ids.b2], [B, ids.b1], 'supersedes');
  reader = await mintToken('admin-readonly', { namespaceClaim: A });
  writer = await mintToken('admin-full', { namespaceClaim: A });
});

afterAll(async () => {
  await server?.stop();
  await stub?.close();
});

describe('a token bound to namespace A', () => {
  it('searches only its own namespace', async () => {
    const named = await callTool(server, { token: reader }, 'memory_search', { query: QUERY, namespace: B });
    const open = await callTool(server, { token: reader }, 'memory_search', { query: QUERY, limit: 50 });
    const words = await callTool(server, { token: reader }, 'memory_search', { query: 'beta hidden fact', limit: 50 });
    const history = await callTool(server, { token: reader }, 'memory_search', {
      query: QUERY, limit: 50, includeInvalidated: true, explain: true,
    });
    const admin = await callTool(server, {}, 'memory_search', { query: QUERY, namespace: B });

    expectForbidden(named, 'search in B');
    for (const [label, reply] of [['open', open], ['words', words], ['history', history]] as const) {
      expect(reply.isError, label).toBe(false);
      expect(['dense', 'hybrid'], label).toContain(reply.data.mode);
      expect(reply.data.count, label).toBeGreaterThan(0);
      expect(reply.data.memories.every((memory: { namespace: string }) => memory.namespace === A), label).toBe(true);
      expectNothingOfB(reply, `search ${label}`);
    }
    // The control: B holds the best hits, and a caller that may read B gets them.
    expect(admin.isError).toBe(false);
    expect(admin.data.memories[0].namespace).toBe(B);
    expect(admin.text).toContain(ids.b1);
    expect(admin.text).toContain(ids.b2);
  });

  it('cannot search with a vector in B', async () => {
    const vector = Array.from({ length: STUB_DIMENSION }, (_, index) => (index < 3 ? 1 : 0));
    const named = await callTool(server, { token: reader }, 'memory_search', {
      query: QUERY, embedding: vector, namespace: B,
    });
    const open = await callTool(server, { token: reader }, 'memory_search', { query: QUERY, embedding: vector, limit: 50 });

    expectForbidden(named, 'vector search in B');
    expect(open.isError).toBe(false);
    expectNothingOfB(open, 'vector search');
  });

  it('cannot recall a memory of B, by id or by suffix', async () => {
    const named = await callTool(server, { token: reader }, 'memory_recall', { id: ids.b1, namespace: B });
    const byId = await callTool(server, { token: reader }, 'memory_recall', { id: ids.b1, includeRelations: true });
    const bySuffix = await callTool(server, { token: reader }, 'memory_recall', { id: ids.b1.slice(-8) });
    const own = await callTool(server, { token: reader }, 'memory_recall', { id: ids.a1, includeRelations: true });
    const admin = await callTool(server, {}, 'memory_recall', { id: ids.b1.slice(-8), namespace: B });

    expectForbidden(named, 'recall in B');
    expectNotFound(byId, 'recall of a B id');
    expectNotFound(bySuffix, 'recall of a B suffix');
    expect(own.isError).toBe(false);
    expect(own.data.id).toBe(ids.a1);
    expect(own.text).toContain(ids.relationA);
    expectNothingOfB(own, 'own recall');
    expect(admin.isError).toBe(false);
    expect(admin.data.id).toBe(ids.b1);
  });

  it('cannot resolve the current version of a memory of B', async () => {
    const named = await callTool(server, { token: reader }, 'memory_current', { id: ids.b1, namespace: B });
    const byId = await callTool(server, { token: reader }, 'memory_current', { id: ids.b1 });
    const own = await callTool(server, { token: reader }, 'memory_current', { id: ids.a1 });
    const admin = await callTool(server, {}, 'memory_current', { id: ids.b1, namespace: B });

    expectForbidden(named, 'current in B');
    expectNotFound(byId, 'current of a B id');
    expect(own.isError).toBe(false);
    expect(own.data.current.id).toBe(ids.a1);
    expectNothingOfB(own, 'own current');
    expect(admin.data.current.id).toBe(ids.b2);
  });

  it('exports only its own namespace', async () => {
    const named = await callTool(server, { token: reader }, 'memory_export', { namespace: B });
    const own = await callTool(server, { token: reader }, 'memory_export', {});

    expectForbidden(named, 'export of B');
    expect(own.isError).toBe(false);
    expect(own.data.namespace).toBe(A);
    expect(own.data.memoriesCount).toBe(3);
    expect(own.text).toContain('alpha visible fact one');
    expectNothingOfB(own, 'own export');
  });

  it('loads status and wake-up context only from its own namespace', async () => {
    for (const tool of ['memory_status', 'memory_wakeup']) {
      expectForbidden(await callTool(server, { token: reader }, tool, { namespace: B }), `${tool} in B`);
    }
    const status = await callTool(server, { token: reader }, 'memory_status', { topN: 50 });
    const wakeup = await callTool(server, { token: reader }, 'memory_wakeup', { query: QUERY });
    const index = await callTool(server, { token: reader }, 'memory_wakeup', { query: 'beta hidden fact', depth: 'index' });
    const admin = await callTool(server, {}, 'memory_wakeup', { namespace: B, query: QUERY });

    expect(status.isError).toBe(false);
    expect(status.data.namespace).toBe(A);
    expect(status.data.l1Context.memoriesLoaded).toBe(3);
    expectNothingOfB(status, 'status');
    expect(wakeup.isError).toBe(false);
    expect(wakeup.data.totalLoaded).toBe(3);
    expectNothingOfB(wakeup, 'wake-up');
    expect(index.isError).toBe(false);
    expect(index.data.indexed).toBe(3);
    expectNothingOfB(index, 'wake-up index');
    expect(admin.text).toContain(ids.b1);
  });

  it('gets nothing of B from the session tools', async () => {
    const started = await callTool(server, { token: writer }, 'session_start', { namespace: B, contextQuery: QUERY });
    const ended = await callTool(server, { token: writer }, 'session_end', { sessionId: 'iso-session', archiveNamespace: B });
    expectForbidden(started, 'session_start in B');
    expectForbidden(ended, 'session_end into B');

    const calls: Array<[string, Record<string, unknown>]> = [
      ['session_start', { sessionId: 'iso-session', contextQuery: QUERY, contextLimit: 50 }],
      ['session_add_turn', { sessionId: 'iso-session', role: 'user', content: QUERY }],
      ['session_get_context', { sessionId: 'iso-session', query: QUERY, limit: 50 }],
      ['session_get_context', { sessionId: ids.b1, query: 'beta hidden fact', limit: 50 }],
      ['session_end', { sessionId: 'iso-session' }],
    ];
    for (const [tool, args] of calls) {
      const reply = await callTool(server, { token: writer }, tool, args);
      expect(reply.status, tool).toBe(200);
      expectNothingOfB(reply, tool);
    }
    expect(await count(B)).toBe(3);
  });

  it('cannot write into B or change a memory of B', async () => {
    const stored = await callTool(server, { token: writer }, 'memory_store', {
      content: 'alpha tries to write here', memoryType: 'semantic', namespace: B,
    });
    const updated = await callTool(server, { token: writer }, 'memory_update', {
      id: ids.b1, namespace: B, content: 'overwritten',
    });
    const updatedById = await callTool(server, { token: writer }, 'memory_update', { id: ids.b1, content: 'overwritten' });
    const forgotten = await callTool(server, { token: writer }, 'memory_forget', { id: ids.b1, namespace: B });
    const forgottenById = await callTool(server, { token: writer }, 'memory_forget', { id: ids.b1 });
    const forgottenBySuffix = await callTool(server, { token: writer }, 'memory_forget', { id: ids.b1.slice(-8) });
    const related = await callTool(server, { token: writer }, 'memory_relate', {
      fromId: ids.a1, toId: ids.b1, toNamespace: B, relationType: 'supersedes',
    });
    const relatedById = await callTool(server, { token: writer }, 'memory_relate', {
      fromId: ids.a1, toId: ids.b1, relationType: 'supersedes',
    });
    const ingested = await callTool(server, { token: writer }, 'memory_ingest', {
      messages: [{ role: 'user', content: 'alpha tries to ingest here' }], namespace: B,
    });

    expectForbidden(stored, 'store in B');
    expectForbidden(updated, 'update in B');
    expectNotFound(updatedById, 'update of a B id');
    expectForbidden(forgotten, 'forget in B');
    expect(forgottenById.data.deleted, 'forget of a B id').not.toBe(true);
    expectNothingOfB(forgottenById, 'forget of a B id');
    expect(forgottenBySuffix.data.deleted, 'forget of a B suffix').not.toBe(true);
    expectNothingOfB(forgottenBySuffix, 'forget of a B suffix');
    expectForbidden(related, 'relate to B');
    expectNotFound(relatedById, 'relate to a B id');
    expectForbidden(ingested, 'ingest into B');

    expect(await count(B)).toBe(3);
    expect(await contentOf(B, ids.b1)).toBe('beta hidden fact one: the cat sleeps on the sofa');
    const b1 = await rest('GET', `/memories/${B}/${ids.b1}`);
    expect(b1.body.invalidatedAt ?? null).toBeNull();
  });

  it('stores into its own namespace when the call names none', async () => {
    const stored = await callTool(server, { token: writer }, 'memory_store', {
      content: 'alpha visible fact four: stored without a namespace', memoryType: 'semantic',
    });
    expect(stored.isError, stored.text).toBe(false);
    expect(stored.data.namespace).toBe(A);
    expect(await count(A)).toBe(4);
    expect(await count('default')).toBe(0);
    const removed = await callTool(server, { token: writer }, 'memory_forget', { id: stored.data.id });
    expect(removed.data.deleted).toBe(true);
  });

  it('is refused on the path of another namespace', async () => {
    const reply = await mcpRequest(server, { token: reader, namespace: B }, {
      method: 'tools/call',
      params: { name: 'memory_search', arguments: { query: QUERY } },
    });
    expect(reply.status).toBe(403);
    expect(reply.text).toContain('forbidden_namespace');
    expect(reply.text).not.toContain('beta hidden');
    expect(reply.text).not.toContain(ids.b1);

    const own = await callTool(server, { token: reader, namespace: A }, 'memory_search', { query: QUERY, limit: 50 });
    expect(own.isError).toBe(false);
    expectNothingOfB(own, 'search on the own path');
  });
});

describe('relations that cross from A into B', () => {
  beforeAll(async () => {
    ids.crossRelation = await relate([A, ids.a2], [B, ids.b2]);
    ids.crossSupersedes = await relate([B, ids.b3], [A, ids.a3], 'supersedes');
  });

  it('are not shown to a token bound to A', async () => {
    const recalled = await callTool(server, { token: reader }, 'memory_recall', { id: ids.a2, includeRelations: true });
    const current = await callTool(server, { token: reader }, 'memory_current', { id: ids.a3 });
    const exported = await callTool(server, { token: reader }, 'memory_export', {});
    const searched = await callTool(server, { token: reader }, 'memory_search', { query: 'payment deadline', limit: 50 });
    const wakeup = await callTool(server, { token: reader }, 'memory_wakeup', { query: 'payment deadline' });
    const admin = await callTool(server, {}, 'memory_current', { id: ids.a3, namespace: A });

    expect(recalled.isError).toBe(false);
    expect(recalled.text).toContain(ids.relationA);
    expectNothingOfB(recalled, 'recall with a relation into B');
    // A chain or an export that leaves A is not shown in part.
    expectForbidden(current, 'current with a successor in B');
    expectForbidden(exported, 'export with a relation into B');
    expect(searched.isError).toBe(false);
    expectNothingOfB(searched, 'search next to a relation into B');
    expect(wakeup.isError).toBe(false);
    expectNothingOfB(wakeup, 'wake-up next to a relation into B');
    expect(admin.data.current.id).toBe(ids.b3);
  });
});

describe('an unbound token on /mcp/A/', () => {
  it('is confined to A for reads and writes', async () => {
    const onA = { namespace: A };
    const searched = await callTool(server, onA, 'memory_search', { query: QUERY, limit: 50 });
    const named = await callTool(server, onA, 'memory_search', { query: QUERY, namespace: B });
    const recalled = await callTool(server, onA, 'memory_recall', { id: ids.b1 });
    const status = await callTool(server, onA, 'memory_status', {});
    const stored = await callTool(server, onA, 'memory_store', {
      content: 'written on the path of A', memoryType: 'semantic', namespace: B,
    });
    const session = await callTool(server, onA, 'session_start', { namespace: B });

    expect(searched.isError).toBe(false);
    expect(searched.data.count).toBeGreaterThan(0);
    expectNothingOfB(searched, 'search on /mcp/A/');
    expectForbidden(named, 'search in B on /mcp/A/');
    expectNotFound(recalled, 'recall of a B id on /mcp/A/');
    expect(status.data.namespace).toBe(A);
    expectNothingOfB(status, 'status on /mcp/A/');
    expectForbidden(stored, 'store in B on /mcp/A/');
    expectForbidden(session, 'session_start in B on /mcp/A/');
    expect(await count(B)).toBe(3);
  });

  it('reads B on /mcp/B/ and on /mcp', async () => {
    const onB = await callTool(server, { namespace: B }, 'memory_search', { query: QUERY });
    const open = await callTool(server, {}, 'memory_recall', { id: ids.b1, namespace: B });
    expect(onB.data.memories[0].namespace).toBe(B);
    expect(open.data.id).toBe(ids.b1);
  });

  it('searches every namespace on /mcp when the call names none, and only then', async () => {
    const vector = Array.from({ length: STUB_DIMENSION }, (_, index) => (index < 3 ? 1 : 0));
    const everywhere = await callTool(server, {}, 'memory_search', { query: QUERY, limit: 50 });
    const byVector = await callTool(server, {}, 'memory_search', { query: QUERY, embedding: vector, limit: 50 });
    const bound = await callTool(server, { token: reader }, 'memory_search', { query: QUERY, limit: 50 });
    const onPath = await callTool(server, { namespace: A }, 'memory_search', { query: QUERY, limit: 50 });

    for (const [label, reply] of [['text', everywhere], ['vector', byVector]] as const) {
      expect(reply.isError, label).toBe(false);
      const namespaces = new Set(reply.data.memories.map((memory: { namespace: string }) => memory.namespace));
      expect(namespaces.has(A), label).toBe(true);
      expect(namespaces.has(B), label).toBe(true);
    }
    // Vector scores compare across namespaces: B holds the nearest neighbours of the query.
    expect(byVector.data.memories[0].namespace).toBe(B);
    expect(['dense', 'hybrid']).toContain(everywhere.data.mode);
    expectNothingOfB(bound, 'bound search without a namespace');
    expectNothingOfB(onPath, 'search on /mcp/A/ without a namespace');
  });
});
