/**
 * The rerank stage of the text search (K.19). With a reranker the steps run
 * in a fixed order: candidate pool, filters and resolution, rerank, cut to
 * the page, neighbour turns, relations. Without one the search is unchanged.
 *
 * The store is the embedded one in a temporary directory. The embeddings
 * endpoint and, for the HTTP service, `/rerank` are answered by a replaced
 * `fetch`. All fixtures are synthetic.
 */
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

const dataDir = mkdtempSync(join(tmpdir(), 'nc-rerank-stage-'));
const connection = {
  url: embeddedSurrealUrl(dataDir),
  user: 'root',
  pass: 'root',
  namespace: 'memory',
  database: 'stack',
};
const embedding = { apiKey: 'test-key', baseUrl: 'http://embed.test/v1' };
const run = Date.now();
const namespaceOf = (name: string): string => `rerank_stage_${name}_${run}`;

/** A vector whose similarity to the query falls as `rank` grows. */
function near(rank: number, step = 0.1): number[] {
  const vector = new Array<number>(DIM).fill(0);
  vector[0] = Math.cos(rank * step);
  vector[1] = Math.sin(rank * step);
  return vector;
}
const queryVector = near(0);

const origFetch = globalThis.fetch;
const savedRerankUrl = process.env['RERANK_URL'];
interface RerankRequest { query: string; texts: string[] }
const rerankRequests: RerankRequest[] = [];
let httpScore: (text: string, index: number) => number = () => 0;
let httpFault: 'none' | 'status' | 'hang' = 'none';

function replaceFetch(): void {
  globalThis.fetch = (async (url: unknown, init?: unknown) => {
    const target = String(url);
    if (target.includes('/embeddings')) {
      const body = JSON.parse(String((init as RequestInit).body)) as { input: string[] };
      return {
        ok: true,
        json: async () => ({ data: body.input.map((_, index) => ({ embedding: queryVector, index })) }),
      } as unknown as Response;
    }
    if (target.includes('/rerank')) {
      const body = JSON.parse(String((init as RequestInit).body)) as RerankRequest;
      rerankRequests.push({ query: body.query, texts: body.texts });
      if (httpFault === 'status') return { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
      if (httpFault === 'hang') {
        // Answers only when the service gives up and aborts the request.
        const signal = (init as RequestInit).signal!;
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      return {
        ok: true,
        json: async () => body.texts.map((text, index) => ({ index, score: httpScore(text, index) })),
      } as unknown as Response;
    }
    return origFetch(url as any, init as any);
  }) as typeof fetch;
}

type Scorer = (query: string, texts: string[]) => Promise<number[] | null>;
interface StubProvider extends RerankProvider {
  calls: RerankRequest[];
  answer: Scorer;
}

function stubProvider(name: string, answer: Scorer, timeoutMs?: number): StubProvider {
  const provider: StubProvider = {
    name,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    calls: [],
    answer,
    isEnabled: () => true,
    rerank: (query, texts) => {
      provider.calls.push({ query, texts: [...texts] });
      return provider.answer(query, texts);
    },
  };
  return provider;
}

/** Scores a text by the first marker it holds. Other texts keep their order, below every marker. */
function byMarker(scores: Record<string, number>): Scorer {
  return async (_query, texts) => texts.map((text, index) => {
    const marker = Object.keys(scores).find((key) => text.includes(key));
    return marker ? scores[marker]! : 0.1 - index * 0.001;
  });
}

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

async function add(
  namespace: string,
  content: string,
  rank: number,
  sessionId?: string,
  step?: number,
): Promise<Memory> {
  const memory = await plain.createMemory({
    content,
    memoryType: MemoryType.EPISODIC,
    namespace,
    embedding: near(rank, step),
    ...(sessionId ? { source: { type: 'conversation' as const, sessionId, timestamp: new Date() } } : {}),
  });
  // The turns of a session are ordered by their creation time.
  if (sessionId) await new Promise((resolve) => setTimeout(resolve, 3));
  return memory;
}

const ids = (results: SearchResult[]): string[] => results.map((result) => result.memory.id.id);
const scores = (results: SearchResult[]): Array<number | undefined> => results.map((result) => result.score);
const isSkipLine = (line: string): boolean => line.includes('rerank skipped');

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

beforeAll(async () => {
  delete process.env['RERANK_URL'];
  replaceFetch();
  plain = await service();
});

afterAll(async () => {
  globalThis.fetch = origFetch;
  if (savedRerankUrl !== undefined) process.env['RERANK_URL'] = savedRerankUrl;
  for (const created of services) await created.disconnect().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
});

describe('rerank stage of the text search', () => {
  it('returns the reranked page and, after it, the neighbour turns of the page (HTTP service)', async () => {
    const ns = namespaceOf('http');
    const rank: Record<string, number> = {
      a1: 2, a2: 3, a3: 0, a4: 4, a5: 5,
      b1: 1, b2: 6, b3: 7, b4: 8, b5: 9,
    };
    const turn: Record<string, Memory> = {};
    for (const name of ['a1', 'a2', 'a3', 'a4', 'a5']) {
      turn[name] = await add(ns, `session alpha turn [${name}]`, rank[name]!, 'sess-alpha');
    }
    for (const name of ['b1', 'b2', 'b3', 'b4', 'b5']) {
      turn[name] = await add(ns, `session beta turn [${name}]`, rank[name]!, 'sess-beta');
    }
    const id = (name: string): string => turn[name]!.id.id;

    const fused = await plain.searchByText(QUERY, { namespace: ns, limit: 2 });
    expect(ids(fused.results)).toEqual([id('a3'), id('b1')]);

    const withHttp = await service({ url: 'http://rerank.test' });
    expect(withHttp.getRerankService().isEnabled()).toBe(true);

    httpScore = (text) => (text.includes('[b4]') ? 0.9 : text.includes('[a2]') ? 0.8 : 0.1);
    rerankRequests.length = 0;
    const found = await withHttp.searchByText(QUERY, { namespace: ns, limit: 2, expandTurns: 1 });

    expect(rerankRequests.length).toBe(1);
    expect(rerankRequests[0]!.query).toBe(QUERY);
    expect(rerankRequests[0]!.texts.length).toBe(10);
    // The page of two, then the turns next to b4 and the turns next to a2.
    expect(ids(found.results)).toEqual([id('b4'), id('a2'), id('b3'), id('b5'), id('a1'), id('a3')]);
    expect(scores(found.results)).toEqual([0.9, 0.8, undefined, undefined, undefined, undefined]);
    // The HTTP service is a provider with the name `http`.
    expect((withHttp.getRerankService() as unknown as { name?: string }).name).toBe('http');
  });

  it('expands the page after the rerank and reads the session of no candidate outside it', async () => {
    const ns = namespaceOf('sessions');
    const turn: Record<string, Memory> = {};
    for (let session = 1; session <= 4; session += 1) {
      for (let position = 1; position <= 3; position += 1) {
        const name = `s${session}-${position}`;
        // The middle turn of every session is a close candidate: s1-2, s2-2, s3-2, s4-2.
        const rank = position === 2 ? session - 1 : 3 + session * 2 + position;
        turn[name] = await add(ns, `session ${session} turn [${name}]`, rank, `sess-${session}`);
      }
    }
    const id = (name: string): string => turn[name]!.id.id;
    const provider = stubProvider('stub', byMarker({ '[s3-2]': 0.9 }));
    const reranked = await service({ provider });

    const { result, sessions } = await sessionReads(() => (
      reranked.searchByText(QUERY, { namespace: ns, limit: 1, expandTurns: 1 })
    ));

    expect(provider.calls.length).toBe(1);
    expect(provider.calls[0]!.texts.length).toBe(12);
    expect(ids(result.results)).toEqual([id('s3-2'), id('s3-1'), id('s3-3')]);
    expect(sessions).toEqual(['sess-3']);
  });

  it('sizes the candidate pool from limit and rerankPool', async () => {
    const ns = namespaceOf('pool');
    const TOTAL = 120;
    for (let start = 0; start < TOTAL; start += 30) {
      await Promise.all(Array.from({ length: 30 }, (_, index) => (
        add(ns, `pool memory ${start + index}`, start + index, undefined, 0.012)
      )));
    }
    const provider = stubProvider('stub', byMarker({}));
    const reranked = await service({ provider });

    const poolFor = async (rerankPool?: unknown): Promise<number> => {
      provider.calls.length = 0;
      const found = await reranked.searchByText(QUERY, {
        namespace: ns,
        limit: 10,
        ...(rerankPool !== undefined ? { rerankPool } : {}),
      } as Parameters<MemoryService['searchByText']>[1]);
      expect(found.results.length).toBe(10);
      expect(provider.calls.length).toBe(1);
      return provider.calls[0]!.texts.length;
    };

    expect(await poolFor()).toBe(30);
    expect(await poolFor(40)).toBe(40);
    expect(await poolFor(5)).toBe(10);
    expect(await poolFor(500)).toBe(100);
    expect(await poolFor('40')).toBe(30);
    expect(await poolFor(0)).toBe(30);
    expect(await poolFor(-4)).toBe(30);
    expect(await poolFor(12.5)).toBe(30);
  });

  it('hands the provider the first 1,000 characters of a content', async () => {
    const ns = namespaceOf('cap');
    const long = `[long] ${'x'.repeat(5000)}`.slice(0, 5000);
    const longMemory = await add(ns, long, 0);
    await add(ns, 'a short content [short]', 1);
    const provider = stubProvider('stub', byMarker({ '[long]': 0.9 }));
    const reranked = await service({ provider });

    const found = await reranked.searchByText(QUERY, { namespace: ns, limit: 2 });

    expect(provider.calls.length).toBe(1);
    expect(provider.calls[0]!.texts).toEqual([long.slice(0, 1000), 'a short content [short]']);
    expect(provider.calls[0]!.texts[0]!.length).toBe(1000);
    expect(found.results[0]!.memory.id.id).toBe(longMemory.id.id);
    expect(found.results[0]!.memory.content.length).toBe(5000);
  });

  describe('fallback to the fused order', () => {
    const ns = namespaceOf('fallback');
    const options = { namespace: ns, limit: 2, expandTurns: 1, explain: true };
    let reference: SearchResult[];
    let provider: StubProvider;
    let reranked: MemoryService;

    beforeAll(async () => {
      const rank: Record<string, number> = { f1: 3, f2: 0, f3: 4, g1: 5, g2: 1, g3: 6 };
      for (const name of ['f1', 'f2', 'f3']) await add(ns, `fallback turn [${name}]`, rank[name]!, 'sess-f');
      for (const name of ['g1', 'g2', 'g3']) await add(ns, `fallback turn [${name}]`, rank[name]!, 'sess-g');
      await add(ns, 'fallback single [h]', 2);
      reference = (await plain.searchByText(QUERY, options)).results;
      // f2 and g2 are the page; f1, f3, g1 and g3 are their neighbour turns.
      expect(reference.length).toBe(6);
      provider = stubProvider('flaky', async () => null, 40);
      reranked = await service({ provider });
    });

    async function expectFusedOrder(reason: string): Promise<void> {
      provider.calls.length = 0;
      const started = Date.now();
      const found = (await reranked.searchByText(QUERY, options)).results;
      const elapsed = Date.now() - started;

      expect(provider.calls.length).toBe(1);
      expect(ids(found)).toEqual(ids(reference));
      expect(scores(found)).toEqual(scores(reference));
      for (const result of found) {
        const skipped = (result.trace ?? []).filter(isSkipLine);
        expect(skipped.length).toBe(1);
        expect(skipped[0]).toContain('flaky');
        expect(skipped[0]).toContain(reason);
      }
      expect(found.map((result) => (result.trace ?? []).filter((line) => !isSkipLine(line))))
        .toEqual(reference.map((result) => result.trace));
      expect(elapsed).toBeLessThan(5000);

      // Without explain the result is the same and carries no trace.
      const quiet = (await reranked.searchByText(QUERY, { ...options, explain: false })).results;
      expect(ids(quiet)).toEqual(ids(reference));
      expect(quiet.every((result) => result.trace === undefined)).toBe(true);
    }

    it('when the provider returns null', async () => {
      provider.answer = async () => null;
      await expectFusedOrder('no scores');
    });

    it('when the provider throws', async () => {
      provider.answer = async () => {
        throw new Error('synthetic provider failure');
      };
      await expectFusedOrder('error');
    });

    it('when the provider answers after its timeout', async () => {
      const pending: Array<() => void> = [];
      provider.answer = (_query, texts) => new Promise((resolve) => {
        // Would reverse the order if the search waited for it.
        pending.push(() => resolve(texts.map((_, index) => index)));
      });
      try {
        await expectFusedOrder('timeout');
      } finally {
        for (const answer of pending) answer();
      }
    });

    it('when the provider returns scores it cannot use', async () => {
      provider.answer = async (_query, texts) => texts.slice(1).map((_, index) => index);
      await expectFusedOrder('no scores');
      provider.answer = async (_query, texts) => texts.map(() => Number.NaN);
      await expectFusedOrder('no scores');
    });

    it('when the endpoint of the HTTP service fails or hangs', async () => {
      const withHttp = await service({ url: 'http://rerank.test', timeoutMs: 40 });
      const skipLines = (results: SearchResult[]): string[] => (
        results.map((result) => (result.trace ?? []).filter(isSkipLine).join('|'))
      );
      try {
        httpFault = 'status';
        rerankRequests.length = 0;
        const failed = (await withHttp.searchByText(QUERY, options)).results;
        expect(rerankRequests.length).toBe(1);
        expect(ids(failed)).toEqual(ids(reference));
        expect(scores(failed)).toEqual(scores(reference));
        expect(new Set(skipLines(failed))).toEqual(new Set(['rerank skipped (http: no scores)']));

        httpFault = 'hang';
        rerankRequests.length = 0;
        const started = Date.now();
        const hung = (await withHttp.searchByText(QUERY, options)).results;
        expect(Date.now() - started).toBeLessThan(5000);
        expect(rerankRequests.length).toBe(1);
        expect(ids(hung)).toEqual(ids(reference));
        expect(scores(hung)).toEqual(scores(reference));
        expect(new Set(skipLines(hung))).toEqual(new Set(['rerank skipped (http: timeout)']));
      } finally {
        httpFault = 'none';
      }
    });
  });

  it('skips the provider for rerank: false, an offset above 0, a search by vector and a search without an embedder', async () => {
    const ns = namespaceOf('off');
    const marked = await add(ns, 'switch memory [m1] findable', 3);
    await add(ns, 'switch memory [m2]', 0);
    await add(ns, 'switch memory [m3]', 1);
    await add(ns, 'switch memory [m4]', 2);
    await add(ns, 'switch memory [m5]', 4);
    const provider = stubProvider('stub', byMarker({ '[m1]': 0.9 }));
    const reranked = await service({ provider });

    // Control: the same search with the stage on reaches the provider and reorders.
    const control = await reranked.searchByText(QUERY, { namespace: ns, limit: 3 });
    expect(provider.calls.length).toBe(1);
    expect(control.results[0]!.memory.id.id).toBe(marked.id.id);

    const same = async (options: Parameters<MemoryService['searchByText']>[1]): Promise<void> => {
      const expected = await plain.searchByText(QUERY, options);
      const actual = await reranked.searchByText(QUERY, options);
      expect(ids(actual.results)).toEqual(ids(expected.results));
      expect(scores(actual.results)).toEqual(scores(expected.results));
      expect(actual.results.map((result) => result.trace)).toEqual(expected.results.map((result) => result.trace));
      expect(actual.mode).toBe(expected.mode);
      expect(actual.results.length).toBeGreaterThan(0);
    };
    await same({ namespace: ns, limit: 3, rerank: false, explain: true });
    await same({ namespace: ns, limit: 3, rerank: false });
    await same({ namespace: ns, limit: 2, offset: 2, explain: true });
    await same({ namespace: ns, limit: 2, offset: 1 });

    const byVector = await reranked.vectorSearch({ namespace: ns, vector: queryVector, limit: 3 });
    expect(ids(byVector)).toEqual(ids(await plain.vectorSearch({ namespace: ns, vector: queryVector, limit: 3 })));

    const noEmbedder = await service({ provider }, false);
    const substring = await noEmbedder.searchByText('findable', { namespace: ns, limit: 3 });
    expect(substring.mode).toBe('text');
    expect(ids(substring.results)).toEqual([marked.id.id]);

    expect(provider.calls.length).toBe(1);
  });

  it('keeps invalidated memories from the provider and hands it the current version with resolveToCurrent', async () => {
    const ns = namespaceOf('temporal');
    const old = await add(ns, 'plan version one [old]', 0);
    const gone = await add(ns, 'withdrawn note [gone]', 1);
    const other = await add(ns, 'unrelated note [other]', 2);
    const extra = await add(ns, 'second unrelated note [extra]', 3);
    const current = await add(ns, 'plan version two [current]', 5);
    // The edge exists, but the old version is not marked as invalidated.
    await plain.createRelation(current.id, old.id, RelationType.SUPERSEDES, 0.9, false, { test: true });
    await plain.updateMemory(gone.id, { invalidatedAt: new Date() });
    const provider = stubProvider('stub', byMarker({ '[other]': 0.9 }));
    const reranked = await service({ provider });

    const found = await reranked.searchByText(QUERY, { namespace: ns, limit: 2 });
    expect(provider.calls.length).toBe(1);
    expect(provider.calls[0]!.texts).toEqual([old.content, other.content, extra.content, current.content]);
    expect(ids(found.results)).toEqual([other.id.id, old.id.id]);

    provider.calls.length = 0;
    const resolved = await reranked.searchByText(QUERY, { namespace: ns, limit: 2, resolveToCurrent: true });
    expect(provider.calls.length).toBe(1);
    expect(provider.calls[0]!.texts).toEqual([current.content, other.content, extra.content]);
    expect(ids(resolved.results)).toEqual([other.id.id, current.id.id]);
  });

  it('returns the relations of the page and of its neighbour turns', async () => {
    const ns = namespaceOf('relations');
    const x = await add(ns, 'standalone fact [x]', 0);
    const y = await add(ns, 'standalone fact [y]', 5);
    const r1 = await add(ns, 'related turn [r1]', 2, 'sess-r');
    const r2 = await add(ns, 'related turn [r2]', 1, 'sess-r');
    const r3 = await add(ns, 'related turn [r3]', 3, 'sess-r');
    const ofPage = await plain.createRelation(r2.id, x.id, RelationType.REFERENCES, 0.8);
    const ofNeighbour = await plain.createRelation(r3.id, y.id, RelationType.SUPPORTS, 0.7);
    const provider = stubProvider('stub', byMarker({ '[r2]': 0.9 }));
    const reranked = await service({ provider });

    const found = await reranked.searchByText(QUERY, {
      namespace: ns,
      limit: 1,
      expandTurns: 1,
      includeRelations: true,
    });

    expect(provider.calls.length).toBe(1);
    expect(ids(found.results)).toEqual([r2.id.id, r1.id.id, r3.id.id]);
    const relationIds = found.results.map((result) => result.memory.relations.map((relation) => relation.id));
    expect(relationIds).toEqual([[ofPage.id], [], [ofNeighbour.id]]);
  });

  it('traces a reranked result with the provider name and its score', async () => {
    const ns = namespaceOf('explain');
    await add(ns, 'explain memory [e1]', 0);
    const second = await add(ns, 'explain memory [e2]', 1);
    const provider = stubProvider('stub-model', byMarker({ '[e2]': 0.9, '[e1]': 0.25 }));
    const reranked = await service({ provider });

    const found = await reranked.searchByText(QUERY, { namespace: ns, limit: 2, explain: true });

    expect(ids(found.results)[0]).toBe(second.id.id);
    const line = (result: SearchResult): string | undefined => (
      (result.trace ?? []).find((entry) => entry.includes('rerank') && entry.includes('stub-model'))
    );
    expect(line(found.results[0]!)).toContain('0.900');
    expect(line(found.results[1]!)).toContain('0.250');
    expect(found.results.some((result) => (result.trace ?? []).some(isSkipLine))).toBe(false);

    const quiet = await reranked.searchByText(QUERY, { namespace: ns, limit: 2 });
    expect(quiet.results.every((result) => result.trace === undefined)).toBe(true);
  });

  it('hands the provider texts of the searched namespace only', async () => {
    const searched = namespaceOf('tenant_a');
    const foreign = namespaceOf('tenant_b');
    const shared = ['shared content one', 'shared content two', 'shared content three'];
    for (const [index, content] of shared.entries()) {
      await add(searched, content, index + 1);
      await add(foreign, content, index);
    }
    await add(searched, 'only in the searched namespace', 4);
    await add(foreign, 'only in the foreign namespace', 0);
    await add(foreign, 'also only in the foreign namespace', 5);
    const provider = stubProvider('stub', byMarker({}));
    const reranked = await service({ provider });

    const found = await reranked.searchByText(QUERY, { namespace: searched, limit: 3 });

    expect(provider.calls.length).toBe(1);
    expect(provider.calls[0]!.texts).toEqual([...shared, 'only in the searched namespace']);
    expect(found.results.length).toBe(3);
    expect(found.results.every((result) => result.memory.id.namespace === searched)).toBe(true);
  });
});
