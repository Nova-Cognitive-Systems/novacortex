/**
 * Namespace isolation over REST (C-21). A token bound to namespace A never
 * reads or changes data of namespace B through any route this ticket ports.
 * A token without a namespace is confined by its scopes only.
 *
 * POST /admin/migrate allows three calls per minute and address. The first
 * test makes the only call to it, before any other route with a per-address
 * limit is used.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildPmf,
  buildPortable,
  createMemory,
  mintToken,
  restClient,
  type RestClient,
  type RestReply,
} from '../helpers/rest.js';
import { seedIngestJobForTest } from '../../packages/shell/src/http/routes/ingest.js';
import { STUB_DIMENSION, startEmbeddingStub, type EmbeddingStub } from '../helpers/mcp.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const A = 'iso_alpha';
const B = 'iso_beta';
const VECTOR = [0.9, 0.1, 0.1];

let server: ShellServer;
let rest: RestClient;
let reader: string;
let writer: string;
const ids = { a1: '', a2: '', aVector: '', b1: '', b2: '', bVector: '', relationA: '', relationB: '', bucketA: '', bucketB: '' };

async function seedVector(namespace: string, content: string): Promise<string> {
  const reply = await rest('POST', '/memories', {
    body: { content, memoryType: 'semantic', namespace, embedding: VECTOR },
  });
  expect(reply.status).toBe(201);
  return reply.body.id.id as string;
}

async function relate(from: [string, string], to: [string, string]): Promise<string> {
  const reply = await rest('POST', '/memories/relations', {
    body: {
      fromNamespace: from[0],
      fromMemoryId: from[1],
      toNamespace: to[0],
      toMemoryId: to[1],
      relationType: 'related_to',
    },
  });
  expect(reply.status).toBe(201);
  return reply.body.id as string;
}

async function bucket(name: string, namespace: string): Promise<string> {
  const reply = await rest('POST', '/buckets', { body: { name, namespace, agents: ['iso-agent'] } });
  expect(reply.status).toBe(201);
  return reply.body.bucket.id as string;
}

/** Nothing of namespace B may appear in an answer to a token bound to A. */
function expectNothingOfB(reply: RestReply, label: string): void {
  expect(reply.text, label).not.toContain(B);
  expect(reply.text, label).not.toContain('beta hidden');
  for (const id of [ids.b1, ids.b2, ids.bVector, ids.relationB, ids.bucketB]) {
    expect(reply.text, label).not.toContain(id);
  }
}

function expectForbidden(reply: RestReply, label: string): void {
  expect(reply.status, label).toBe(403);
  expect(reply.body.error, label).toBe('forbidden_namespace');
  expectNothingOfB(reply, label);
}

async function count(namespace: string): Promise<number> {
  const reply = await rest('GET', `/memories?namespace=${namespace}&limit=100&includeInvalidated=true`);
  expect(reply.status).toBe(200);
  return reply.body.count as number;
}

beforeAll(async () => {
  server = await startShellServer({ license: 'enterprise' });
  rest = restClient(server);
  ids.aVector = await seedVector(A, 'alpha visible vector fact');
  ids.bVector = await seedVector(B, 'beta hidden vector fact');
  ids.a1 = await createMemory(rest, A, 'alpha visible fact one');
  ids.a2 = await createMemory(rest, A, 'alpha visible fact two');
  ids.b1 = await createMemory(rest, B, 'beta hidden fact one');
  ids.b2 = await createMemory(rest, B, 'beta hidden fact two');
  ids.relationA = await relate([A, ids.a1], [A, ids.a2]);
  ids.relationB = await relate([B, ids.b1], [B, ids.b2]);
  ids.bucketA = await bucket('Isolation alpha bucket', A);
  ids.bucketB = await bucket('Isolation beta bucket', B);
  reader = await mintToken('admin-readonly', { namespaceClaim: A });
  writer = await mintToken('admin-full', { namespaceClaim: A });
});

afterAll(async () => {
  await server?.stop();
});

describe('a token bound to namespace A', () => {
  it('cannot run the instance-wide key migration', async () => {
    const reply = await rest('POST', '/admin/migrate', { token: writer });
    expectForbidden(reply, 'POST /admin/migrate');
  });

  it('lists only its own memories', async () => {
    const named = await rest('GET', `/memories?namespace=${B}`, { token: reader });
    const open = await rest('GET', '/memories?limit=100', { token: reader });
    const filtered = await rest('GET', '/memories?query=hidden', { token: reader });
    const admin = await rest('GET', '/memories?query=hidden');

    expectForbidden(named, 'list of B');
    expect(open.status).toBe(200);
    expect(open.body.count).toBe(3);
    expect(open.body.data.every((memory: { id: { namespace: string } }) => memory.id.namespace === A)).toBe(true);
    expectNothingOfB(open, 'list without a namespace');
    expect(filtered.status).toBe(200);
    expect(filtered.body.count).toBe(0);
    expect(admin.body.count).toBe(3);
  });

  it('cannot get a memory of B, its current version, its relations or its neighbours', async () => {
    expectForbidden(await rest('GET', `/memories/${B}/${ids.b1}`, { token: reader }), 'get');
    expectForbidden(await rest('GET', `/memories/${B}/${ids.b1}/current`, { token: reader }), 'current');
    expectForbidden(await rest('GET', `/memories/${B}/${ids.b1}/relations`, { token: reader }), 'relations');
    expectForbidden(await rest('GET', `/memories/${B}/${ids.bVector}/similar`, { token: reader }), 'similar');
    expectForbidden(
      await rest('GET', `/memories/${A}/${ids.aVector}/similar?targetNamespace=${B}`, { token: reader }),
      'similar with a target namespace',
    );

    const wrongNamespace = await rest('GET', `/memories/${A}/${ids.b1}`, { token: reader });
    const similar = await rest('GET', `/memories/${A}/${ids.aVector}/similar`, { token: reader });
    const adminSimilar = await rest('GET', `/memories/${A}/${ids.aVector}/similar?targetNamespace=${B}`);

    expect(wrongNamespace.status).toBe(404);
    expect(similar.status).toBe(200);
    expectNothingOfB(similar, 'similar in A');
    expect(adminSimilar.status).toBe(200);
    expect(adminSimilar.text).toContain(ids.bVector);
  });

  it('searches only its own namespace, by text and by vector', async () => {
    const namedText = await rest('POST', '/search', { token: reader, body: { query: 'hidden', namespace: B } });
    const namedVector = await rest('POST', '/memories/search', { token: reader, body: { vector: VECTOR, namespace: B } });
    const namedRootVector = await rest('POST', '/search', { token: reader, body: { vector: VECTOR, namespace: B } });
    const text = await rest('POST', '/search', { token: reader, body: { query: 'fact' } });
    const hidden = await rest('POST', '/search', { token: reader, body: { query: 'hidden' } });
    const vector = await rest('POST', '/memories/search', { token: reader, body: { vector: VECTOR } });
    const rootVector = await rest('POST', '/search', { token: reader, body: { vector: VECTOR } });
    const adminText = await rest('POST', '/search', { body: { query: 'hidden' } });
    const adminVector = await rest('POST', '/memories/search', { body: { vector: VECTOR } });

    expectForbidden(namedText, 'text search in B');
    expectForbidden(namedVector, 'vector search in B');
    expectForbidden(namedRootVector, 'root vector search in B');
    expect(text.status).toBe(200);
    expect(text.body.count).toBe(3);
    expectNothingOfB(text, 'text search');
    expect(hidden.status).toBe(200);
    expect(hidden.body.count).toBe(0);
    expect(vector.status).toBe(200);
    expect(vector.body.count).toBe(1);
    expect(vector.text).toContain(ids.aVector);
    expectNothingOfB(vector, 'vector search');
    expect(rootVector.status).toBe(200);
    expectNothingOfB(rootVector, 'root vector search');
    expect(adminText.body.count).toBe(3);
    expect(adminVector.text).toContain(ids.bVector);
  });

  it('exports only its own namespace', async () => {
    for (const suffix of ['', '/pmf', '/diff', '/stream']) {
      expectForbidden(await rest('GET', `/memories/export/${B}${suffix}`, { token: reader }), `export${suffix}`);
    }
    for (const suffix of ['', '/pmf', '/diff', '/stream']) {
      const own = await rest('GET', `/memories/export/${A}${suffix}`, { token: reader });
      expect(own.status, `own export${suffix}`).toBe(200);
      expect(own.text, `own export${suffix}`).toContain('alpha visible fact one');
      expectNothingOfB(own, `own export${suffix}`);
    }
  });

  it('sees only its own counters, namespace and buckets', async () => {
    const stats = await rest('GET', `/stats?namespace=${B}`, { token: reader });
    const health = await fetch(`${server.baseUrl}/health`, { headers: { Authorization: `Bearer ${reader}` } });
    const healthBody = await health.json() as { stats: { totalMemories: number } };
    const adminStats = await rest('GET', '/stats');
    const namespaces = await rest('GET', '/namespaces', { token: reader });
    const buckets = await rest('GET', '/buckets', { token: reader });
    const own = await rest('GET', `/buckets/${ids.bucketA}`, { token: reader });

    expect(stats.status).toBe(200);
    expect(stats.body.byNamespace).toEqual({ [A]: 3 });
    expect(stats.body.total).toBe(3);
    expect(healthBody.stats.totalMemories).toBe(3);
    expect(adminStats.body.total).toBe(6);
    expect(namespaces.status).toBe(200);
    expect(namespaces.body.data).toEqual([A]);
    expect(namespaces.body.count).toBe(1);
    expectNothingOfB(namespaces, 'namespaces');
    expect(buckets.status).toBe(200);
    expect(buckets.body.count).toBe(1);
    expect(buckets.body.buckets[0].id).toBe(ids.bucketA);
    expectNothingOfB(buckets, 'buckets');
    expect(own.status).toBe(200);
    expect(own.body.bucket.namespace).toBe(A);
    for (const suffix of ['', '/history', '/documents']) {
      expectForbidden(await rest('GET', `/buckets/${ids.bucketB}${suffix}`, { token: reader }), `bucket${suffix}`);
    }
  });

  it('writes into its own namespace when the request names none and never into B', async () => {
    const intoB = await rest('POST', '/memories', {
      token: writer,
      body: { content: 'smuggled fact', memoryType: 'semantic', namespace: B },
    });
    const unnamed = await rest('POST', '/memories', {
      token: writer,
      body: { content: 'alpha visible unnamed fact', memoryType: 'semantic' },
    });
    const patched = await rest('PATCH', `/memories/${B}/${ids.b1}`, { token: writer, body: { content: 'overwritten' } });
    const deleted = await rest('DELETE', `/memories/${B}/${ids.b1}`, { token: writer });
    const after = await rest('GET', `/memories/${B}/${ids.b1}`);

    expectForbidden(intoB, 'create in B');
    expect(unnamed.status).toBe(201);
    expect(unnamed.body.id.namespace).toBe(A);
    expectForbidden(patched, 'patch in B');
    expectForbidden(deleted, 'delete in B');
    expect(after.status).toBe(200);
    expect(after.body.content).toBe('beta hidden fact one');
    expect(await count(B)).toBe(3);
    expect(await count('default')).toBe(0);
  });

  it('cannot link to B or remove a relation that touches B', async () => {
    const cross = await rest('POST', '/memories/relations', {
      token: writer,
      body: { fromNamespace: A, fromMemoryId: ids.a1, toNamespace: B, toMemoryId: ids.b1, relationType: 'related_to' },
    });
    const foreign = await rest('POST', '/memories/relations', {
      token: writer,
      body: { fromNamespace: B, fromMemoryId: ids.b2, toNamespace: B, toMemoryId: ids.b1, relationType: 'related_to' },
    });
    const removed = await rest('DELETE', `/memories/relations/${ids.relationB}`, { token: writer });
    const still = await rest('GET', `/memories/${B}/${ids.b1}/relations`);

    expectForbidden(cross, 'relation from A to B');
    expectForbidden(foreign, 'relation inside B');
    expectForbidden(removed, 'delete of a relation in B');
    expect(still.status).toBe(200);
    expect(still.body.count).toBe(1);
    expect(still.body.data[0].id).toBe(ids.relationB);
  });

  it('cannot import into B, deduplicate B, or create and delete other namespaces', async () => {
    const seeds = [{ namespace: B, content: 'imported beta fact' }];
    const json = await rest('POST', '/memories/import', { token: writer, body: buildPortable(seeds) });
    const mixed = await rest('POST', '/memories/import', {
      token: writer,
      body: buildPortable([{ namespace: A, content: 'imported alpha fact' }, ...seeds]),
    });
    const pmfFile = await rest('POST', '/memories/import/pmf', { token: writer, body: buildPmf(seeds) });
    const pmfBody = await rest('POST', '/memories/import/pmf', {
      token: writer,
      body: { pmf: buildPmf([{ namespace: A, content: 'retargeted fact' }]), targetNamespace: B },
    });
    const pmfHeader = await rest('POST', '/memories/import/pmf', {
      token: writer,
      body: buildPmf([{ namespace: A, content: 'retargeted fact' }]),
      headers: { 'X-PMF-Target-Namespace': B },
    });
    const dedupB = await rest('POST', '/memories/deduplicate', { token: writer, body: { namespace: B, dryRun: true } });
    const dedupOwn = await rest('POST', '/memories/deduplicate', { token: writer, body: { dryRun: true } });
    const created = await rest('POST', '/namespaces', { token: writer, body: { name: 'iso_gamma' } });
    const dropped = await rest('DELETE', `/namespaces/${B}`, { token: writer });
    const generate = await rest('POST', '/memories/embeddings/generate', { token: writer });

    expectForbidden(json, 'JSON import into B');
    expectForbidden(mixed, 'JSON import into A and B');
    expectForbidden(pmfFile, 'PMF import of a file from B');
    expectForbidden(pmfBody, 'PMF import with a body target');
    expectForbidden(pmfHeader, 'PMF import with a header target');
    expectForbidden(dedupB, 'deduplicate B');
    expect(dedupOwn.status).toBe(200);
    expect(dedupOwn.body.memoriesChecked).toBe(await count(A));
    expectForbidden(created, 'create another namespace');
    expectForbidden(dropped, 'delete B');
    expect([200, 400]).toContain(generate.status);
    expect(await count(B)).toBe(3);
    expect(await count('iso_gamma')).toBe(0);
    const imported = await rest('GET', '/memories?query=imported');
    expect(imported.body.count).toBe(0);
  });

  it('manages only buckets of its own namespace', async () => {
    const intoB = await rest('POST', '/buckets', { token: writer, body: { name: 'Smuggled bucket', namespace: B } });
    const unnamed = await rest('POST', '/buckets', { token: writer, body: { name: 'Isolation unnamed bucket' } });
    const patched = await rest('PATCH', `/buckets/${ids.bucketB}`, { token: writer, body: { description: 'changed' } });
    const moved = await rest('PATCH', `/buckets/${ids.bucketA}`, { token: writer, body: { namespace: B } });
    const agentAdded = await rest('POST', `/buckets/${ids.bucketB}/agents`, { token: writer, body: { agentId: 'intruder' } });
    const agentRemoved = await rest('DELETE', `/buckets/${ids.bucketB}/agents/iso-agent`, { token: writer });
    const uploaded = await rest('POST', `/buckets/${ids.bucketB}/upload`, { token: writer, body: {} });
    const deleted = await rest('DELETE', `/buckets/${ids.bucketB}`, { token: writer });
    const after = await rest('GET', `/buckets/${ids.bucketB}`);
    const own = await rest('GET', `/buckets/${ids.bucketA}`);

    expectForbidden(intoB, 'create a bucket in B');
    expect(unnamed.status).toBe(201);
    expect(unnamed.body.bucket.namespace).toBe(A);
    expectForbidden(patched, 'patch a bucket of B');
    expectForbidden(moved, 'move a bucket to B');
    expectForbidden(agentAdded, 'add an agent to a bucket of B');
    expectForbidden(agentRemoved, 'remove an agent from a bucket of B');
    expectForbidden(uploaded, 'upload to a bucket of B');
    expectForbidden(deleted, 'delete a bucket of B');
    expect(after.status).toBe(200);
    expect(after.body.bucket.description).toBeUndefined();
    expect(after.body.bucket.agents).toEqual(['iso-agent']);
    expect(own.body.bucket.namespace).toBe(A);
  });

  it('does not see a relation into B in a search that includes relations', async () => {
    const crossVector = await relate([A, ids.aVector], [B, ids.bVector]);
    const crossText = await relate([B, ids.b2], [A, ids.a2]);
    try {
      const wide = { includeRelations: true, limit: 50 };
      const searches: Array<[string, RestReply]> = [
        ['vector search', await rest('POST', '/search', { token: reader, body: { vector: VECTOR, ...wide } })],
        ['vector search in A', await rest('POST', '/search', { token: reader, body: { vector: VECTOR, namespace: A, ...wide } })],
        ['text search', await rest('POST', '/search', { token: reader, body: { query: 'fact', ...wide } })],
        ['text search in A', await rest('POST', '/search', { token: reader, body: { query: 'fact', namespace: A, ...wide } })],
        ['memory vector search', await rest('POST', '/memories/search', { token: reader, body: { vector: VECTOR, ...wide } })],
      ];
      const adminVector = await rest('POST', '/search', { body: { vector: VECTOR, namespace: A, ...wide } });
      const adminText = await rest('POST', '/search', { body: { query: 'fact', namespace: A, ...wide } });

      for (const [label, reply] of searches) {
        expect(reply.status, label).toBe(200);
        expect(reply.body.count, label).toBeGreaterThan(0);
        expectNothingOfB(reply, label);
        expect(reply.text, label).not.toContain(crossVector);
        expect(reply.text, label).not.toContain(crossText);
      }
      // A relation inside A stays, and an unbound token still gets both ends.
      expect(searches[2]![1].text).toContain(ids.relationA);
      expect(searches[3]![1].text).toContain(ids.relationA);
      expect(adminVector.text).toContain(crossVector);
      expect(adminVector.text).toContain(ids.bVector);
      expect(adminText.text).toContain(crossText);
    } finally {
      // Later tests count the relations of these memories.
      for (const relation of [crossVector, crossText]) await rest('DELETE', `/memories/relations/${relation}`);
    }
  });

  it('cannot ingest into namespace B or read an ingest job there', async () => {
    const crossIngest = await rest('POST', '/memories/ingest', {
      token: writer,
      body: {
        namespace: B,
        messages: [{ role: 'user', content: 'beta hidden ingest' }],
        dryRun: true,
      },
    });
    expectForbidden(crossIngest, 'POST /memories/ingest into B');

    const jobInB = seedIngestJobForTest(B);
    const jobStatus = await rest('GET', `/memories/ingest/${jobInB}`, { token: reader });
    expectForbidden(jobStatus, 'GET ingest job in B');
  });

  it('cannot read or change knowledge documents in namespace B', async () => {
    const boundary = '----nc-iso-kb';
    const uploadBody = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="beta.txt"',
      'Content-Type: text/plain',
      '',
      'beta hidden knowledge',
      `--${boundary}`,
      'Content-Disposition: form-data; name="namespace"',
      '',
      B,
      `--${boundary}--`,
      '',
    ].join('\r\n');
    const uploaded = await rest('POST', '/knowledge/upload', {
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      raw: uploadBody,
    });
    expect(uploaded.status).toBe(200);
    const documentId = uploaded.body.document.id as string;

    const readDoc = await rest('GET', `/knowledge/${documentId}`, { token: reader });
    const grant = await rest('POST', `/knowledge/${documentId}/access`, {
      token: writer,
      body: { agentId: 'iso-agent', permissions: ['read'] },
    });
    const agents = await rest('GET', '/knowledge/agents/list', { token: reader });
    const del = await rest('DELETE', `/knowledge/${documentId}`, { token: writer });

    expectForbidden(readDoc, 'GET /knowledge/:id in B');
    expectForbidden(grant, 'grant access on doc in B');
    expectForbidden(del, 'delete doc in B');
    expect(agents.status).toBe(200);
    expect(agents.body.agents).not.toContain('iso-agent');
  });

  it('cannot manage instance-wide webhooks or processor routes', async () => {
    const hook = await rest('PUT', '/webhooks', {
      token: writer,
      body: { url: 'https://example.invalid/hook', events: ['memory.created'] },
    });
    const processorRun = await rest('POST', '/processor/run', {
      token: writer,
      body: { task: 'decay' },
    });
    expectForbidden(hook, 'PUT /webhooks');
    expectForbidden(processorRun, 'POST /processor/run');
  });

  it('does not see a relation that an unbound token drew from A to B', async () => {
    const crossReply = await rest('POST', '/memories/relations', {
      body: { fromNamespace: A, fromMemoryId: ids.a1, toNamespace: B, toMemoryId: ids.b1, relationType: 'supports' },
    });
    expect(crossReply.status).toBe(201);
    const cross = crossReply.body.id as string;

    const relations = await rest('GET', `/memories/${A}/${ids.a1}/relations`, { token: reader });
    const withRelations = await rest('GET', `/memories/${A}/${ids.a1}?includeRelations=true`, { token: reader });
    const listed = await rest('GET', '/memories?includeRelations=true&limit=100', { token: reader });
    const removed = await rest('DELETE', `/memories/relations/${cross}`, { token: writer });
    const adminRelations = await rest('GET', `/memories/${A}/${ids.a1}/relations`);

    expect(relations.status).toBe(200);
    expect(relations.body.count).toBe(1);
    expect(relations.body.data[0].id).toBe(ids.relationA);
    expectNothingOfB(relations, 'relations of a1');
    expect(withRelations.status).toBe(200);
    expect(withRelations.body.relations.map((relation: { id: string }) => relation.id)).toEqual([ids.relationA]);
    expectNothingOfB(withRelations, 'a1 with relations');
    expect(listed.status).toBe(200);
    expectNothingOfB(listed, 'list with relations');
    expectForbidden(removed, 'delete of a relation from A to B');
    expect(adminRelations.body.count).toBe(2);
    expect(adminRelations.text).toContain(cross);

    // The relation is part of the checksum of both export formats, so it cannot be left out.
    for (const suffix of ['', '/pmf']) {
      const refused = await rest('GET', `/memories/export/${A}${suffix}`, { token: reader });
      expectForbidden(refused, `own export${suffix} with a relation into B`);
    }
    for (const suffix of ['/diff', '/stream']) {
      const plain = await rest('GET', `/memories/export/${A}${suffix}`, { token: reader });
      expect(plain.status, `own export${suffix}`).toBe(200);
      expectNothingOfB(plain, `own export${suffix} with a relation into B`);
    }
    const adminExport = await rest('GET', `/memories/export/${A}`);
    expect(adminExport.status).toBe(200);
    expect(adminExport.text).toContain(cross);
  });
});

describe('a token without a namespace', () => {
  it('is confined by its scopes only', async () => {
    const unbound = await mintToken('admin-readonly');

    const inA = await rest('GET', `/memories/${A}/${ids.a1}`, { token: unbound });
    const inB = await rest('GET', `/memories/${B}/${ids.b1}`, { token: unbound });
    const namespaces = await rest('GET', '/namespaces', { token: unbound });
    const write = await rest('POST', '/memories', {
      token: unbound,
      body: { content: 'read-only attempt', memoryType: 'semantic', namespace: A },
    });

    expect(inA.status).toBe(200);
    expect(inB.status).toBe(200);
    expect(namespaces.body.data).toEqual(expect.arrayContaining([A, B]));
    expect(write.status).toBe(403);
    expect(write.body.error).toBe('insufficient_scope');
  });
});

/**
 * `expandRelations` (K.23) over `POST /search`, for a text `query` and for a
 * `vector`. The option applies to the ranked modes, so these cases run on a
 * second shell that has an embedder; the shell above has none. The stub gives
 * texts with the same words close vectors.
 */
describe('a search that expands over typed relations', () => {
  const HIT_TEXT = 'alpha visible fact: the cat sleeps on the sofa';
  const LINKED_TEXT = 'alpha visible fact: ships in the harbour';
  const QUERY = 'cat sleeps sofa';
  /** The vector the stub gives to the query: the first three axes. */
  const queryVector = Array.from({ length: STUB_DIMENSION }, (_, axis) => (axis < 3 ? 1 / Math.sqrt(3) : 0));
  const own = { hit: '', linked: '', relation: '' };
  const hidden = { target: '', source: '', outgoing: '', incoming: '' };
  let stub: EmbeddingStub;
  let boundReader: string;
  let unbound: string;

  async function edge(from: [string, string], to: [string, string], relationType: string, strength: number): Promise<string> {
    const reply = await rest('POST', '/memories/relations', {
      body: {
        fromNamespace: from[0],
        fromMemoryId: from[1],
        toNamespace: to[0],
        toMemoryId: to[1],
        relationType,
        strength,
      },
    });
    expect(reply.status).toBe(201);
    return reply.body.id as string;
  }

  /** The two ways to send a search to POST /search. */
  const searches = (options: Record<string, unknown>): Array<[string, Record<string, unknown>]> => [
    ['text query', { query: QUERY, ...options }],
    ['vector', { vector: queryVector, ...options }],
  ];

  type Row = { memory: { id: { id: string; namespace: string }; content: string }; via?: unknown; score?: number };
  const rows = (reply: RestReply): Row[] => reply.body.data as Row[];

  function expectNoMemoryOfB(reply: RestReply, label: string): void {
    for (const row of rows(reply)) {
      expect(row.memory.id.namespace, label).toBe(A);
      expect(row.memory.content, label).not.toContain('beta hidden');
      expect([hidden.target, hidden.source], label).not.toContain(row.memory.id.id);
    }
    expect(reply.text, label).not.toContain('beta hidden');
  }

  beforeAll(async () => {
    await server.stop();
    stub = await startEmbeddingStub();
    server = await startShellServer({
      license: 'enterprise',
      env: { EMBEDDING_URL: stub.url, EMBEDDING_API_KEY: stub.apiKey },
    });
    rest = restClient(server);
    own.hit = await createMemory(rest, A, HIT_TEXT);
    own.linked = await createMemory(rest, A, LINKED_TEXT);
    hidden.target = await createMemory(rest, B, 'beta hidden fact: the invoice is open');
    hidden.source = await createMemory(rest, B, 'beta hidden fact: the quarter ends soon');
    // The edge inside A is the weakest, and a contradicts edge is served first.
    own.relation = await edge([A, own.hit], [A, own.linked], 'related_to', 0.1);
    hidden.outgoing = await edge([A, own.hit], [B, hidden.target], 'contradicts', 1);
    hidden.incoming = await edge([B, hidden.source], [A, own.hit], 'contradicts', 1);
    boundReader = await mintToken('admin-readonly', { namespaceClaim: A });
    unbound = await mintToken('admin-readonly');
  });

  afterAll(async () => {
    await stub?.close();
  });

  it('ranks the hit first for the text query and for the vector', async () => {
    for (const [label, body] of searches({ namespace: A, limit: 1 })) {
      const reply = await rest('POST', '/search', { body });
      expect(reply.status, label).toBe(200);
      expect(reply.body.mode, label).not.toBe('text');
      expect(rows(reply).map((row) => row.memory.id.id), label).toEqual([own.hit]);
    }
  });

  it('gives a token bound to A the linked memory of A and nothing of B', async () => {
    const options = { limit: 1, expandRelations: 3, includeRelations: true };
    for (const named of [{}, { namespace: A }]) {
      for (const [kind, body] of searches({ ...options, ...named })) {
        const label = `${kind}${'namespace' in named ? ' in A' : ''}`;
        const reply = await rest('POST', '/search', { token: boundReader, body });

        expect(reply.status, label).toBe(200);
        expect(rows(reply).map((row) => row.memory.id.id), label).toEqual([own.hit, own.linked]);
        expect(rows(reply)[1]!.via, label).toEqual({ seedId: own.hit, relationType: 'related_to', direction: 'outgoing' });
        expect(rows(reply)[1]!.score, label).toBeUndefined();
        expect(reply.body.count, label).toBe(2);
        expectNoMemoryOfB(reply, label);
        // No relation end in B: the edges into B are left out, the edge inside A stays.
        expect(reply.text, label).not.toContain(B);
        for (const id of [hidden.target, hidden.source, hidden.outgoing, hidden.incoming]) {
          expect(reply.text, label).not.toContain(id);
        }
        expect(reply.text, label).toContain(own.relation);
      }
    }
  });

  it('refuses a token bound to A that names B', async () => {
    for (const [label, body] of searches({ namespace: B, limit: 1, expandRelations: 3, includeRelations: true })) {
      const reply = await rest('POST', '/search', { token: boundReader, body });
      expect(reply.status, label).toBe(403);
      expect(reply.body.error, label).toBe('forbidden_namespace');
      expect(reply.text, label).not.toContain('beta hidden');
    }
  });

  it('gives an unbound token that searches A no memory of B', async () => {
    for (const includeRelations of [false, true]) {
      for (const [kind, body] of searches({ namespace: A, limit: 1, expandRelations: 3, includeRelations })) {
        const label = `${kind}, includeRelations ${includeRelations}`;
        const reply = await rest('POST', '/search', { token: unbound, body });

        expect(reply.status, label).toBe(200);
        expect(rows(reply).map((row) => row.memory.id.id), label).toEqual([own.hit, own.linked]);
        expect(rows(reply)[1]!.via, label).toEqual({ seedId: own.hit, relationType: 'related_to', direction: 'outgoing' });
        expectNoMemoryOfB(reply, label);
        if (includeRelations) {
          // An unbound token may read both namespaces: it gets the edges, as before, and not the memories behind them.
          expect(reply.text, label).toContain(hidden.outgoing);
          expect(reply.text, label).toContain(hidden.incoming);
        } else {
          for (const id of [hidden.target, hidden.source]) expect(reply.text, label).not.toContain(id);
          expect(reply.text, label).not.toContain(B);
        }
      }
    }
  });
});
