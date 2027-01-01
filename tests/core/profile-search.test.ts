/**
 * The profile group of the text search (K.25). With the option `profile` a
 * search returns, after the ranked page, its neighbour turns and its linked
 * memories, the profile memories of the namespace that fit the query. The
 * ranked part is the one of the same store without its profile memories.
 * The option is off by default.
 *
 * The store is the embedded one in a temporary directory. The embeddings
 * endpoint is answered by a replaced `fetch`. All fixtures are synthetic.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MemoryService,
  MemoryType,
  RelationType,
  acquireSurrealHandle,
  embeddedSurrealUrl,
  type Memory,
  type RerankProvider,
  type SearchResult,
} from '../../packages/core/src/index.js';

const DIM = 8;
/** No stored text holds this word, so the fused order is the order of the vectors. */
const QUERY = 'zyzzyva';

const dataDir = mkdtempSync(join(tmpdir(), 'nc-profile-search-'));
const connection = {
  url: embeddedSurrealUrl(dataDir),
  user: 'root',
  pass: 'root',
  namespace: 'memory',
  database: 'stack',
};
const run = Date.now();
const namespaceOf = (name: string): string => `profsearch_${name}_${run}`;

/** A vector whose similarity to the query falls as `rank` grows. */
function near(rank: number): number[] {
  const vector = new Array<number>(DIM).fill(0);
  vector[0] = Math.cos(rank * 0.1);
  vector[1] = Math.sin(rank * 0.1);
  return vector;
}
const queryVector = near(0);

const origFetch = globalThis.fetch;
const savedRerankUrl = process.env['RERANK_URL'];
let embedRequests = 0;

function replaceFetch(): void {
  globalThis.fetch = (async (url: unknown, init?: unknown) => {
    if (String(url).includes('/embeddings')) {
      embedRequests += 1;
      const body = JSON.parse(String((init as RequestInit).body)) as { input: string[] };
      return {
        ok: true,
        json: async () => ({ data: body.input.map((_, index) => ({ embedding: queryVector, index })) }),
      } as unknown as Response;
    }
    return origFetch(url as any, init as any);
  }) as typeof fetch;
}

type Options = NonNullable<Parameters<MemoryService['searchByText']>[1]>;

const services: MemoryService[] = [];

async function service(rerank?: unknown, withEmbedder = true): Promise<MemoryService> {
  const created = new MemoryService({
    surrealdb: connection,
    vectorStore: { kind: 'surreal', dimension: DIM },
    embedding: withEmbedder ? { apiKey: 'test-key', baseUrl: 'http://embed.test/v1' } : { useEnvFallback: false },
    ...(rerank ? { rerank } : {}),
  } as ConstructorParameters<typeof MemoryService>[0]);
  await created.connect();
  services.push(created);
  return created;
}

/** Embeds the query. Memories it stores carry the vector the test gives them. */
let plain: MemoryService;
/** Has no embedder: a memory it stores has no vector, so no search can rank it. */
let bare: MemoryService;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A turn the search ranks at `rank` in its namespace. */
async function turn(namespace: string, content: string, rank: number, sessionId?: string): Promise<Memory> {
  const memory = await plain.createMemory({
    content,
    memoryType: MemoryType.EPISODIC,
    namespace,
    embedding: near(rank),
    ...(sessionId ? { source: { type: 'conversation' as const, sessionId, timestamp: new Date() } } : {}),
  });
  // The turns of a session are ordered by their creation time.
  if (sessionId) await pause(3);
  return memory;
}

/** A turn the query does not match: it is stored without a vector. */
async function unrankedTurn(namespace: string, content: string, sessionId?: string): Promise<Memory> {
  const memory = await bare.createMemory({
    content,
    memoryType: MemoryType.EPISODIC,
    namespace,
    ...(sessionId ? { source: { type: 'conversation' as const, sessionId, timestamp: new Date() } } : {}),
  });
  expect(memory.embedding).toBeUndefined();
  if (sessionId) await pause(3);
  return memory;
}

/** A profile memory as the extraction stores it, ranked at `rank` among the profile memories. */
async function profile(namespace: string, content: string, rank: number, sessionId?: string): Promise<Memory> {
  const memory = await plain.createMemory({
    content,
    memoryType: MemoryType.SEMANTIC,
    namespace,
    tags: ['profile', 'profile:preference'],
    salience: 7,
    embedding: near(rank),
    source: { type: 'extraction' as const, ...(sessionId ? { sessionId } : {}), timestamp: new Date() },
  });
  if (sessionId) await pause(3);
  return memory;
}

async function search(memoryService: MemoryService, options: Options): Promise<SearchResult[]> {
  return (await memoryService.searchByText(QUERY, options)).results;
}

const ids = (results: SearchResult[]): string[] => results.map((result) => result.memory.id.id);
const contents = (results: SearchResult[]): string[] => results.map((result) => result.memory.content);
const scores = (results: SearchResult[]): Array<number | undefined> => results.map((result) => result.score);
const layerOf = (result: SearchResult): unknown => (result as { layer?: unknown }).layer;
const group = (results: SearchResult[]): SearchResult[] => results.filter((result) => layerOf(result) === 'profile');
const ranked = (results: SearchResult[]): SearchResult[] => results.filter((result) => layerOf(result) !== 'profile');

/**
 * Writes a row with the id of `memory` into another namespace. The store key
 * is the pair of id and namespace, so the same id can exist in two namespaces.
 */
async function copyInto(memory: Memory, namespace: string, content: string): Promise<void> {
  const handle = await acquireSurrealHandle(connection);
  try {
    const [rows] = await handle.db.query<[Record<string, unknown>[]]>(
      'SELECT * FROM memories WHERE memoryId = $memoryId AND namespace = $namespace',
      { memoryId: memory.id.id, namespace: memory.id.namespace },
    );
    const { id: _record, embedding: _vector, ...row } = rows![0]!;
    await handle.db.query('CREATE memories CONTENT $row', {
      row: { ...row, namespace, content, contentHash: createHash('sha256').update(content).digest('hex') },
    });
  } finally {
    await handle.release();
  }
  const copy = await bare.getMemory({ id: memory.id.id, namespace });
  expect(copy?.content).toBe(content);
}

/**
 * Counts what a search reads while `work` runs: the statements of the lexical
 * leg (one per hybrid query of the index) and the lookups of memories by id.
 */
async function storeReads<T>(work: () => Promise<T>): Promise<{ result: T; indexQueries: number; memoryLookups: number }> {
  type Query = (statement: string, bindings?: Record<string, unknown>) => PromiseLike<unknown[]>;
  const handle = await acquireSurrealHandle(connection);
  const db = handle.db as unknown as { query: Query };
  const original = db.query;
  const seen = { indexQueries: 0, memoryLookups: 0 };
  db.query = (statement, bindings) => {
    // The statement of the lexical leg: a full-text match on the tokens of an entry.
    if (statement.includes('tokens @0@')) seen.indexQueries += 1;
    // The statement of findByIds: one condition per id.
    if (statement.includes('FROM memories WHERE (memoryId = $memoryId0')) seen.memoryLookups += 1;
    return original.call(handle.db, statement, bindings);
  };
  try {
    return { result: await work(), ...seen };
  } finally {
    db.query = original;
    await handle.release();
  }
}

interface StubProvider extends RerankProvider {
  calls: Array<{ query: string; texts: string[] }>;
}

/** Keeps the order it is given. */
function stubProvider(): StubProvider {
  const provider: StubProvider = {
    name: 'stub',
    calls: [],
    isEnabled: () => true,
    rerank: async (query, texts) => {
      provider.calls.push({ query, texts: [...texts] });
      return texts.map((_, index) => 0.9 - index * 0.01);
    },
  };
  return provider;
}

beforeAll(async () => {
  delete process.env['RERANK_URL'];
  replaceFetch();
  plain = await service();
  bare = await service(undefined, false);
});

afterAll(async () => {
  globalThis.fetch = origFetch;
  if (savedRerankUrl !== undefined) process.env['RERANK_URL'] = savedRerankUrl;
  for (const created of services) await created.disconnect().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
});

/** The same turns, the same session and the same relation in a namespace. */
async function seedTurns(namespace: string): Promise<void> {
  await unrankedTurn(namespace, 'the trip starts in the harbour town [before]', 'trip');
  const hit = await turn(namespace, 'we talked about the route along the coast [hit]', 0, 'trip');
  await unrankedTurn(namespace, 'the ferry leaves at noon [after]', 'trip');
  await turn(namespace, 'a note about the luggage [second]', 2);
  await turn(namespace, 'a note about the weather [third]', 4);
  const linked = await unrankedTurn(namespace, 'the route was changed later [linked]');
  await plain.createRelation(hit.id, linked.id, RelationType.CONTRADICTS, 0.9);
}

describe('the profile group of a text search', () => {
  it('returns the ranked part of a store without profile memories, and the profile group after it', async () => {
    const withProfile = namespaceOf('with');
    const without = namespaceOf('without');
    await seedTurns(withProfile);
    await seedTurns(without);
    // Closer to the query than every turn but the first hit: candidates of the page on `main`.
    await profile(withProfile, 'The user prefers window seats. [p1]', 1);
    await profile(withProfile, 'The user avoids night ferries. [p2]', 1.5);
    await profile(withProfile, 'The user travels with a folding bike. [p3]', 3);
    await profile(withProfile, 'The user collects harbour maps. [p4]', 5);

    const options: Options = { limit: 2, expandTurns: 1, expandRelations: 1 };
    const reference = await search(plain, { ...options, namespace: without });
    expect(contents(reference)).toEqual([
      'we talked about the route along the coast [hit]',
      'a note about the luggage [second]',
      'the trip starts in the harbour town [before]',
      'the ferry leaves at noon [after]',
      'the route was changed later [linked]',
    ]);
    // The option changes nothing in a namespace without profile memories.
    const referenceWithOption = await search(plain, { ...options, namespace: without, profile: 3 });
    expect(ids(referenceWithOption)).toEqual(ids(reference));
    expect(scores(referenceWithOption)).toEqual(scores(reference));

    // Without the option the profile memories are candidates of the page, as before this option existed.
    const mixed = await search(plain, { ...options, namespace: withProfile });
    expect(contents(mixed).slice(0, 2)).toEqual([
      'we talked about the route along the coast [hit]',
      'The user prefers window seats. [p1]',
    ]);
    expect(group(mixed)).toEqual([]);

    const found = await search(plain, { ...options, namespace: withProfile, profile: 3 });
    expect(contents(ranked(found))).toEqual(contents(reference));
    expect(scores(ranked(found))).toEqual(scores(reference));
    expect(ranked(found).map((result) => result.via?.relationType)).toEqual(reference.map((result) => result.via?.relationType));
    // The group is the tail of the result.
    expect(contents(found).slice(reference.length)).toEqual([
      'The user prefers window seats. [p1]',
      'The user avoids night ferries. [p2]',
      'The user travels with a folding bike. [p3]',
    ]);
    for (const result of found.slice(reference.length)) {
      expect(layerOf(result)).toBe('profile');
      expect(result.score).toBeUndefined();
      expect(result.via).toBeUndefined();
      expect(result.trace).toBeUndefined();
      expect(result.memory.id.namespace).toBe(withProfile);
      expect(result.memory.metadata.tags).toContain('profile');
    }

    const one = await search(plain, { ...options, namespace: withProfile, profile: 1 });
    expect(contents(group(one))).toEqual(['The user prefers window seats. [p1]']);
    expect(contents(ranked(one))).toEqual(contents(reference));
  });

  it('with the option unset or 0 returns what it returned before, in a namespace without profile memories', async () => {
    const namespace = namespaceOf('unset');
    await seedTurns(namespace);
    const options: Options = { namespace, limit: 3, expandTurns: 1, expandRelations: 1, explain: true };
    const unset = await search(plain, options);
    const zero = await search(plain, { ...options, profile: 0 });
    const set = await search(plain, { ...options, profile: 5 });
    for (const results of [zero, set]) {
      expect(ids(results)).toEqual(ids(unset));
      expect(scores(results)).toEqual(scores(unset));
      expect(results.map((result) => result.trace)).toEqual(unset.map((result) => result.trace));
      expect(results.map((result) => result.via)).toEqual(unset.map((result) => result.via));
    }
    for (const result of [...unset, ...zero, ...set]) expect(result).not.toHaveProperty('layer');
    expect(unset).toHaveLength(6);
  });

  it('never returns a profile memory as a neighbour turn, and does not count it as a turn of its session', async () => {
    const namespace = namespaceOf('neighbours');
    const before = await unrankedTurn(namespace, 'the first course was a soup [before]', 'dinner');
    // Stored with the session id of the turns, between two of them, and without a vector.
    const between = await bare.createMemory({
      content: 'The user does not eat mushrooms. [between]',
      memoryType: MemoryType.SEMANTIC,
      namespace,
      tags: ['profile', 'profile:preference'],
      source: { type: 'extraction', sessionId: 'dinner', timestamp: new Date() },
    });
    await pause(3);
    const hit = await turn(namespace, 'the main course was a risotto [hit]', 0, 'dinner');
    const after = await unrankedTurn(namespace, 'the dessert was a sorbet [after]', 'dinner');
    await unrankedTurn(namespace, 'the bill came late [last]', 'dinner');

    for (const extra of [{}, { profile: 0 }, { profile: 5 }]) {
      const found = await search(plain, { namespace, limit: 1, expandTurns: 1, ...extra });
      expect(ids(found), JSON.stringify(extra)).toEqual([hit.id.id, before.id.id, after.id.id]);
      expect(ids(found), JSON.stringify(extra)).not.toContain(between.id.id);
    }
  });

  it('returns no profile memory as a linked memory, and a relation to one takes no place among the relations of its hit', async () => {
    const withProfile = namespaceOf('linked_with');
    const without = namespaceOf('linked_without');
    const statements = [
      'The user is allergic to shellfish. [l1]',
      'The user eats no dessert. [l2]',
      'The user drinks no wine. [l3]',
    ];
    for (const namespace of [withProfile, without]) {
      const hit = await turn(namespace, 'we planned the dinner for friday [hit]', 0);
      const linked = await unrankedTurn(namespace, 'the dinner was moved to saturday [linked]');
      await plain.createRelation(hit.id, linked.id, RelationType.SUPPORTS, 0.4);
      if (namespace !== withProfile) continue;
      // Served before the relation to the turn, and as many as the step looks at for one hit with `expandRelations` 1.
      for (const [index, statement] of statements.entries()) {
        const stored = await profile(namespace, statement, index + 1);
        await plain.createRelation(hit.id, stored.id, RelationType.CONTRADICTS, 0.9);
      }
    }
    const relationOf = (result: SearchResult): unknown => result.via && [result.via.relationType, result.via.direction];

    const options: Options = { limit: 1, expandRelations: 1 };
    const reference = await search(plain, { ...options, namespace: without, profile: 3 });
    expect(contents(reference)).toEqual([
      'we planned the dinner for friday [hit]',
      'the dinner was moved to saturday [linked]',
    ]);
    expect(reference.map(relationOf)).toEqual([undefined, ['supports', 'outgoing']]);

    // Without the option a relation to a profile memory is followed like any other, as before this option existed.
    const unset = await search(plain, { ...options, namespace: withProfile });
    expect(unset).toHaveLength(2);
    expect(relationOf(unset[1]!)).toEqual(['contradicts', 'outgoing']);
    expect(unset[1]!.memory.metadata.tags).toContain('profile');
    expect(group(unset)).toEqual([]);

    const found = await search(plain, { ...options, namespace: withProfile, profile: 3 });
    expect(contents(ranked(found))).toEqual(contents(reference));
    expect(scores(ranked(found))).toEqual(scores(reference));
    expect(ranked(found).map(relationOf)).toEqual(reference.map(relationOf));
    for (const result of ranked(found)) expect(result.memory.metadata.tags).not.toContain('profile');
    expect(contents(group(found))).toEqual(statements);
    for (const result of group(found)) expect(result.via).toBeUndefined();
  });

  // 12 is one more than three selections of the step pass over; 40 is more than the step loads for one search.
  it.each([12, 40])(
    'keeps the linked memories of the twin store when a hit has %i relations to profile memories',
    async (profileRelations) => {
      const withProfile = namespaceOf(`linked_${profileRelations}_with`);
      const without = namespaceOf(`linked_${profileRelations}_without`);
      for (const namespace of [withProfile, without]) {
        const hit = await turn(namespace, 'we planned the hike for sunday [hit]', 0);
        const linked = await unrankedTurn(namespace, 'the hike was moved to monday [linked]');
        await plain.createRelation(hit.id, linked.id, RelationType.SUPPORTS, 0.4);
        const weaker = await unrankedTurn(namespace, 'the hut was booked for two nights [weaker]');
        await plain.createRelation(weaker.id, hit.id, RelationType.RELATED_TO, 0.2);
        if (namespace !== withProfile) continue;
        // Every one of them is served before the relations to the turns.
        for (let index = 0; index < profileRelations; index += 1) {
          const stored = await profile(namespace, `The user has hiking habit number ${index}. [m${index}]`, index + 1);
          await plain.createRelation(hit.id, stored.id, RelationType.CONTRADICTS, 0.9);
        }
      }
      const relationOf = (result: SearchResult): unknown => result.via && [result.via.relationType, result.via.direction];

      for (const expandRelations of [1, 2]) {
        const options: Options = { limit: 1, expandRelations, profile: 3 };
        const reference = await storeReads(() => search(plain, { ...options, namespace: without }));
        expect(contents(reference.result), `expandRelations ${expandRelations}`).toEqual([
          'we planned the hike for sunday [hit]',
          'the hike was moved to monday [linked]',
          ...(expandRelations > 1 ? ['the hut was booked for two nights [weaker]'] : []),
        ]);

        const found = await storeReads(() => search(plain, { ...options, namespace: withProfile }));
        expect(contents(ranked(found.result)), `expandRelations ${expandRelations}`).toEqual(contents(reference.result));
        expect(scores(ranked(found.result))).toEqual(scores(reference.result));
        expect(ranked(found.result).map(relationOf)).toEqual(reference.result.map(relationOf));
        for (const result of ranked(found.result)) expect(result.memory.metadata.tags).not.toContain('profile');
        expect(group(found.result)).toHaveLength(3);
        for (const result of group(found.result)) expect(result.via).toBeUndefined();
        // The step reads further memories in growing batches, not once per relation:
        // the read of the group and a few reads for the profile memories it passes.
        expect(found.memoryLookups).toBeGreaterThan(reference.memoryLookups);
        expect(found.memoryLookups).toBeLessThanOrEqual(reference.memoryLookups + 6);
      }
    }
  );

  it('returns a memory that was stored by hand with the tag', async () => {
    const namespace = namespaceOf('by_hand');
    const hit = await turn(namespace, 'a talk about the garden [hit]', 0);
    const byHand = await plain.createMemory({
      content: 'I grow tomatoes on the balcony. [by hand]',
      memoryType: MemoryType.EPISODIC,
      namespace,
      tags: ['garden', 'profile'],
      embedding: near(6),
    });
    const found = await search(plain, { namespace, limit: 5, profile: 2 });
    expect(ids(found)).toEqual([hit.id.id, byHand.id.id]);
    expect(layerOf(found[1]!)).toBe('profile');
    expect(found[1]!.score).toBeUndefined();
  });

  it('leaves out an invalidated profile memory, and with asOf one that was created later', async () => {
    const namespace = namespaceOf('time');
    const hit = await turn(namespace, 'a talk about music [hit]', 0);
    const kept = await profile(namespace, 'The user plays the cello. [kept]', 1);
    const withdrawn = await profile(namespace, 'The user plays the flute. [withdrawn]', 2);
    await pause(10);
    const cut = new Date();
    await pause(10);
    const later = await profile(namespace, 'The user sings in a choir. [later]', 3);
    await plain.updateMemory(withdrawn.id, { invalidatedAt: new Date() });

    const base: Options = { namespace, limit: 5, profile: 5 };
    expect(ids(await search(plain, base))).toEqual([hit.id.id, kept.id.id, later.id.id]);
    expect(ids(await search(plain, { ...base, includeInvalidated: true }))).toEqual([
      hit.id.id,
      kept.id.id,
      withdrawn.id.id,
      later.id.id,
    ]);
    // At the cut the flute statement was still believed and the choir statement did not exist.
    expect(ids(await search(plain, { ...base, asOf: cut }))).toEqual([hit.id.id, kept.id.id, withdrawn.id.id]);
  });

  it('never returns a profile memory of another namespace, also when the same id exists in both', async () => {
    const a = namespaceOf('iso_a');
    const b = namespaceOf('iso_b');
    const hitA = await turn(a, 'a talk about books in A [hit a]', 0);
    const hitB = await turn(b, 'a talk about books in B [hit b]', 0);
    const ownA = await profile(a, 'The user of A reads crime novels. [own a]', 1);
    const ownB = await profile(b, 'The user of B reads poetry. [own b]', 1);
    // The id of the profile memory of A also exists in B, with another content.
    await copyInto(ownA, b, 'The row of B with the id of a profile memory of A. [copy]');

    const inA = await search(plain, { namespace: a, limit: 5, profile: 20 });
    expect(ids(inA)).toEqual([hitA.id.id, ownA.id.id]);
    expect(contents(inA)).toEqual(['a talk about books in A [hit a]', 'The user of A reads crime novels. [own a]']);
    expect(inA.every((result) => result.memory.id.namespace === a)).toBe(true);

    const inB = await search(plain, { namespace: b, limit: 5, profile: 20 });
    expect(inB.every((result) => result.memory.id.namespace === b)).toBe(true);
    expect(contents(inB)).not.toContain('The user of A reads crime novels. [own a]');
    expect(contents(group(inB))).toEqual(['The user of B reads poetry. [own b]']);
    expect(ids(inB).slice(0, 1)).toEqual([hitB.id.id]);
    expect(ids(inB)).toContain(ownB.id.id);
  });

  it('gives the reranker no profile memory', async () => {
    const namespace = namespaceOf('rerank');
    const first = await turn(namespace, 'a talk about hiking boots [r1]', 0);
    const second = await turn(namespace, 'a talk about rain jackets [r2]', 2);
    const own = await profile(namespace, 'The user hikes every weekend. [profile]', 1);
    const provider = stubProvider();
    const reranked = await service({ provider });

    // Without the option the profile memory is a candidate, as before this option existed.
    const mixed = await search(reranked, { namespace, limit: 5 });
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]!.texts.some((text) => text.includes('[profile]'))).toBe(true);
    expect(ids(mixed)).toContain(own.id.id);

    const found = await search(reranked, { namespace, limit: 5, profile: 3 });
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1]!.texts).toEqual(['a talk about hiking boots [r1]', 'a talk about rain jackets [r2]']);
    expect(ids(found)).toEqual([first.id.id, second.id.id, own.id.id]);
    expect(layerOf(found[2]!)).toBe('profile');
    expect(found[2]!.score).toBeUndefined();
    expect(typeof found[0]!.score).toBe('number');
  });

  it('adds one query of the index and one lookup of memories, and embeds the query once', async () => {
    const namespace = namespaceOf('reads');
    await turn(namespace, 'a talk about coffee machines [hit]', 0);
    await profile(namespace, 'The user drinks espresso. [p1]', 1);
    await profile(namespace, 'The user owns a grinder. [p2]', 2);

    // A query text of its own per search: the embedder keeps the vector of a text it has seen.
    const fresh = async (text: string, options: Options): Promise<SearchResult[]> =>
      (await plain.searchByText(text, options)).results;

    const embeddedBefore = embedRequests;
    const without = await storeReads(() => fresh(`${QUERY} numbat`, { namespace, limit: 5 }));
    expect(embedRequests - embeddedBefore).toBe(1);
    expect(without.result).toHaveLength(3);

    const embeddedBetween = embedRequests;
    const withGroup = await storeReads(() => fresh(`${QUERY} wombat`, { namespace, limit: 5, profile: 5 }));
    expect(embedRequests - embeddedBetween).toBe(1);
    expect(group(withGroup.result)).toHaveLength(2);
    expect(withGroup.indexQueries).toBe(without.indexQueries + 1);
    expect(withGroup.memoryLookups).toBe(without.memoryLookups + 1);
    expect(without.indexQueries).toBe(1);
    expect(without.memoryLookups).toBe(1);
  });

  it('clamps the option to 0..20 and counts a value that is not a number as 0', async () => {
    const namespace = namespaceOf('clamp');
    const hit = await turn(namespace, 'a talk about a long list [hit]', 0);
    for (let index = 0; index < 23; index += 1) {
      await profile(namespace, `The user owns item ${index}. [p${index}]`, 1 + index * 0.2);
    }
    const sized = async (value: unknown): Promise<number> =>
      group(await search(plain, { namespace, limit: 1, profile: value as number })).length;
    expect(await sized(99)).toBe(20);
    expect(await sized(20)).toBe(20);
    expect(await sized(4)).toBe(4);
    expect(await sized(2.9)).toBe(2);
    expect(await sized(-3)).toBe(0);
    expect(await sized('5')).toBe(0);
    expect(await sized(Number.NaN)).toBe(0);
    expect(await sized(null)).toBe(0);

    const capped = await search(plain, { namespace, limit: 1, profile: 99 });
    expect(ids(capped)[0]).toBe(hit.id.id);
    expect(contents(group(capped)).slice(0, 3)).toEqual([
      'The user owns item 0. [p0]',
      'The user owns item 1. [p1]',
      'The user owns item 2. [p2]',
    ]);
  });

  it('is ignored by the substring fallback and by a search by vector', async () => {
    const namespace = namespaceOf('ignored');
    await turn(namespace, 'a zyzzyva was mentioned in a talk [hit]', 0);
    await profile(namespace, 'The user keeps a zyzzyva as a mascot. [p1]', 1);

    const fallback = await bare.searchByText(QUERY, { namespace, limit: 5, profile: 5 });
    expect(fallback.mode).toBe('text');
    expect(fallback.results.length).toBeGreaterThan(0);
    for (const result of fallback.results) expect(result).not.toHaveProperty('layer');

    const byVector = await plain.vectorSearch({ namespace, limit: 5, profile: 5, vector: queryVector } as Parameters<
      MemoryService['vectorSearch']
    >[0]);
    // The profile memory is a hit of the vector search like every other memory.
    expect(contents(byVector)).toEqual([
      'a zyzzyva was mentioned in a talk [hit]',
      'The user keeps a zyzzyva as a mascot. [p1]',
    ]);
    for (const result of byVector) expect(result).not.toHaveProperty('layer');
    expect(byVector.every((result) => typeof result.score === 'number')).toBe(true);
  });

  it('with explain adds one trace line to a profile result', async () => {
    const namespace = namespaceOf('explain');
    await turn(namespace, 'a talk about trains [hit]', 0);
    await profile(namespace, 'The user commutes by train. [p1]', 1);
    await profile(namespace, 'The user has a rail pass. [p2]', 2);

    const found = await search(plain, { namespace, limit: 5, profile: 5, explain: true });
    const profiles = group(found);
    expect(profiles).toHaveLength(2);
    profiles.forEach((result, index) => {
      expect(result.trace).toHaveLength(1);
      expect(result.trace![0]).toMatch(/profile/i);
      expect(result.trace![0]).toContain(`${index + 1}`);
    });
    expect(profiles[0]!.trace![0]).not.toBe(profiles[1]!.trace![0]);
    // The ranked hit keeps the trace of a ranked hit.
    expect(found[0]!.trace![0]).toMatch(/^retrieved via/);
  });
});
