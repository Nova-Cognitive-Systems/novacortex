/**
 * K.27: a text search over several queries with one page step.
 *
 * `fuseRankedPages` fuses ranked pages by reciprocal rank. `searchByQueries`
 * runs each query through the ranking of `searchByText`, fuses the pages and
 * runs the page steps once. It needs a namespace and never reads another one.
 *
 * The store is the embedded one in a temporary directory. The embeddings
 * endpoint is answered by a replaced `fetch`. All fixtures are synthetic.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as core from '../../packages/core/src/index.js';
import {
  MemoryService,
  MemoryType,
  acquireSurrealHandle,
  embeddedSurrealUrl,
  type Memory,
  type RerankProvider,
  type SearchResult,
} from '../../packages/core/src/index.js';

const DIM = 8;
const dataDir = mkdtempSync(join(tmpdir(), 'nc-multi-query-'));
const connection = {
  url: embeddedSurrealUrl(dataDir),
  user: 'root',
  pass: 'root',
  namespace: 'memory',
  database: 'stack',
};
const embedding = { apiKey: 'test-key', baseUrl: 'http://embed.test/v1' };
const run = Date.now();
const namespaceOf = (name: string): string => `multi_query_${name}_${run}`;

const axis = (i: number): number[] => Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0));
/** A vector in the plane of two axes whose similarity to the first axis falls as `rank` grows. */
function near(first: number, second: number, rank: number, step = 0.02): number[] {
  const vector = new Array<number>(DIM).fill(0);
  vector[first] = Math.cos(rank * step);
  vector[second] = Math.sin(rank * step);
  return vector;
}

/** The query words are in no stored text, so the fused order of one query is the order of the vectors. */
const Q_ALPHA = 'qalphaword';
const Q_BETA = 'qbetaword';
const Q_GAMMA = 'qgammaword';
const QUERY_VECTORS: Record<string, number[]> = { [Q_ALPHA]: axis(0), [Q_BETA]: axis(1), [Q_GAMMA]: axis(2) };

const origFetch = globalThis.fetch;
/** Every request to the embeddings endpoint, as the list of its input texts. */
const embeddingRequests: string[][] = [];

function replaceFetch(): void {
  globalThis.fetch = (async (url: unknown, init?: unknown) => {
    if (String(url).includes('/embeddings')) {
      const body = JSON.parse(String((init as RequestInit).body)) as { input: string[] };
      embeddingRequests.push([...body.input]);
      return {
        ok: true,
        json: async () => ({
          data: body.input.map((text, index) => ({ embedding: QUERY_VECTORS[text] ?? axis(7), index })),
        }),
      } as unknown as Response;
    }
    return origFetch(url as any, init as any);
  }) as typeof fetch;
}

interface MultiQueryResult extends SearchResult {
  queries: string[];
}
type SearchByQueries = (
  queries: string[],
  options: Record<string, unknown>,
) => Promise<{ results: MultiQueryResult[]; mode: 'hybrid' | 'semantic' | 'text' }>;

interface FusedResult extends SearchResult {
  pages: number[];
  ranks: number[];
}
type FuseRankedPages = (
  pages: ReadonlyArray<ReadonlyArray<SearchResult>>,
  options: { limit: number; explain?: boolean },
) => FusedResult[];

const fuse = (): FuseRankedPages => {
  const found = (core as unknown as { fuseRankedPages?: FuseRankedPages }).fuseRankedPages;
  expect(typeof found, 'missing functionality: the core does not export fuseRankedPages').toBe('function');
  return found!;
};

const byQueries = (service: MemoryService): SearchByQueries => {
  const method = (service as unknown as { searchByQueries?: SearchByQueries }).searchByQueries;
  expect(typeof method, 'missing functionality: MemoryService has no method searchByQueries').toBe('function');
  return method!.bind(service);
};

const services: MemoryService[] = [];

async function service(rerank?: unknown, withEmbedder = true): Promise<MemoryService> {
  const created = new MemoryService({
    surrealdb: connection,
    vectorStore: { kind: 'surreal', dimension: DIM },
    embedding: withEmbedder ? embedding : { useEnvFallback: false },
    ...(rerank ? { rerank } : {}),
  } as ConstructorParameters<typeof MemoryService>[0]);
  await created.connect();
  services.push(created);
  return created;
}

let plain: MemoryService;

async function add(namespace: string, content: string, vector: number[], sessionId?: string): Promise<Memory> {
  const memory = await plain.createMemory({
    content,
    memoryType: MemoryType.EPISODIC,
    namespace,
    embedding: vector,
    ...(sessionId ? { source: { type: 'conversation' as const, sessionId, timestamp: new Date() } } : {}),
  });
  // The turns of a session are ordered by their creation time.
  if (sessionId) await new Promise((resolve) => setTimeout(resolve, 3));
  return memory;
}

const ids = (results: SearchResult[]): string[] => results.map((result) => result.memory.id.id);

/** Counts the session reads of the store while `work` runs. */
async function sessionReads<T>(work: () => Promise<T>): Promise<{ result: T; sessions: string[] }> {
  type Query = (statement: string, bindings?: Record<string, unknown>) => PromiseLike<unknown[]>;
  const handle = await acquireSurrealHandle(connection);
  const db = handle.db as unknown as { query: Query };
  const original = db.query;
  const sessions: string[] = [];
  db.query = (statement, bindings) => {
    if (statement.includes('metadata.source.sessionId = $sessionId')) {
      sessions.push(String(bindings?.['sessionId']));
    }
    return original.call(handle.db, statement, bindings);
  };
  try {
    return { result: await work(), sessions };
  } finally {
    db.query = original;
    await handle.release();
  }
}

/** A search result with nothing but an id, for the pure function. */
function hit(id: string, score = 0.5, trace?: string[]): SearchResult {
  return {
    memory: { id: { id, namespace: 'fuse' }, content: `content of ${id}` } as unknown as Memory,
    score,
    ...(trace ? { trace } : {}),
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

beforeAll(async () => {
  replaceFetch();
  plain = await service();
});

afterAll(async () => {
  globalThis.fetch = origFetch;
  for (const created of services) await created.disconnect().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
});

describe('fuseRankedPages', () => {
  it('ranks a memory on two pages above a memory with the same best rank on one page', () => {
    const fused = fuse()(
      [
        [hit('only-first'), hit('both')],
        [hit('both'), hit('only-second')],
      ],
      { limit: 10 },
    );
    // `both` has the best rank 1 on the second page, as `only-first` has on the first.
    expect(ids(fused)).toEqual(['both', 'only-first', 'only-second']);
    expect(fused[0]!.pages).toEqual([0, 1]);
    expect(fused[0]!.ranks).toEqual([2, 1]);
    expect(fused[1]!.pages).toEqual([0]);
    expect(fused[1]!.ranks).toEqual([1]);
  });

  it('scores a result with the sum of its reciprocal ranks, with the constant 60', () => {
    const fused = fuse()(
      [
        [hit('only-first'), hit('both')],
        [hit('both'), hit('only-second')],
      ],
      { limit: 10 },
    );
    expect(fused[0]!.score).toBeCloseTo(1 / 62 + 1 / 61, 12);
    expect(fused[1]!.score).toBeCloseTo(1 / 61, 12);
    expect(fused[2]!.score).toBeCloseTo(1 / 62, 12);
  });

  it('orders a tie by the better best rank and then by the smaller memory id', () => {
    const fused = fuse()(
      [
        [hit('m-delta'), hit('m-bravo')],
        [hit('m-alpha'), hit('m-charlie')],
        [hit('m-echo')],
      ],
      { limit: 10 },
    );
    // Three results with rank 1 on one page each, then two with rank 2.
    expect(ids(fused)).toEqual(['m-alpha', 'm-delta', 'm-echo', 'm-bravo', 'm-charlie']);
  });

  it('cuts the fused page to the smaller of 50 and one and a half times the limit, rounded up', () => {
    const page = (prefix: string, length: number): SearchResult[] =>
      Array.from({ length }, (_, index) => hit(`${prefix}-${String(index).padStart(3, '0')}`));
    expect(fuse()([page('a', 10), page('b', 10)], { limit: 4 })).toHaveLength(6);
    expect(fuse()([page('a', 10), page('b', 10)], { limit: 3 })).toHaveLength(5);
    expect(fuse()([page('a', 40), page('b', 40)], { limit: 40 })).toHaveLength(50);
    expect(fuse()([page('a', 2), page('b', 1)], { limit: 10 })).toHaveLength(3);
  });

  it('does not change its input', () => {
    const pages = deepFreeze([
      [hit('one', 0.9, ['first trace line']), hit('two', 0.8, ['first trace line'])],
      [hit('two', 0.7, ['second trace line']), hit('three', 0.6, ['second trace line'])],
    ]);
    const before = JSON.stringify(pages);
    const fused = fuse()(pages, { limit: 10, explain: true });
    expect(JSON.stringify(pages)).toBe(before);
    expect(ids(fused)).toEqual(['two', 'one', 'three']);
  });

  it('names the queries and the ranks in a trace line when explain is set, and adds no trace without it', () => {
    const pages = [
      [hit('one', 0.9, ['line of page one']), hit('two', 0.8, ['line of page one'])],
      [hit('two', 0.7, ['line of page two'])],
    ];
    const explained = fuse()(pages, { limit: 10, explain: true });
    const two = explained.find((result) => result.memory.id.id === 'two')!;
    // The trace of the best rank is kept, and one line of the fusion follows it.
    expect(two.trace?.[0]).toBe('line of page two');
    const line = two.trace?.[two.trace.length - 1] ?? '';
    expect(line).toContain('query 1 rank 2');
    expect(line).toContain('query 2 rank 1');
    expect(line).toContain('60');

    const plainPages = [[hit('one'), hit('two')], [hit('two')]];
    for (const result of fuse()(plainPages, { limit: 10 })) expect(result.trace).toBeUndefined();
  });
});

describe('searchByQueries', () => {
  it('with one query returns what searchByText returns: ids, order, scores and traces', async () => {
    const ns = namespaceOf('single');
    for (let turn = 1; turn <= 5; turn += 1) {
      await add(ns, `single session turn ${turn}`, turn === 3 ? axis(0) : near(0, 5, 20 + turn), 'sess-single');
    }
    await add(ns, 'a loose memory of the single namespace', near(0, 4, 3));

    const options = { namespace: ns, limit: 2, expandTurns: 1, explain: true };
    const text = await plain.searchByText(Q_ALPHA, options);
    const multi = await byQueries(plain)([Q_ALPHA], options);

    expect(multi.mode).toBe(text.mode);
    expect(ids(multi.results)).toEqual(ids(text.results));
    expect(multi.results.map((result) => result.score)).toEqual(text.results.map((result) => result.score));
    expect(multi.results.map((result) => result.trace)).toEqual(text.results.map((result) => result.trace));
    expect(text.results.length).toBeGreaterThan(2);
    // The ranked hits name the query; a neighbour turn was found by no query.
    expect(multi.results[0]!.queries).toEqual([Q_ALPHA]);
    expect(multi.results[multi.results.length - 1]!.queries).toEqual([]);
  });

  it('puts the best turn of each of three queries on the fused page and names the queries that found it', async () => {
    const ns = namespaceOf('three');
    const alpha = await add(ns, 'the turn about the first matter', axis(0));
    const beta = await add(ns, 'the turn about the second matter', axis(1));
    const gamma = await add(ns, 'the turn about the third matter', axis(2));
    // The second place of each query is a turn of its own.
    await add(ns, 'a second turn about the first matter', near(0, 5, 40));
    await add(ns, 'a second turn about the second matter', near(1, 5, 40));
    await add(ns, 'a second turn about the third matter', near(2, 5, 40));
    for (let filler = 0; filler < 4; filler += 1) await add(ns, `filler turn ${filler}`, near(6, 7, filler));

    const found = await byQueries(plain)([Q_ALPHA, Q_BETA, Q_GAMMA], { namespace: ns, limit: 2 });
    const byId = new Map(found.results.map((result) => [result.memory.id.id, result]));

    expect(found.mode).not.toBe('text');
    // Three pages of two, cut to one and a half times the limit.
    expect(found.results).toHaveLength(3);
    expect(byId.get(alpha.id.id)?.queries).toEqual([Q_ALPHA]);
    expect(byId.get(beta.id.id)?.queries).toEqual([Q_BETA]);
    expect(byId.get(gamma.id.id)?.queries).toEqual([Q_GAMMA]);
    for (const result of found.results) expect(result.score).toBeCloseTo(1 / 61, 12);
  });

  it('puts a turn that two queries found above the turns of one query, with both queries named', async () => {
    const ns = namespaceOf('shared');
    const first = await add(ns, 'the turn of the first query', axis(0));
    const second = await add(ns, 'the turn of the second query', axis(1));
    const shared = await add(ns, 'a turn close to both queries', near(0, 1, 30));
    await add(ns, 'a turn far from both queries', near(6, 7, 1));

    const found = await byQueries(plain)([Q_ALPHA, Q_BETA], { namespace: ns, limit: 2, explain: true });

    expect(ids(found.results).slice(0, 1)).toEqual([shared.id.id]);
    expect(ids(found.results).slice(1).sort()).toEqual([first.id.id, second.id.id].sort());
    const both = found.results[0]!;
    expect(both.queries).toEqual([Q_ALPHA, Q_BETA]);
    // The score of a fused result is its fusion value.
    expect(both.score).toBeCloseTo(2 / 62, 12);
    expect(both.trace?.some((line) => line.includes('query 1 rank 2') && line.includes('query 2 rank 2'))).toBe(true);
  });

  it('embeds the queries of one call in one request', async () => {
    const ns = namespaceOf('batch');
    await add(ns, 'a turn of the batch namespace', axis(0));
    const before = embeddingRequests.length;
    await byQueries(plain)([`${Q_ALPHA} batch`, `${Q_BETA} batch`, `${Q_GAMMA} batch`], { namespace: ns, limit: 2 });
    const sent = embeddingRequests.slice(before);
    expect(sent).toEqual([[`${Q_ALPHA} batch`, `${Q_BETA} batch`, `${Q_GAMMA} batch`]]);
  });

  it('returns the neighbour turns of the fused page once, after the page, and reads a session once', async () => {
    const ns = namespaceOf('turns');
    const turns: Memory[] = [];
    // One session whose turns 2 and 4 are the best turns of two queries; turn 3 is a neighbour of both.
    const vectors = [near(6, 7, 1), axis(0), near(6, 7, 2), axis(1), near(6, 7, 3)];
    for (let turn = 0; turn < vectors.length; turn += 1) {
      turns.push(await add(ns, `turns session turn ${turn + 1}`, vectors[turn]!, 'sess-turns'));
    }
    const other = await add(ns, 'a turn of another session', axis(2), 'sess-other');
    // The second place of each query is a turn without a session.
    await add(ns, 'a loose turn near the first query', near(0, 5, 40));
    await add(ns, 'a loose turn near the second query', near(1, 5, 40));
    await add(ns, 'a loose turn near the third query', near(2, 5, 40));

    const { result, sessions } = await sessionReads(() =>
      byQueries(plain)([Q_ALPHA, Q_BETA, Q_GAMMA], { namespace: ns, limit: 2, expandTurns: 1 }),
    );
    const page = result.results.filter((entry) => entry.queries.length > 0);
    const neighbours = result.results.filter((entry) => entry.queries.length === 0);

    // The page comes first, the neighbours after it.
    expect(result.results.slice(0, page.length)).toEqual(page);
    expect(ids(page).sort()).toEqual([turns[1]!.id.id, turns[3]!.id.id, other.id.id].sort());
    expect(ids(neighbours).sort()).toEqual([turns[0]!.id.id, turns[2]!.id.id, turns[4]!.id.id].sort());
    // Each memory once, although turn 3 is a neighbour of two hits.
    expect(new Set(ids(result.results)).size).toBe(result.results.length);
    // One read per session, not one per query.
    expect(sessions.slice().sort()).toEqual(['sess-other', 'sess-turns']);
  });

  it('reranks each query against its own text', async () => {
    const ns = namespaceOf('rerank');
    await add(ns, 'rerank turn one', axis(0));
    await add(ns, 'rerank turn two', axis(1));
    await add(ns, 'rerank turn three', axis(2));
    const calls: Array<{ query: string; texts: string[] }> = [];
    const provider: RerankProvider = {
      name: 'stub',
      isEnabled: () => true,
      rerank: async (query, texts) => {
        calls.push({ query, texts: [...texts] });
        return texts.map((_, index) => 1 - index * 0.01);
      },
    };
    const reranking = await service({ provider });

    const found = await byQueries(reranking)([Q_ALPHA, Q_BETA, Q_GAMMA], { namespace: ns, limit: 2 });

    // One rerank call per query, each with the text of that query.
    expect(calls.map((call) => call.query).sort()).toEqual([Q_ALPHA, Q_BETA, Q_GAMMA].sort());
    for (const call of calls) expect(call.texts.length).toBeGreaterThan(0);
    expect(found.results.length).toBeGreaterThan(0);
  });

  it('never returns a memory of another namespace, and rejects a call without a namespace', async () => {
    const nsA = namespaceOf('iso_a');
    const nsB = namespaceOf('iso_b');
    const inA = await add(nsA, 'isolation turn of namespace a', near(0, 1, 40));
    const inB = await add(nsB, 'isolation turn of namespace b', axis(0), 'sess-iso');
    await add(nsB, 'isolation neighbour of namespace b', axis(1), 'sess-iso');

    const found = await byQueries(plain)([Q_ALPHA, Q_BETA, Q_GAMMA], {
      namespace: nsA,
      limit: 10,
      expandTurns: 2,
      includeRelations: true,
    });
    expect(ids(found.results)).toEqual([inA.id.id]);
    expect(found.results.every((result) => result.memory.id.namespace === nsA)).toBe(true);
    expect(ids(found.results)).not.toContain(inB.id.id);

    await expect(byQueries(plain)([Q_ALPHA, Q_BETA], { limit: 10 })).rejects.toThrow(/namespace/i);
    await expect(byQueries(plain)([Q_ALPHA, Q_BETA], { namespace: '', limit: 10 })).rejects.toThrow(/namespace/i);
    await expect(byQueries(plain)([Q_ALPHA], { limit: 10 })).rejects.toThrow(/namespace/i);
  });

  it('rejects six queries, no query and an empty query text', async () => {
    const ns = namespaceOf('limits');
    const six = ['one q', 'two q', 'three q', 'four q', 'five q', 'six q'];
    await expect(byQueries(plain)(six, { namespace: ns })).rejects.toThrow();
    await expect(byQueries(plain)([], { namespace: ns })).rejects.toThrow();
    await expect(byQueries(plain)([Q_ALPHA, '   '], { namespace: ns })).rejects.toThrow();
    await expect(byQueries(plain)([''], { namespace: ns })).rejects.toThrow();
    // Five queries are the most a call may have.
    const five = await byQueries(plain)(six.slice(0, 5), { namespace: ns });
    expect(five.results).toEqual([]);
  });

  it('returns a page of at most 50 for a limit of 40 with two queries', async () => {
    const ns = namespaceOf('cut');
    for (let index = 0; index < 32; index += 1) {
      await add(ns, `cut turn first group ${index}`, near(0, 2, index));
      await add(ns, `cut turn second group ${index}`, near(1, 3, index));
    }
    const found = await byQueries(plain)([Q_ALPHA, Q_BETA], { namespace: ns, limit: 40 });
    expect(found.results.length).toBe(50);
    expect(new Set(ids(found.results)).size).toBe(50);
    // The best turn of each query is on the fused page.
    const contents = found.results.map((result) => result.memory.content);
    expect(contents).toContain('cut turn first group 0');
    expect(contents).toContain('cut turn second group 0');
  }, 120000);

  it('returns the result of the first query in the mode of the substring match when there is no embedder', async () => {
    const ns = namespaceOf('text');
    const first = await add(ns, 'substring match probe kestrel', axis(0));
    await add(ns, 'substring match probe heron', axis(1));
    const noEmbedder = await service(undefined, false);

    const found = await byQueries(noEmbedder)(['probe kestrel', 'probe heron'], { namespace: ns, limit: 5 });
    const text = await noEmbedder.searchByText('probe kestrel', { namespace: ns, limit: 5 });

    expect(found.mode).toBe('text');
    expect(ids(found.results)).toEqual(ids(text.results));
    expect(ids(found.results)).toEqual([first.id.id]);
  });
});
