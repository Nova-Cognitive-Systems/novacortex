/**
 * One-hop expansion over typed relations (K.23). With `expandRelations` a
 * search returns, after the ranked page and its neighbour turns, the memories
 * that a typed relation links to a ranked hit. The option is off by default,
 * reads the relations of the page with one query, and never returns a memory
 * of another namespace.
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
  SurrealDBAdapter,
  acquireSurrealHandle,
  embeddedSurrealUrl,
  type Memory,
  type MemoryRelation,
  type RerankProvider,
  type SearchResult,
} from '../../packages/core/src/index.js';
import {
  RELATION_EXPANSION_CANDIDATE_FACTOR,
  RELATION_EXPANSION_LOAD_MAX,
  planRelationExpansion,
  relationCandidates,
  relationExpansionCount,
} from '../../packages/core/src/services/recall/relation-expansion.js';

const DIM = 8;
/** No stored text holds this word, so the fused order is the order of the vectors. */
const QUERY = 'zyzzyva';

const dataDir = mkdtempSync(join(tmpdir(), 'nc-relation-expansion-'));
const connection = {
  url: embeddedSurrealUrl(dataDir),
  user: 'root',
  pass: 'root',
  namespace: 'memory',
  database: 'stack',
};
const run = Date.now();
const namespaceOf = (name: string): string => `relexp_${name}_${run}`;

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

function replaceFetch(): void {
  globalThis.fetch = (async (url: unknown, init?: unknown) => {
    if (String(url).includes('/embeddings')) {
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
type Kind = 'text' | 'vector';
const KINDS: Kind[] = ['text', 'vector'];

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

/** A memory the search ranks at `rank` in its namespace. */
async function add(namespace: string, content: string, rank: number, sessionId?: string): Promise<Memory> {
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

/** A memory the query does not match: it is stored without a vector. */
async function addUnranked(namespace: string, content: string, sessionId?: string): Promise<Memory> {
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

async function link(from: Memory, to: Memory, type: RelationType, strength = 1.0): Promise<string> {
  return (await plain.createRelation(from.id, to.id, type, strength)).id;
}

async function search(memoryService: MemoryService, kind: Kind, options: Options): Promise<SearchResult[]> {
  if (kind === 'text') return (await memoryService.searchByText(QUERY, options)).results;
  return memoryService.vectorSearch({ ...options, vector: queryVector });
}

const ids = (results: SearchResult[]): string[] => results.map((result) => result.memory.id.id);
const scores = (results: SearchResult[]): Array<number | undefined> => results.map((result) => result.score);
const linked = (results: SearchResult[]): SearchResult[] => results.filter((result) => result.via !== undefined);
const seeds = (results: SearchResult[]): string[] => linked(results).map((result) => result.via!.seedId);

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

/** Counts the relation reads and the memory lookups of the store while `work` runs. */
async function storeReads<T>(work: () => Promise<T>): Promise<{ result: T; relationReads: number; memoryLookups: number }> {
  type Query = (statement: string, bindings?: Record<string, unknown>) => PromiseLike<unknown[]>;
  const handle = await acquireSurrealHandle(connection);
  const db = handle.db as unknown as { query: Query };
  const original = db.query;
  const seen = { relationReads: 0, memoryLookups: 0 };
  db.query = (statement, bindings) => {
    if (statement.includes('FROM memory_relations')) seen.relationReads += 1;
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

/** Scores a text by the first marker it holds. Other texts keep their order, below every marker. */
function stubProvider(marked: Record<string, number>): StubProvider {
  const provider: StubProvider = {
    name: 'stub',
    calls: [],
    isEnabled: () => true,
    rerank: async (query, texts) => {
      provider.calls.push({ query, texts: [...texts] });
      return texts.map((text, index) => {
        const marker = Object.keys(marked).find((key) => text.includes(key));
        return marker ? marked[marker]! : 0.1 - index * 0.001;
      });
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

describe('one-hop expansion over typed relations', () => {
  it('returns the memory at the other end of a contradicts edge after the hit', async () => {
    const space = namespaceOf('basic');
    const hit = await add(space, 'the launch is planned for March [hit]', 0);
    const other = await addUnranked(space, 'the launch was moved to June [other]');
    await link(hit, other, RelationType.CONTRADICTS, 0.9);

    for (const kind of KINDS) {
      const without = await search(plain, kind, { namespace: space, limit: 1 });
      expect(ids(without), kind).toEqual([hit.id.id]);

      const found = await search(plain, kind, { namespace: space, limit: 1, expandRelations: 1 });
      expect(ids(found), kind).toEqual([hit.id.id, other.id.id]);
      expect(found[0]!.via, kind).toBeUndefined();
      expect(found[0]!.score, kind).toBe(without[0]!.score);
      expect(found[1]!.via, kind).toEqual({
        seedId: hit.id.id,
        relationType: 'contradicts',
        direction: 'outgoing',
      });
      expect(found[1]!.score, kind).toBeUndefined();
      expect(found[1]!.memory.content, kind).toBe(other.content);
      expect(found.every((result) => result.trace === undefined), kind).toBe(true);
    }
  });

  it('follows an edge from either end', async () => {
    const space = namespaceOf('direction');
    const hit = await add(space, 'the team meets on Tuesday [hit]', 0);
    const target = await addUnranked(space, 'the meeting room is on the second floor [target]');
    const source = await addUnranked(space, 'the invitation names Tuesday [source]');
    await link(hit, target, RelationType.PART_OF, 0.8);
    await link(source, hit, RelationType.SUPPORTS, 0.6);

    for (const kind of KINDS) {
      const found = await search(plain, kind, { namespace: space, limit: 1, expandRelations: 2 });
      expect(ids(found), kind).toEqual([hit.id.id, target.id.id, source.id.id]);
      expect(found[1]!.via, kind).toEqual({ seedId: hit.id.id, relationType: 'part_of', direction: 'outgoing' });
      expect(found[2]!.via, kind).toEqual({ seedId: hit.id.id, relationType: 'supports', direction: 'incoming' });
    }
  });

  describe('namespace isolation', () => {
    const alpha = namespaceOf('tenant_a');
    const beta = namespaceOf('tenant_b');
    const foreign = new Set<string>();
    let hit: Memory;
    let own: Memory;

    beforeAll(async () => {
      hit = await add(alpha, 'the contract runs until May [hit]', 0);
      own = await addUnranked(alpha, 'the contract was signed in January [own]');
      // The weakest edge of the hit: an edge into the other namespace would be served before it.
      await link(hit, own, RelationType.RELATED_TO, 0.1);
      // Every relation type, from the hit into the other namespace and back.
      for (const type of Object.values(RelationType)) {
        const target = await addUnranked(beta, `hidden target of ${type} [beta]`);
        const source = await addUnranked(beta, `hidden source of ${type} [beta]`);
        await link(hit, target, type, 1.0);
        await link(source, hit, type, 1.0);
        foreign.add(target.id.id);
        foreign.add(source.id.id);
        if (type === RelationType.CONTRADICTS) {
          // The id of a linked memory of the other namespace also exists in the searched one.
          await copyInto(target, alpha, 'a row of alpha under the id of a beta memory [same id]');
        }
      }
      // The id of the hit also exists in the other namespace, and that row has an edge into the searched one.
      await copyInto(hit, beta, 'a row of beta under the id of the hit [beta]');
      const reached = await addUnranked(alpha, 'linked to the beta row with the id of the hit [reached]');
      await plain.createRelation({ id: hit.id.id, namespace: beta }, reached.id, RelationType.CONTRADICTS, 1.0);
      foreign.add(reached.id.id);
      expect(foreign.size).toBe(Object.values(RelationType).length * 2 + 1);
    });

    for (const kind of KINDS) {
      for (const includeRelations of [false, true]) {
        it(`returns no memory of another namespace (${kind} search, includeRelations ${includeRelations})`, async () => {
          const found = await search(plain, kind, {
            namespace: alpha,
            limit: 1,
            expandRelations: 3,
            includeRelations,
          });

          for (const result of found) {
            expect(result.memory.id.namespace).toBe(alpha);
            expect(foreign.has(result.memory.id.id)).toBe(false);
            expect(result.memory.content).not.toContain('[beta]');
            expect(result.memory.content).not.toContain('[same id]');
          }
          // The one edge that stays inside the namespace is followed.
          expect(ids(found)).toEqual([hit.id.id, own.id.id]);
          expect(found[1]!.via).toEqual({ seedId: hit.id.id, relationType: 'related_to', direction: 'outgoing' });
          if (includeRelations) {
            // The edges are attached as before; the memories at their far end are not.
            expect(found[0]!.memory.relations.length).toBe(Object.values(RelationType).length * 2 + 1);
            expect(found[1]!.memory.relations.length).toBe(1);
          }
        });
      }
    }

    it('adds no linked memory for a hit that resolveToCurrent replaced with a memory of another namespace', async () => {
      const searched = namespaceOf('resolve_a');
      const other = namespaceOf('resolve_b');
      const old = await add(searched, 'the office is in Lisbon [old]', 0);
      const tip = await addUnranked(other, 'the office is in Porto [tip beta]');
      const beyond = await addUnranked(other, 'the lease in Porto starts in July [beyond beta]');
      // A supersedes edge can cross namespaces, and resolveToCurrent follows it. Not changed by this ticket.
      await link(tip, old, RelationType.SUPERSEDES, 1.0);
      await link(tip, beyond, RelationType.CONTRADICTS, 1.0);

      for (const kind of KINDS) {
        const found = await search(plain, kind, {
          namespace: searched,
          limit: 1,
          resolveToCurrent: true,
          expandRelations: 3,
        });
        expect(found.length, kind).toBe(1);
        expect(linked(found), kind).toEqual([]);
        expect(ids(found), kind).not.toContain(beyond.id.id);
      }
    });
  });

  it('does not follow supersedes and same_as edges', async () => {
    const space = namespaceOf('types');
    const hit = await add(space, 'the price is 40 euros [hit]', 0);
    const older = await addUnranked(space, 'the price is 30 euros [older]');
    const newer = await addUnranked(space, 'the price is 45 euros [newer]');
    const twin = await addUnranked(space, 'the price is forty euros [twin]');
    const alias = await addUnranked(space, 'forty euros is the price [alias]');
    const related = await addUnranked(space, 'the price list is updated in spring [related]');
    await link(hit, older, RelationType.SUPERSEDES, 1.0);
    await link(newer, hit, RelationType.SUPERSEDES, 1.0);
    await link(hit, twin, RelationType.SAME_AS, 1.0);
    await link(alias, hit, RelationType.SAME_AS, 1.0);
    await link(hit, related, RelationType.RELATED_TO, 0.1);

    for (const kind of KINDS) {
      const found = await search(plain, kind, { namespace: space, limit: 1, expandRelations: 3 });
      expect(ids(found), kind).toEqual([hit.id.id, related.id.id]);
    }
  });

  it('skips an invalidated linked memory, and with asOf one that was created later', async () => {
    const space = namespaceOf('temporal');
    const hit = await add(space, 'the server runs version 4 [hit]', 0);
    const withdrawn = await addUnranked(space, 'the server needs a restart every night [withdrawn]');
    const current = await addUnranked(space, 'version 4 was installed in autumn [current]');
    await pause(25);
    const cut = new Date();
    await pause(25);
    const late = await addUnranked(space, 'version 5 is planned [late]');
    await link(hit, withdrawn, RelationType.RELATED_TO, 0.9);
    await link(hit, current, RelationType.RELATED_TO, 0.6);
    await link(hit, late, RelationType.RELATED_TO, 0.3);
    await plain.updateMemory(withdrawn.id, { invalidatedAt: new Date() });

    for (const kind of KINDS) {
      const base = { namespace: space, limit: 1, expandRelations: 3 };
      expect(ids(await search(plain, kind, base)), kind).toEqual([hit.id.id, current.id.id, late.id.id]);
      expect(ids(await search(plain, kind, { ...base, includeInvalidated: true })), kind)
        .toEqual([hit.id.id, withdrawn.id.id, current.id.id, late.id.id]);
      // At the cut the withdrawn memory was still current and the late one did not exist.
      expect(ids(await search(plain, kind, { ...base, asOf: cut })), kind)
        .toEqual([hit.id.id, withdrawn.id.id, current.id.id]);
    }
  });

  it('returns a ranked hit, a neighbour turn and a memory linked to two hits once', async () => {
    const space = namespaceOf('dedup');
    const before = await addUnranked(space, 'first turn of the talk [before]', 'sess-dedup');
    const hit = await add(space, 'second turn of the talk [hit]', 0, 'sess-dedup');
    const after = await addUnranked(space, 'third turn of the talk [after]', 'sess-dedup');
    const second = await add(space, 'a note outside the talk [second]', 1);
    const shared = await addUnranked(space, 'a note both hits point to [shared]');
    await link(hit, second, RelationType.RELATED_TO, 0.9);
    await link(hit, after, RelationType.RELATED_TO, 0.8);
    await link(hit, shared, RelationType.RELATED_TO, 0.2);
    await link(second, shared, RelationType.CONTRADICTS, 1.0);

    for (const kind of KINDS) {
      const found = await search(plain, kind, { namespace: space, limit: 2, expandTurns: 1, expandRelations: 3 });
      // The page, the neighbour turns of the first hit, then the one memory that is not yet returned.
      expect(ids(found), kind).toEqual([hit.id.id, second.id.id, before.id.id, after.id.id, shared.id.id]);
      expect(linked(found).length, kind).toBe(1);
      // The first hit in rank order that reaches it names the edge.
      expect(found[4]!.via, kind).toEqual({ seedId: hit.id.id, relationType: 'related_to', direction: 'outgoing' });
    }
  });

  describe('limits and order', () => {
    const space = namespaceOf('limits');
    let hit: Memory;
    const ofHit: Record<string, Memory> = {};
    /** Of the two edges of equal strength, the name of the one with the lower relation id. */
    let firstOfTie: string;

    beforeAll(async () => {
      hit = await add(space, 'the release is on Friday [hit]', 0);
      for (const name of ['weak', 'strong', 'conflict', 'tieA', 'tieB']) {
        ofHit[name] = await addUnranked(space, `a note on the release [${name}]`);
      }
      await link(hit, ofHit['weak']!, RelationType.RELATED_TO, 0.5);
      await link(hit, ofHit['strong']!, RelationType.SUPPORTS, 0.9);
      // The lowest strength of the five, and still served first.
      await link(ofHit['conflict']!, hit, RelationType.CONTRADICTS, 0.2);
      const tieB = await link(hit, ofHit['tieB']!, RelationType.REFERENCES, 0.7);
      const tieA = await link(hit, ofHit['tieA']!, RelationType.CAUSES, 0.7);
      expect(tieA).not.toBe(tieB);
      firstOfTie = tieA < tieB ? 'tieA' : 'tieB';
    });

    const id = (name: string): string => ofHit[name]!.id.id;

    it('serves the contradicts edge first, then the strongest edges', async () => {
      for (const kind of KINDS) {
        const two = await search(plain, kind, { namespace: space, limit: 1, expandRelations: 2 });
        expect(ids(two), kind).toEqual([hit.id.id, id('conflict'), id('strong')]);
        expect(two[1]!.via, kind).toEqual({ seedId: hit.id.id, relationType: 'contradicts', direction: 'incoming' });

        const three = await search(plain, kind, { namespace: space, limit: 1, expandRelations: 3 });
        // Edges of equal strength are served in the order of their relation ids.
        expect(ids(three), kind).toEqual([hit.id.id, id('conflict'), id('strong'), id(firstOfTie)]);
      }
    });

    it('clamps a value above 3 and counts a value that is not a number as 0', async () => {
      for (const kind of KINDS) {
        const count = async (expandRelations: unknown): Promise<number> => {
          const found = await search(plain, kind, { namespace: space, limit: 1, expandRelations } as Options);
          expect(found[0]!.memory.id.id, kind).toBe(hit.id.id);
          return found.length - 1;
        };
        expect(await count(9), kind).toBe(3);
        expect(await count(3), kind).toBe(3);
        expect(await count(1), kind).toBe(1);
        expect(await count(0), kind).toBe(0);
        expect(await count(-2), kind).toBe(0);
        expect(await count('2'), kind).toBe(0);
        expect(await count(Number.NaN), kind).toBe(0);
        expect(await count(null), kind).toBe(0);
        expect(await count(true), kind).toBe(0);
      }
    });

    it('returns at most ten linked memories, served in rank order of the hits', async () => {
      const wide = namespaceOf('total');
      const hits: Memory[] = [];
      for (let rank = 0; rank < 6; rank += 1) {
        const ranked = await add(wide, `ranked note ${rank} [hit]`, rank);
        hits.push(ranked);
        for (let edge = 0; edge < 3; edge += 1) {
          await link(ranked, await addUnranked(wide, `note ${edge} linked to ranked note ${rank}`), RelationType.RELATED_TO, 0.9 - edge * 0.1);
        }
      }
      const hitIds = hits.map((ranked) => ranked.id.id);

      for (const kind of KINDS) {
        const found = await search(plain, kind, { namespace: wide, limit: 6, expandRelations: 3 });
        expect(ids(found).slice(0, 6), kind).toEqual(hitIds);
        expect(found.length, kind).toBe(16);
        expect(linked(found).length, kind).toBe(10);
        expect(seeds(found), kind).toEqual([
          hitIds[0], hitIds[0], hitIds[0],
          hitIds[1], hitIds[1], hitIds[1],
          hitIds[2], hitIds[2], hitIds[2],
          hitIds[3],
        ]);
      }
    });
  });

  it('expands neither a neighbour turn nor a linked memory', async () => {
    const space = namespaceOf('one_hop');
    const hit = await add(space, 'the trip starts in Vienna [hit]', 0, 'sess-hop');
    const neighbour = await addUnranked(space, 'the train leaves at nine [neighbour]', 'sess-hop');
    const ofNeighbour = await addUnranked(space, 'the ticket is in the blue folder [of neighbour]');
    const first = await addUnranked(space, 'the hotel in Vienna is booked [first hop]');
    const secondHop = await addUnranked(space, 'the hotel has a garage [second hop]');
    await link(neighbour, ofNeighbour, RelationType.CONTRADICTS, 1.0);
    await link(hit, first, RelationType.RELATED_TO, 0.5);
    await link(first, secondHop, RelationType.CONTRADICTS, 1.0);

    for (const kind of KINDS) {
      const found = await search(plain, kind, { namespace: space, limit: 1, expandTurns: 1, expandRelations: 3 });
      expect(ids(found), kind).toEqual([hit.id.id, neighbour.id.id, first.id.id]);
      expect(found[1]!.via, kind).toBeUndefined();
    }
  });

  it('keeps the linked memories from the reranker and seeds from the page after the cut', async () => {
    const space = namespaceOf('rerank');
    const candidates: Memory[] = [];
    for (let rank = 0; rank < 5; rank += 1) {
      candidates.push(await add(space, `candidate note [c${rank}]`, rank));
    }
    const ofTop = await addUnranked(space, 'linked to the candidate the reranker puts first [of c3]');
    const ofPool = await addUnranked(space, 'linked to a candidate that the cut removes [of c0]');
    await link(candidates[3]!, ofTop, RelationType.RELATED_TO, 0.5);
    await link(candidates[0]!, ofPool, RelationType.CONTRADICTS, 1.0);
    const provider = stubProvider({ '[c3]': 0.9, '[c4]': 0.8 });
    const reranked = await service({ provider });

    const without = (await reranked.searchByText(QUERY, { namespace: space, limit: 2 })).results;
    expect(ids(without)).toEqual([candidates[3]!.id.id, candidates[4]!.id.id]);
    expect(provider.calls.length).toBe(1);

    provider.calls.length = 0;
    const found = (await reranked.searchByText(QUERY, { namespace: space, limit: 2, expandRelations: 3 })).results;

    expect(provider.calls.length).toBe(1);
    expect(provider.calls[0]!.texts).toEqual(candidates.map((candidate) => candidate.content));
    // The ranked page is the one of the search without the option.
    expect(ids(found).slice(0, 2)).toEqual(ids(without));
    expect(scores(found).slice(0, 2)).toEqual(scores(without));
    // c0 is in the pool and not on the page: its edge is not followed.
    expect(ids(found)).toEqual([candidates[3]!.id.id, candidates[4]!.id.id, ofTop.id.id]);
    expect(found[2]!.via).toEqual({ seedId: candidates[3]!.id.id, relationType: 'related_to', direction: 'outgoing' });
    expect(found[2]!.score).toBeUndefined();
  });

  it('reads the relations of the page with one query and the linked memories with one lookup', async () => {
    const space = namespaceOf('queries');
    const hits: Memory[] = [];
    for (let rank = 0; rank < 10; rank += 1) {
      const ranked = await add(space, `ranked note ${rank} [hit]`, rank);
      hits.push(ranked);
      for (let edge = 0; edge < 2; edge += 1) {
        await link(ranked, await addUnranked(space, `note ${edge} linked to ranked note ${rank}`), RelationType.RELATED_TO, 0.8);
      }
    }

    for (const kind of KINDS) {
      const without = await storeReads(() => search(plain, kind, { namespace: space, limit: 10 }));
      expect(without.result.length, kind).toBe(10);
      expect(without.relationReads, kind).toBe(0);

      const expanded = await storeReads(() => search(plain, kind, { namespace: space, limit: 10, expandRelations: 2 }));
      expect(ids(expanded.result).slice(0, 10), kind).toEqual(hits.map((ranked) => ranked.id.id));
      expect(linked(expanded.result).length, kind).toBe(10);
      expect(expanded.relationReads, kind).toBe(1);
      expect(expanded.memoryLookups - without.memoryLookups, kind).toBe(1);
    }
  });

  it('reads the relations of the graphBoost candidates with one query and keeps their scores', async () => {
    const space = namespaceOf('boost');
    const elsewhere = namespaceOf('boost_other');
    const candidates: Memory[] = [];
    for (let rank = 0; rank < 20; rank += 1) {
      candidates.push(await add(space, `candidate note ${rank}`, rank));
    }
    // Edges of several types, one into another namespace: each counts once for the memories at its ends.
    const outside = await addUnranked(elsewhere, 'a note of another namespace');
    const degree = new Map<string, number>(candidates.map((candidate) => [candidate.id.id, 0]));
    const edge = async (from: Memory, to: Memory, type: RelationType): Promise<void> => {
      await link(from, to, type, 0.5);
      for (const end of [from, to]) {
        if (degree.has(end.id.id)) degree.set(end.id.id, degree.get(end.id.id)! + 1);
      }
    };
    for (let other = 10; other < 19; other += 1) await edge(candidates[4]!, candidates[other]!, RelationType.RELATED_TO);
    await edge(candidates[1]!, candidates[19]!, RelationType.SUPERSEDES);
    await edge(candidates[1]!, candidates[9]!, RelationType.SAME_AS);
    await edge(candidates[1]!, outside, RelationType.CONTRADICTS);
    await edge(outside, candidates[2]!, RelationType.SUPPORTS);
    expect(degree.get(candidates[4]!.id.id)).toBe(9);
    expect(degree.get(candidates[1]!.id.id)).toBe(3);
    expect(degree.get(candidates[2]!.id.id)).toBe(1);
    expect(degree.get(candidates[0]!.id.id)).toBe(0);

    const fused = (await plain.searchByText(QUERY, { namespace: space, limit: 20 })).results;
    expect(ids(fused)).toEqual(candidates.map((candidate) => candidate.id.id));
    // The formula of the boost on `main`: the fused score times 1 + 0.08 × log2(1 + edges), edges capped at 8.
    const boost = (edges: number): number => 1 + 0.08 * Math.log2(1 + Math.min(edges, 8));
    const expected = fused
      .map((result) => ({
        id: result.memory.id.id,
        edges: degree.get(result.memory.id.id)!,
        score: (result.score ?? 0) * boost(degree.get(result.memory.id.id)!),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);
    // The hub, with more than 8 edges, moves ahead of a candidate that is closer to the query.
    expect(expected.map((row) => row.id)).toEqual([0, 1, 2, 4, 3].map((rank) => candidates[rank]!.id.id));

    const boosted = await storeReads(() => (
      plain.searchByText(QUERY, { namespace: space, limit: 5, graphBoost: true, explain: true })
    ));

    expect(ids(boosted.result.results)).toEqual(expected.map((row) => row.id));
    expect(scores(boosted.result.results)).toEqual(expected.map((row) => row.score));
    boosted.result.results.forEach((result, index) => {
      const line = (result.trace ?? []).find((entry) => entry.includes('graph boost'));
      const { edges } = expected[index]!;
      expect(line).toBe(edges > 0 ? `graph boost ×${boost(edges).toFixed(2)} (${edges} typed edges)` : undefined);
    });
    // 20 candidates, one relation read.
    expect(boosted.relationReads).toBe(1);
  });

  it('traces a linked memory with one line that names the hit and the relation type', async () => {
    const space = namespaceOf('explain');
    const hit = await add(space, 'the budget meeting is in room 12 [hit]', 0);
    const other = await addUnranked(space, 'the budget meeting is in room 7 [other]');
    await link(other, hit, RelationType.CONTRADICTS, 0.9);

    for (const kind of KINDS) {
      const found = await search(plain, kind, { namespace: space, limit: 1, expandRelations: 1, explain: true });
      expect(ids(found), kind).toEqual([hit.id.id, other.id.id]);
      // One line, also in the text search, which names its mode on the ranked hits.
      expect(found[1]!.trace!.length, kind).toBe(1);
      const line = found[1]!.trace![0]!;
      expect(line, kind).toContain(hit.id.id);
      expect(line, kind).toContain('contradicts');
      expect(line, kind).not.toContain('room');
      expect(line, kind).not.toContain('[hit]');
      expect(line, kind).not.toContain('[other]');
      // The trace of the hit is the one of the search without the option.
      const without = await search(plain, kind, { namespace: space, limit: 1, explain: true });
      expect(found[0]!.trace, kind).toEqual(without[0]!.trace);
      expect(found[0]!.trace!.length, kind).toBeGreaterThan(0);

      const quiet = await search(plain, kind, { namespace: space, limit: 1, expandRelations: 1 });
      expect(quiet.every((result) => result.trace === undefined), kind).toBe(true);
    }
  });

  it('traces a linked memory with one line when the reranker is skipped', async () => {
    const space = namespaceOf('explain_skip');
    const hit = await add(space, 'the parcel arrives on Thursday [hit]', 0);
    // A pool of one candidate is not sent to the provider.
    await add(space, 'the parcel weighs two kilograms [second]', 1);
    const other = await addUnranked(space, 'the parcel is held at customs [other]');
    await link(hit, other, RelationType.CAUSES, 0.9);
    // A provider that fails: the search keeps the fused order and says so on the ranked hits.
    const failing: RerankProvider = {
      name: 'failing-stub',
      isEnabled: () => true,
      rerank: async () => {
        throw new Error('stub failure');
      },
    };
    const skipped = await service({ provider: failing });

    const found = (await skipped.searchByText(QUERY, { namespace: space, limit: 1, expandRelations: 1, explain: true })).results;

    expect(ids(found)).toEqual([hit.id.id, other.id.id]);
    expect(found[0]!.trace!.some((line) => line.includes('failing-stub'))).toBe(true);
    expect(found[1]!.trace!.length).toBe(1);
    expect(found[1]!.trace![0]).toContain(hit.id.id);
    expect(found[1]!.trace![0]).toContain('causes');
  });

  it('changes nothing with expandRelations 0 or without the option', async () => {
    const space = namespaceOf('off');
    const hit = await add(space, 'the workshop is on Monday [hit]', 0, 'sess-off');
    const neighbour = await addUnranked(space, 'bring a laptop to the workshop [neighbour]', 'sess-off');
    const other = await addUnranked(space, 'the workshop is on Wednesday [other]');
    await link(hit, other, RelationType.CONTRADICTS, 0.9);
    const options = { namespace: space, limit: 1, expandTurns: 1, includeRelations: true, explain: true };

    for (const kind of KINDS) {
      const unset = await search(plain, kind, options);
      const zero = await search(plain, kind, { ...options, expandRelations: 0 });

      expect(ids(unset), kind).toEqual([hit.id.id, neighbour.id.id]);
      expect(ids(zero), kind).toEqual(ids(unset));
      expect(scores(zero), kind).toEqual(scores(unset));
      expect(zero.map((result) => result.trace), kind).toEqual(unset.map((result) => result.trace));
      expect(zero.map((result) => result.memory.relations.map((relation) => relation.id)), kind)
        .toEqual(unset.map((result) => result.memory.relations.map((relation) => relation.id)));
      for (const result of [...unset, ...zero]) expect('via' in result, kind).toBe(false);
    }
  });
});

describe('a linked memory that is left out', () => {
  it('makes room for the next relation of the hit', async () => {
    const space = namespaceOf('refill');
    const hit = await add(space, 'the order was placed on Monday [hit]', 0);
    const withdrawn: Array<{ memory: Memory; relation: string }> = [];
    for (let index = 0; index < 3; index += 1) {
      const memory = await addUnranked(space, `a withdrawn note on the order ${index} [withdrawn]`);
      const relation = await link(hit, memory, RelationType.CONTRADICTS, 1.0);
      await plain.updateMemory(memory.id, { invalidatedAt: new Date() });
      withdrawn.push({ memory, relation });
    }
    const first = await addUnranked(space, 'the order ships on Friday [first]');
    const second = await addUnranked(space, 'the order has three items [second]');
    await link(hit, first, RelationType.RELATED_TO, 0.6);
    await link(second, hit, RelationType.RELATED_TO, 0.4);
    const byRelationId = [...withdrawn].sort((a, b) => (a.relation < b.relation ? -1 : 1));

    for (const kind of KINDS) {
      // The three relations served first lead to withdrawn memories; the next two take their place.
      const current = await search(plain, kind, { namespace: space, limit: 1, expandRelations: 2 });
      expect(ids(current), kind).toEqual([hit.id.id, first.id.id, second.id.id]);

      const all = await search(plain, kind, { namespace: space, limit: 1, expandRelations: 2, includeInvalidated: true });
      expect(ids(all), kind).toEqual([hit.id.id, byRelationId[0]!.memory.id.id, byRelationId[1]!.memory.id.id]);
    }
  });
});

describe('the rules of the expansion', () => {
  const relation = (
    id: string,
    from: [string, string],
    to: [string, string],
    relationType: RelationType,
    strength = 1,
  ): MemoryRelation => ({
    id,
    fromMemory: { namespace: from[0], id: from[1] },
    toMemory: { namespace: to[0], id: to[1] },
    relationType,
    strength,
    bidirectional: false,
    metadata: {},
    createdAt: new Date(0),
  });

  it('reads expandRelations as a whole number from 0 to 3', () => {
    expect([0, 1, 2, 3, 4, 9, Infinity].map(relationExpansionCount)).toEqual([0, 1, 2, 3, 3, 3, 3]);
    expect([-1, -Infinity, 0.9, 2.7, Number.NaN].map(relationExpansionCount)).toEqual([0, 0, 0, 2, 0]);
    expect(['2', true, null, undefined, [2], { valueOf: () => 2 }].map(relationExpansionCount)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('follows a relation only when both ends are in the namespace of the seed and one of them is the seed', () => {
    const candidates = relationCandidates('a', 'seed', [
      relation('r1', ['a', 'seed'], ['b', 'other-namespace'], RelationType.CONTRADICTS),
      relation('r2', ['b', 'other-namespace'], ['a', 'seed'], RelationType.CONTRADICTS),
      relation('r3', ['b', 'seed'], ['a', 'reached-from-a-twin'], RelationType.CONTRADICTS),
      relation('r4', ['a', 'seed'], ['a', 'seed'], RelationType.RELATED_TO),
      relation('r5', ['a', 'unrelated'], ['a', 'also-unrelated'], RelationType.RELATED_TO),
      relation('r6', ['a', 'seed'], ['a', 'superseded'], RelationType.SUPERSEDES),
      relation('r7', ['a', 'duplicate'], ['a', 'seed'], RelationType.SAME_AS),
      relation('r8', ['a', 'seed'], ['a', 'weak'], RelationType.RELATED_TO, 0.2),
      relation('r9', ['a', 'strong'], ['a', 'seed'], RelationType.SUPPORTS, 0.9),
      relation('ra', ['a', 'seed'], ['a', 'strong'], RelationType.CAUSES, 0.5),
      relation('rb', ['a', 'seed'], ['a', 'no-strength'], RelationType.PART_OF, Number.NaN),
      relation('rc', ['a', 'conflict'], ['a', 'seed'], RelationType.CONTRADICTS, 0.1),
    ]);

    expect(candidates).toEqual([
      { memoryId: 'conflict', via: { seedId: 'seed', relationType: 'contradicts', direction: 'incoming' } },
      // Reached by two relations: a candidate once, through the one served first.
      { memoryId: 'strong', via: { seedId: 'seed', relationType: 'supports', direction: 'incoming' } },
      { memoryId: 'weak', via: { seedId: 'seed', relationType: 'related_to', direction: 'outgoing' } },
      { memoryId: 'no-strength', via: { seedId: 'seed', relationType: 'part_of', direction: 'outgoing' } },
    ]);
  });

  it('looks at a bounded number of relations per seed and loads a bounded number of memories', () => {
    const perSeed = 2;
    const window = perSeed * RELATION_EXPANSION_CANDIDATE_FACTOR;
    const seeds = Array.from({ length: 30 }, (_, index) => `seed-${index}`);
    const relations = new Map<string, MemoryRelation[]>(seeds.map((seed) => [
      seed,
      [
        relation(`${seed}-present`, ['a', seed], ['a', 'seed-0'], RelationType.CONTRADICTS),
        relation(`${seed}-shared`, ['a', seed], ['a', 'shared'], RelationType.RELATED_TO, 0.99),
        ...Array.from({ length: 20 }, (_, edge) => (
          relation(`${seed}-${String(edge).padStart(2, '0')}`, ['a', seed], ['a', `${seed}-target-${edge}`], RelationType.RELATED_TO, 0.5)
        )),
      ],
    ]));

    const plan = planRelationExpansion('a', seeds, relations, new Set(seeds), perSeed);

    expect(plan.seeds.length).toBe(seeds.length);
    expect(plan.load.length).toBe(RELATION_EXPANSION_LOAD_MAX);
    expect(new Set(plan.load).size).toBe(plan.load.length);
    // A memory of the result is no candidate and does not use up the window.
    expect(plan.seeds[0]!.map((candidate) => candidate.memoryId)).toEqual([
      'shared',
      ...Array.from({ length: window - 1 }, (_, edge) => `seed-0-target-${edge}`),
    ]);
    // Past the load limit a seed keeps what an earlier seed already loads.
    expect(plan.seeds[29]!.map((candidate) => candidate.memoryId)).toEqual(['shared']);
    expect(plan.seeds.flat().every((candidate) => plan.load.includes(candidate.memoryId))).toBe(true);
    expect(plan.load.some((id) => seeds.includes(id))).toBe(false);
    // With no candidate left out, the seeds that fill the load limit return the most a search returns.
    const served = plan.seeds.filter((candidates) => candidates.length >= perSeed).length * perSeed;
    expect(served).toBeGreaterThanOrEqual(10);
    // The window grows with the number of linked memories per seed.
    for (const count of [1, 3]) {
      const other = planRelationExpansion('a', ['seed-1'], relations, new Set(seeds), count);
      expect(other.seeds[0]!.length).toBe(count * RELATION_EXPANSION_CANDIDATE_FACTOR);
    }
  });
});

describe('the batched relation read of the store', () => {
  it('returns per memory what the read of one memory returns', async () => {
    const space = namespaceOf('batch');
    const other = namespaceOf('batch_other');
    const adapter = new SurrealDBAdapter(connection);
    await adapter.connect();
    try {
      const memories: Memory[] = [];
      for (let index = 0; index < 6; index += 1) memories.push(await addUnranked(space, `note ${index} of the batch`));
      const outside = await addUnranked(other, 'a note of another namespace');
      await copyInto(memories[0]!, other, 'a row of another namespace under the id of note 0');
      await link(memories[0]!, memories[1]!, RelationType.RELATED_TO, 0.5);
      await link(memories[1]!, memories[0]!, RelationType.SUPPORTS, 0.5);
      await link(memories[2]!, memories[2]!, RelationType.RELATED_TO, 0.5);
      await link(memories[3]!, outside, RelationType.CONTRADICTS, 0.5);
      await link(outside, memories[3]!, RelationType.SUPERSEDES, 0.5);
      await link(memories[4]!, memories[0]!, RelationType.SAME_AS, 0.5);
      // An edge of the row that has the id of note 0 in the other namespace: not an edge of note 0.
      await plain.createRelation({ id: memories[0]!.id.id, namespace: other }, outside.id, RelationType.CAUSES, 0.5);
      await plain.createRelation({ id: memories[0]!.id.id, namespace: other }, memories[5]!.id, RelationType.CAUSES, 0.5);

      const requested = [...memories.map((memory) => memory.id.id), 'no-such-memory', memories[0]!.id.id];
      const batched = await adapter.findRelationsByIds(space, requested);

      expect([...batched.keys()].sort()).toEqual([...new Set(requested)].sort());
      for (const id of batched.keys()) {
        const single = await adapter.findRelations({ id, namespace: space });
        const sorted = (relations: MemoryRelation[]): MemoryRelation[] => [...relations].sort((a, b) => (a.id < b.id ? -1 : 1));
        expect(sorted(batched.get(id)!), id).toEqual(sorted(single));
      }
      expect(batched.get(memories[0]!.id.id)!.length).toBe(3);
      expect(batched.get(memories[2]!.id.id)!.length).toBe(1);
      expect(batched.get(memories[3]!.id.id)!.length).toBe(2);
      expect(batched.get(memories[5]!.id.id)!.length).toBe(1);
      expect(batched.get('no-such-memory')).toEqual([]);
      expect((await adapter.findRelationsByIds(space, [])).size).toBe(0);
      // The other namespace has its own relations under the same id.
      const twin = await adapter.findRelationsByIds(other, [memories[0]!.id.id]);
      expect(twin.get(memories[0]!.id.id)!.map((found) => found.relationType).sort()).toEqual(['causes', 'causes']);
    } finally {
      await adapter.disconnect();
    }
  });

  it('reads a list of more than a hundred memories', async () => {
    const space = namespaceOf('batch_wide');
    const adapter = new SurrealDBAdapter(connection);
    await adapter.connect();
    try {
      const hub = await addUnranked(space, 'the hub of a wide batch');
      const requested: string[] = [];
      for (let index = 0; index < 130; index += 1) {
        const spoke = await addUnranked(space, `spoke ${index} of a wide batch`);
        await link(index % 2 === 0 ? hub : spoke, index % 2 === 0 ? spoke : hub, RelationType.RELATED_TO, 0.5);
        requested.push(spoke.id.id);
      }
      // The hub is the last id: its relations lead into every part of the list.
      requested.push(hub.id.id);

      const batched = await adapter.findRelationsByIds(space, requested);

      expect(batched.size).toBe(131);
      expect(batched.get(hub.id.id)!.length).toBe(130);
      expect(new Set(batched.get(hub.id.id)!.map((found) => found.id)).size).toBe(130);
      for (const id of requested.slice(0, 130)) expect(batched.get(id)!.length, id).toBe(1);
    } finally {
      await adapter.disconnect();
    }
  });
});
