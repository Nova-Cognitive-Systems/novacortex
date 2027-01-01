/**
 * VectorStore contract (K.3).
 *
 * Runs against the SurrealDB implementation on an embedded engine in a
 * throwaway data directory. All data is synthetic and deterministic.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InMemoryJobSink,
  MemoryService,
  MemoryType,
  SurrealDBAdapter,
  SurrealVectorStore,
  VectorDimensionError,
  acquireSurrealHandle,
  embeddedSurrealUrl,
  type Hit,
  type MemoryId,
  type VectorItem,
  type VectorStore,
} from '@novacortex/core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'fixtures');
const REPO_ROOT = path.resolve(HERE, '../..');

const tempDirs: string[] = [];
function tempDataDir(label: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `nc-k3-${label}-`));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random: () => number): number {
  const u = Math.max(random(), 1e-12);
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function normalize(vector: number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

const axis = (dim: number, i: number): number[] => Array.from({ length: dim }, (_, j) => (j === i ? 1 : 0));

function openStore(dataDir: string, options: Record<string, unknown> = {}): SurrealVectorStore {
  return new SurrealVectorStore({
    connection: { url: embeddedSurrealUrl(dataDir), namespace: 'contract', database: 'main' },
    ...options,
  });
}

const tail = (text: string, max = 6000): string =>
  text.length > max ? `[... ${text.length - max} characters cut ...]\n${text.slice(-max)}` : text;

/**
 * Runs a fixture in a child process and returns the JSON object of its last
 * stdout line. `report` holds what the child did (exit code, signal, stdout,
 * stderr); a failed run throws it, and the assertions on the result carry it
 * as their message, so a failure shows what the child printed.
 */
function runChild(args: string[], env?: NodeJS.ProcessEnv): { result: Record<string, unknown>; report: string } {
  const started = Date.now();
  const child = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
    ...(env ? { env } : {}),
  });
  const stdout = child.stdout ?? '';
  const stderr = child.stderr ?? '';
  const report = [
    `child process: node ${args.map((arg) => path.relative(REPO_ROOT, arg) || arg).join(' ')}`,
    `exit code: ${child.status}, signal: ${child.signal}, duration: ${Date.now() - started} ms`,
    ...(child.error ? [`spawn error: ${child.error.message}`] : []),
    '--- child stdout ---',
    tail(stdout),
    '--- child stderr ---',
    tail(stderr),
    '--- end of child output ---',
  ].join('\n');
  if (child.error || child.status !== 0) {
    throw new Error(`the child process did not exit with code 0\n${report}`);
  }
  let result: unknown;
  try {
    result = JSON.parse(stdout.trim().split('\n').pop() ?? '');
  } catch {
    result = undefined;
  }
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    throw new Error(`the last stdout line of the child process is not a JSON object\n${report}`);
  }
  return { result: result as Record<string, unknown>, report };
}

const ids = (hits: Hit[]): string[] => hits.map((hit) => hit.id);

describe('VectorStore contract: basic operations', () => {
  const DIM = 8;
  let store: SurrealVectorStore;

  beforeAll(async () => {
    store = openStore(tempDataDir('basic'), { dimension: DIM });
    await store.connect();
  });

  afterAll(async () => {
    await store.close();
  });

  it('satisfies the VectorStore interface', () => {
    const contract: VectorStore = store;
    for (const method of ['upsert', 'delete', 'denseSearch', 'lexicalSearch', 'count', 'filterByTime', 'reindex'] as const) {
      expect(typeof contract[method]).toBe('function');
    }
  });

  it('upserts entries and finds them by vector and by text', async () => {
    await store.upsert([
      { id: 'a1', namespace: 'alpha', vector: axis(DIM, 0), text: 'deployment pipeline notes', meta: { kind: 'note' } },
      { id: 'a2', namespace: 'alpha', vector: axis(DIM, 1), text: 'zebrafish embryo research', meta: { kind: 'paper' } },
    ]);
    expect(await store.count('alpha')).toBe(2);
    expect(await store.count()).toBe(2);

    const dense = await store.denseSearch({ vector: axis(DIM, 1), namespace: 'alpha', limit: 5 });
    expect(dense[0]).toMatchObject({
      id: 'a2',
      namespace: 'alpha',
      text: 'zebrafish embryo research',
      meta: { kind: 'paper' },
    });
    expect(dense[0]!.score).toBeCloseTo(1, 5);

    const lexical = await store.lexicalSearch({ text: 'zebrafish', namespace: 'alpha', limit: 5 });
    expect(ids(lexical)).toEqual(['a2']);
    expect(lexical[0]!.score).toBeGreaterThan(0);
    expect(await store.lexicalSearch({ text: 'axolotl', namespace: 'alpha', limit: 5 })).toEqual([]);
  });

  it('overwrites an entry with the same id', async () => {
    await store.upsert([
      { id: 'a2', namespace: 'alpha', vector: axis(DIM, 2), text: 'axolotl regeneration study', meta: { kind: 'study' } },
    ]);
    expect(await store.count('alpha')).toBe(2);

    const dense = await store.denseSearch({ vector: axis(DIM, 2), namespace: 'alpha', limit: 1 });
    expect(dense[0]).toMatchObject({ id: 'a2', text: 'axolotl regeneration study', meta: { kind: 'study' } });

    const oldAxis = await store.denseSearch({ vector: axis(DIM, 1), namespace: 'alpha', limit: 5 });
    expect(oldAxis.every((hit) => hit.score < 0.5)).toBe(true);

    expect(await store.lexicalSearch({ text: 'zebrafish', namespace: 'alpha', limit: 5 })).toEqual([]);
    expect(ids(await store.lexicalSearch({ text: 'axolotl', namespace: 'alpha', limit: 5 }))).toEqual(['a2']);
  });

  it('deletes entries by id', async () => {
    await store.upsert([
      { id: 'a3', namespace: 'alpha', vector: axis(DIM, 3), text: 'temporary quokka entry', meta: {} },
    ]);
    expect(await store.count('alpha')).toBe(3);

    await store.delete(['a3', 'does-not-exist']);
    expect(await store.count('alpha')).toBe(2);
    expect(ids(await store.denseSearch({ vector: axis(DIM, 3), namespace: 'alpha', limit: 10 }))).not.toContain('a3');
    expect(await store.lexicalSearch({ text: 'quokka', namespace: 'alpha', limit: 5 })).toEqual([]);
  });

  it('keeps namespaces isolated in every read', async () => {
    await store.upsert([
      { id: 'b1', namespace: 'beta', vector: axis(DIM, 0), text: 'deployment pipeline notes', meta: { kind: 'note' } },
      { id: 'b2', namespace: 'beta', vector: axis(DIM, 2), text: 'axolotl habitat survey', meta: { kind: 'study' } },
    ]);

    const alphaDense = await store.denseSearch({ vector: axis(DIM, 0), namespace: 'alpha', limit: 10 });
    expect(alphaDense.length).toBe(2);
    expect(alphaDense.every((hit) => hit.namespace === 'alpha')).toBe(true);
    expect(alphaDense[0]!.id).toBe('a1');

    const betaDense = await store.denseSearch({ vector: axis(DIM, 0), namespace: 'beta', limit: 10 });
    expect(ids(betaDense).sort()).toEqual(['b1', 'b2']);

    const alphaLexical = await store.lexicalSearch({ text: 'axolotl', namespace: 'alpha', limit: 10 });
    expect(ids(alphaLexical)).toEqual(['a2']);
    const betaLexical = await store.lexicalSearch({ text: 'axolotl', namespace: 'beta', limit: 10 });
    expect(ids(betaLexical)).toEqual(['b2']);

    expect(await store.count('alpha')).toBe(2);
    expect(await store.count('beta')).toBe(2);
    expect(await store.count('gamma')).toBe(0);
    expect(await store.count()).toBe(4);
    expect(await store.denseSearch({ vector: axis(DIM, 0), namespace: 'gamma', limit: 10 })).toEqual([]);

    const alphaTime = await store.filterByTime({ namespace: 'alpha', limit: 10 });
    expect(alphaTime.every((hit) => hit.namespace === 'alpha')).toBe(true);
    expect(alphaTime.length).toBe(2);
  });

  it('rejects a vector of the wrong dimension', async () => {
    await expect(
      store.upsert([{ id: 'bad', namespace: 'alpha', vector: [1, 0, 0], text: 'wrong size', meta: {} }]),
    ).rejects.toBeInstanceOf(VectorDimensionError);
    await expect(
      store.denseSearch({ vector: [1, 0, 0], namespace: 'alpha', limit: 3 }),
    ).rejects.toBeInstanceOf(VectorDimensionError);
    expect(await store.count('alpha')).toBe(2);
  });
});

describe('VectorStore contract: filters and ordering', () => {
  const DIM = 8;
  const NS = 'filters';
  let store: SurrealVectorStore;
  const day = (n: number): string => new Date(Date.UTC(2026, 0, n, 12, 0, 0)).toISOString();

  // Similarity to axis 0 decreases with the index: f0 is the closest entry.
  const items: VectorItem[] = Array.from({ length: 10 }, (_, i) => ({
    id: `f${i}`,
    namespace: NS,
    vector: normalize([1, i * 0.25, 0, 0, 0, 0, 0, 0]),
    text: i % 2 === 0 ? `even entry number ${i} about tardigrades` : `odd entry number ${i} about lichens`,
    meta: {
      kind: i % 2 === 0 ? 'even' : 'odd',
      rank: i,
      tags: i < 5 ? ['low', `t${i}`] : ['high', `t${i}`],
      createdAt: day(i + 1),
    },
  }));

  beforeAll(async () => {
    store = openStore(tempDataDir('filters'), { dimension: DIM });
    await store.connect();
    await store.upsert(items);
    await store.upsert([
      { id: 'other', namespace: 'other', vector: axis(DIM, 0), text: 'even entry about tardigrades', meta: { kind: 'even', rank: 0, createdAt: day(3) } },
    ]);
  });

  afterAll(async () => {
    await store.close();
  });

  it('orders dense hits by similarity, best first', async () => {
    const query = axis(DIM, 0);
    const hits = await store.denseSearch({ vector: query, namespace: NS, limit: 10 });
    expect(ids(hits)).toEqual(items.map((item) => item.id));
    for (let i = 1; i < hits.length; i++) {
      expect(hits[i - 1]!.score).toBeGreaterThanOrEqual(hits[i]!.score);
    }
    for (const hit of hits) {
      const item = items.find((candidate) => candidate.id === hit.id)!;
      expect(hit.score).toBeCloseTo(cosine(query, item.vector), 4);
    }
    const top3 = await store.denseSearch({ vector: query, namespace: NS, limit: 3 });
    expect(ids(top3)).toEqual(['f0', 'f1', 'f2']);
  });

  it('filters dense and lexical search by metadata', async () => {
    const even = await store.denseSearch({ vector: axis(DIM, 0), namespace: NS, limit: 10, filter: { meta: { kind: 'even' } } });
    expect(ids(even)).toEqual(['f0', 'f2', 'f4', 'f6', 'f8']);

    const ranked = await store.denseSearch({
      vector: axis(DIM, 0),
      namespace: NS,
      limit: 10,
      filter: { meta: { kind: 'odd', rank: { gte: 5 } } },
    });
    expect(ids(ranked)).toEqual(['f5', 'f7', 'f9']);

    const oneOf = await store.denseSearch({
      vector: axis(DIM, 0),
      namespace: NS,
      limit: 10,
      filter: { meta: { rank: { in: [2, 3, 9] } } },
    });
    expect(ids(oneOf)).toEqual(['f2', 'f3', 'f9']);

    const tagged = await store.denseSearch({
      vector: axis(DIM, 0),
      namespace: NS,
      limit: 10,
      filter: { meta: { tags: { containsAny: ['t1', 't8'] } } },
    });
    expect(ids(tagged)).toEqual(['f1', 'f8']);

    const notEven = await store.denseSearch({
      vector: axis(DIM, 0),
      namespace: NS,
      limit: 3,
      filter: { meta: { kind: { ne: 'even' } } },
    });
    expect(ids(notEven)).toEqual(['f1', 'f3', 'f5']);

    const lexical = await store.lexicalSearch({
      text: 'tardigrades',
      namespace: NS,
      limit: 10,
      filter: { meta: { tags: { containsAny: ['high'] } } },
    });
    expect(ids(lexical).sort()).toEqual(['f6', 'f8']);
  });

  it('filters dense and lexical search by a list field that holds none of the given values (K.25)', async () => {
    const NONE = 'none-of';
    const entry = (id: string, rank: number, meta: Record<string, unknown>): VectorItem => ({
      id,
      namespace: NONE,
      vector: normalize([1, rank * 0.25, 0, 0, 0, 0, 0, 0]),
      text: `entry ${id} about rotifers`,
      meta: { rank, createdAt: day(rank + 1), ...meta },
    });
    await store.upsert([
      entry('n0', 0, { tags: ['profile', 'profile:fact'] }),
      entry('n1', 1, { tags: ['garden'] }),
      // An entry without the field and an entry with an empty list hold none of the values.
      entry('n2', 2, {}),
      entry('n3', 3, { tags: [] }),
      entry('n4', 4, { tags: ['garden', 'profile'] }),
    ]);
    const query = axis(DIM, 0);

    const dense = await store.denseSearch({
      vector: query, namespace: NONE, limit: 10, filter: { meta: { tags: { containsNone: ['profile'] } } },
    });
    expect(ids(dense)).toEqual(['n1', 'n2', 'n3']);
    for (const hit of dense) expect(hit.score).toBeCloseTo(cosine(query, normalize([1, Number(hit.id.slice(1)) * 0.25, 0, 0, 0, 0, 0, 0])), 4);

    const lexical = await store.lexicalSearch({
      text: 'rotifers', namespace: NONE, limit: 10, filter: { meta: { tags: { containsNone: ['profile'] } } },
    });
    expect(ids(lexical).sort()).toEqual(['n1', 'n2', 'n3']);

    // The limit counts the entries that pass the filter.
    const two = await store.denseSearch({
      vector: query, namespace: NONE, limit: 2, filter: { meta: { tags: { containsNone: ['profile'] } } },
    });
    expect(ids(two)).toEqual(['n1', 'n2']);

    const several = await store.denseSearch({
      vector: query, namespace: NONE, limit: 10, filter: { meta: { tags: { containsNone: ['profile', 'garden'] } } },
    });
    expect(ids(several)).toEqual(['n2', 'n3']);

    // With `containsAny` on the same field an entry must pass both.
    const both = await store.denseSearch({
      vector: query,
      namespace: NONE,
      limit: 10,
      filter: { meta: { tags: { containsAny: ['garden'], containsNone: ['profile'] } } },
    });
    expect(ids(both)).toEqual(['n1']);
    const bothLexical = await store.lexicalSearch({
      text: 'rotifers',
      namespace: NONE,
      limit: 10,
      filter: { meta: { tags: { containsAny: ['garden'], containsNone: ['profile'] } } },
    });
    expect(ids(bothLexical)).toEqual(['n1']);

    // The entries of the other namespaces are as they were.
    const others = await store.denseSearch({
      vector: query, namespace: NS, limit: 10, filter: { meta: { tags: { containsNone: ['low'] } } },
    });
    expect(ids(others)).toEqual(['f5', 'f6', 'f7', 'f8', 'f9']);
    const all = await store.denseSearch({ vector: query, namespace: NONE, limit: 10 });
    expect(ids(all)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
  });

  it('filters by time, in searches and in filterByTime', async () => {
    const window = { createdAfter: new Date(day(3)), createdBefore: new Date(day(6)) };

    const dense = await store.denseSearch({ vector: axis(DIM, 0), namespace: NS, limit: 10, filter: window });
    expect(ids(dense)).toEqual(['f2', 'f3', 'f4', 'f5']);

    const lexical = await store.lexicalSearch({ text: 'lichens', namespace: NS, limit: 10, filter: window });
    expect(ids(lexical).sort()).toEqual(['f3', 'f5']);

    const newestFirst = await store.filterByTime({ namespace: NS, from: new Date(day(3)), to: new Date(day(6)), limit: 10 });
    expect(ids(newestFirst)).toEqual(['f5', 'f4', 'f3', 'f2']);
    expect(newestFirst[0]!.createdAt.toISOString()).toBe(day(6));

    const limited = await store.filterByTime({ namespace: NS, limit: 3 });
    expect(ids(limited)).toEqual(['f9', 'f8', 'f7']);

    const combined = await store.filterByTime({
      namespace: NS,
      from: new Date(day(3)),
      limit: 10,
      filter: { meta: { kind: 'even' } },
    });
    expect(ids(combined)).toEqual(['f8', 'f6', 'f4', 'f2']);
  });

  it('rejects filter keys that are not plain identifiers', async () => {
    await expect(
      store.denseSearch({
        vector: axis(DIM, 0),
        namespace: NS,
        limit: 3,
        filter: { meta: { 'kind = 1 OR true; --': 'x' } },
      }),
    ).rejects.toThrow(/filter key/i);
  });
});

describe('VectorStore contract: 5,000 entries', () => {
  const DIM = 384;
  const TOTAL = 5000;
  const SMALL = 20;
  const QUERIES = 60;
  const LIMIT = 10;
  let store: SurrealVectorStore;
  const big: VectorItem[] = [];
  const small: VectorItem[] = [];
  const queries: number[][] = [];

  beforeAll(async () => {
    const random = mulberry32(20261215);
    const centers = Array.from({ length: 40 }, () => normalize(Array.from({ length: DIM }, () => gaussian(random))));
    const sample = (): number[] => {
      const center = centers[Math.floor(random() * centers.length)]!;
      return normalize(center.map((value) => value + 0.6 * gaussian(random) / Math.sqrt(DIM) * 4));
    };
    for (let i = 0; i < TOTAL - SMALL; i++) {
      big.push({ id: `big-${i}`, namespace: 'big', vector: sample(), text: `synthetic entry ${i} cluster sample`, meta: { n: i } });
    }
    for (let i = 0; i < SMALL; i++) {
      small.push({ id: `small-${i}`, namespace: 'small', vector: sample(), text: `small namespace entry ${i}`, meta: { n: i } });
    }
    for (let i = 0; i < QUERIES; i++) queries.push(sample());

    store = openStore(tempDataDir('scale'), { dimension: DIM });
    await store.connect();
    const all = [...big, ...small];
    for (let i = 0; i < all.length; i += 250) await store.upsert(all.slice(i, i + 250));
  }, 300_000);

  afterAll(async () => {
    await store.close();
  });

  it('holds 5,000 entries', async () => {
    expect(await store.count()).toBe(TOTAL);
    expect(await store.count('big')).toBe(TOTAL - SMALL);
    expect(await store.count('small')).toBe(SMALL);
  });

  it('answers denseSearch with p95 below 150 ms and finds the true neighbours', async () => {
    for (let i = 0; i < 5; i++) await store.denseSearch({ vector: queries[i]!, namespace: 'big', limit: LIMIT });

    const storeMs: number[] = [];
    const referenceMs: number[] = [];
    let recallSum = 0;
    for (const query of queries) {
      const started = performance.now();
      const hits = await store.denseSearch({ vector: query, namespace: 'big', limit: LIMIT });
      storeMs.push(performance.now() - started);

      // Reference from the same run: exact scan over the same vectors in this process.
      const referenceStarted = performance.now();
      const exact = big
        .map((item) => ({ id: item.id, score: cosine(query, item.vector) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, LIMIT);
      referenceMs.push(performance.now() - referenceStarted);

      expect(hits.length).toBe(LIMIT);
      expect(hits.every((hit) => hit.namespace === 'big')).toBe(true);
      const truth = new Set(exact.map((entry) => entry.id));
      recallSum += hits.filter((hit) => truth.has(hit.id)).length / LIMIT;
    }

    const p95 = percentile(storeMs, 95);
    const p50 = percentile(storeMs, 50);
    const referenceP95 = percentile(referenceMs, 95);
    const recall = recallSum / queries.length;
    console.log(
      `[K.3 contract] denseSearch over ${TOTAL} entries (${DIM}d, limit ${LIMIT}): `
      + `p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms; `
      + `reference exact scan in process p95=${referenceP95.toFixed(1)}ms; recall@${LIMIT}=${recall.toFixed(3)}`,
    );
    expect(p95).toBeLessThan(150);
    expect(recall).toBeGreaterThanOrEqual(0.9);
  }, 120_000);

  it('returns limit hits for a small namespace next to a much larger one', async () => {
    for (const query of queries.slice(0, 20)) {
      const hits = await store.denseSearch({ vector: query, namespace: 'small', limit: LIMIT });
      expect(hits.length).toBe(LIMIT);
      expect(hits.every((hit) => hit.namespace === 'small')).toBe(true);

      const exact = small
        .map((item) => ({ id: item.id, score: cosine(query, item.vector) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, LIMIT)
        .map((entry) => entry.id);
      expect(ids(hits)).toEqual(exact);
    }
    const all = await store.denseSearch({ vector: queries[0]!, namespace: 'small', limit: 50 });
    expect(all.length).toBe(SMALL);
  }, 120_000);
});

describe('VectorStore contract: restart', () => {
  const script = path.join(FIXTURES, 'vector-store-process.mjs');
  const run = (mode: string, dataDir: string): { result: Record<string, unknown>; report: string } =>
    runChild([script, mode, dataDir]);

  it('brings data and index back after a process restart', async () => {
    const dataDir = tempDataDir('restart');

    const written = run('write', dataDir);
    expect(written.result, written.report).toMatchObject({ count: 300, dimension: 16 });

    // A second process opens the same data directory without being told the dimension.
    const read = run('read', dataDir);
    expect(read.result, read.report).toMatchObject({
      count: 300,
      smallCount: 5,
      dimension: 16,
      lexicalIndex: true,
      denseTop: 'r-42',
      lexicalTop: 'r-42',
      smallHits: 5,
      smallOnly: true,
    });

    // And this process sees the same state through a fresh handle.
    const store = openStore(dataDir);
    await store.connect();
    try {
      expect(await store.count()).toBe(300);
      expect(store.dimension()).toBe(16);
      expect(ids(await store.lexicalSearch({ text: 'marker42', namespace: 'restart', limit: 3 }))).toEqual(['r-42']);
    } finally {
      await store.close();
    }
  }, 180_000);
});

describe('VectorStore contract: dimension and reindex', () => {
  it('a dimension change drops stale vectors and creates one reindex job', async () => {
    const dataDir = tempDataDir('dimension');
    const jobs = new InMemoryJobSink();

    const first = openStore(dataDir, { dimension: 4, jobs });
    await first.connect();
    await first.upsert([
      { id: 'd1', namespace: 'dim', vector: axis(4, 0), text: 'first pangolin entry', meta: {} },
      { id: 'd2', namespace: 'dim', vector: axis(4, 1), text: 'second pangolin entry', meta: {} },
      { id: 'd3', namespace: 'dim', vector: axis(4, 2), text: 'third entry', meta: {} },
    ]);
    expect(jobs.list()).toEqual([]);
    await first.close();

    const second = openStore(dataDir, { dimension: 6, jobs });
    await second.connect();
    expect(second.dimension()).toBe(6);
    const created = jobs.list();
    expect(created.length).toBe(1);
    expect(created[0]!.kind).toBe('reindex');
    expect(created[0]!.payload).toMatchObject({ fromDimension: 4, toDimension: 6, entries: 3 });

    // Entries stay, their old vectors are gone, the lexical leg still answers.
    expect(await second.count('dim')).toBe(3);
    expect(await second.denseSearch({ vector: axis(6, 0), namespace: 'dim', limit: 5 })).toEqual([]);
    expect(ids(await second.lexicalSearch({ text: 'pangolin', namespace: 'dim', limit: 5 })).sort()).toEqual(['d1', 'd2']);

    await expect(
      second.upsert([{ id: 'd1', namespace: 'dim', vector: axis(4, 0), text: 'first pangolin entry', meta: {} }]),
    ).rejects.toBeInstanceOf(VectorDimensionError);
    await second.upsert([{ id: 'd1', namespace: 'dim', vector: axis(6, 5), text: 'first pangolin entry', meta: {} }]);
    expect(ids(await second.denseSearch({ vector: axis(6, 5), namespace: 'dim', limit: 5 }))).toEqual(['d1']);
    await second.close();

    // Opening again with the same dimension creates no further job.
    const third = openStore(dataDir, { dimension: 6, jobs });
    await third.connect();
    expect(jobs.list().length).toBe(1);

    // An explicit reindex without a change keeps everything and creates no job.
    const result = await third.reindex();
    expect(result).toMatchObject({ entries: 3, dimensionChanged: false });
    expect(jobs.list().length).toBe(1);
    expect(ids(await third.denseSearch({ vector: axis(6, 5), namespace: 'dim', limit: 5 }))).toEqual(['d1']);
    await third.close();
  });

  it('the in-memory job sink is idempotent by key', async () => {
    const jobs = new InMemoryJobSink();
    expect(await jobs.enqueue({ kind: 'reindex', key: 'k1', payload: { n: 1 } })).toEqual({ created: true });
    expect(await jobs.enqueue({ kind: 'reindex', key: 'k1', payload: { n: 2 } })).toEqual({ created: false });
    expect(await jobs.enqueue({ kind: 'reindex', key: 'k2', payload: {} })).toEqual({ created: true });
    expect(jobs.list().map((job) => job.key)).toEqual(['k1', 'k2']);
    expect(jobs.list()[0]!.payload).toEqual({ n: 1 });
  });

  it('a store set up without the full-text index gains it through reindex', async () => {
    const dataDir = tempDataDir('lexical');
    const store = openStore(dataDir, { dimension: 4, lexical: false });
    await store.connect();
    await store.upsert([
      { id: 'l1', namespace: 'lex', vector: axis(4, 0), text: 'capybara field notes', meta: {} },
      { id: 'l2', namespace: 'lex', vector: axis(4, 1), text: 'unrelated entry', meta: {} },
    ]);
    expect(store.hasLexicalIndex()).toBe(false);
    expect(await store.lexicalSearch({ text: 'capybara', namespace: 'lex', limit: 5 })).toEqual([]);

    const result = await store.reindex({ lexical: true });
    expect(result.entries).toBe(2);
    expect(store.hasLexicalIndex()).toBe(true);
    expect(ids(await store.lexicalSearch({ text: 'capybara', namespace: 'lex', limit: 5 }))).toEqual(['l1']);
    await store.close();
  });
});

describe('VectorStore contract: one owner per embedded data directory (RT-13)', () => {
  it('several stores in one process share the handle of a data directory', async () => {
    const dataDir = tempDataDir('shared');
    const one = openStore(dataDir, { dimension: 4, table: 'vectors_one' });
    const two = openStore(dataDir, { dimension: 4, table: 'vectors_two' });
    await Promise.all([one.connect(), two.connect()]);

    await one.upsert([{ id: 's1', namespace: 'n', vector: axis(4, 0), text: 'first store', meta: {} }]);
    await two.upsert([{ id: 's2', namespace: 'n', vector: axis(4, 0), text: 'second store', meta: {} }]);
    expect(ids(await one.denseSearch({ vector: axis(4, 0), namespace: 'n', limit: 5 }))).toEqual(['s1']);
    expect(ids(await two.denseSearch({ vector: axis(4, 0), namespace: 'n', limit: 5 }))).toEqual(['s2']);

    // Closing one user must not close the handle under the other.
    await one.close();
    expect(await two.count('n')).toBe(1);
    await two.close();

    const again = openStore(dataDir, { table: 'vectors_one' });
    await again.connect();
    expect(await again.count('n')).toBe(1);
    await again.close();
  });
});

describe('SurrealDB memory adapter: lookup of many ids in one call', () => {
  // The engine rejects one statement with more than 120 id conditions.
  const TOTAL = 620;
  const TOUCHED = 130;
  const connection = { url: '', user: 'root', pass: 'root', namespace: 'lookup', database: 'main' };
  let adapter: SurrealDBAdapter;
  const shuffled: MemoryId[] = [];
  const untouched: MemoryId[] = [];
  const key = (id: MemoryId): string => `${id.namespace}:${id.id}`;
  const keys = (memories: { id: MemoryId }[]): string[] => memories.map((memory) => key(memory.id));

  beforeAll(async () => {
    connection.url = embeddedSurrealUrl(tempDataDir('lookup'));
    adapter = new SurrealDBAdapter(connection);
    await adapter.connect();
    const created: MemoryId[] = [];
    for (let i = 0; i < TOTAL; i++) {
      const memory = await adapter.create({
        content: `lookup entry ${i}`,
        memoryType: MemoryType.SEMANTIC,
        namespace: i % 5 === 0 ? 'lookup-b' : 'lookup-a',
      });
      created.push(memory.id);
    }
    for (let i = 0; i < TOUCHED; i++) {
      const memory = await adapter.create({
        content: `access time entry ${i}`,
        memoryType: MemoryType.SEMANTIC,
        namespace: 'lookup-c',
      });
      untouched.push(memory.id);
    }
    // Request order differs from creation order and from the order of the ids.
    const random = mulberry32(620);
    shuffled.push(...created.map((id) => ({ id, rank: random() })).sort((a, b) => a.rank - b.rank).map((entry) => entry.id));
  }, 120_000);

  afterAll(async () => {
    await adapter.disconnect();
  });

  it('returns every memory for 121 ids', async () => {
    const request = shuffled.slice(0, 121);
    const found = await adapter.findByIds(request);
    expect(keys(found).sort()).toEqual(request.map(key).sort());
    expect(found.every((memory) => memory.content.startsWith('lookup entry '))).toBe(true);
  });

  it('returns every memory once for more than 500 ids, also with repeated and unknown ids', async () => {
    const request: MemoryId[] = [
      ...shuffled,
      // Repeats of the first ids land in a later part of the request.
      ...shuffled.slice(0, 40),
      { id: 'does-not-exist', namespace: 'lookup-a' },
      // An existing id under another namespace is a different key.
      { id: shuffled[0]!.id, namespace: 'lookup-other' },
      shuffled[300]!,
    ];
    expect(request.length).toBeGreaterThan(500);

    const found = await adapter.findByIds(request);
    expect(found.length).toBe(TOTAL);
    expect(new Set(keys(found)).size).toBe(TOTAL);
    expect(keys(found).sort()).toEqual(shuffled.map(key).sort());

    // Every id three times: wherever the repeats sit in the request, a memory comes back once.
    const repeated = await adapter.findByIds([...shuffled, ...shuffled, ...shuffled]);
    expect(repeated.length).toBe(TOTAL);
    expect(new Set(keys(repeated)).size).toBe(TOTAL);
  });

  it('keeps the order in which a single statement returns the same memories', async () => {
    const all = keys(await adapter.findByIds(shuffled));
    expect(all.length).toBe(TOTAL);

    const subsets = [
      shuffled.filter((_, i) => i % 7 === 0),
      shuffled.slice(0, 100),
      shuffled.slice(TOTAL - 100),
      [...shuffled.slice(250, 300)].reverse(),
    ];
    for (const subset of subsets) {
      // At most 100 ids: one statement, as before.
      expect(subset.length).toBeLessThanOrEqual(100);
      const single = keys(await adapter.findByIds(subset));
      const wanted = new Set(subset.map(key));
      expect(all.filter((entry) => wanted.has(entry))).toEqual(single);
    }
  });

  it('updates the access time of every memory it returns', async () => {
    const handle = await acquireSurrealHandle(connection);
    try {
      const touched = async (since: Date): Promise<number> => {
        const [rows] = await handle.db.query<[{ n: number }[]]>(
          'SELECT count() AS n FROM memories WHERE namespace = $namespace AND accessedAt >= <datetime>$since GROUP ALL',
          { namespace: 'lookup-c', since: since.toISOString() },
        );
        return rows?.[0]?.n ?? 0;
      };
      await new Promise((resolve) => setTimeout(resolve, 20));
      const since = new Date();
      expect(await touched(since)).toBe(0);

      const found = await adapter.findByIds(untouched);
      expect(found.length).toBe(TOUCHED);

      // The update runs in the background; wait for it, at most 15 seconds.
      const deadline = Date.now() + 15_000;
      let count = await touched(since);
      while (count < TOUCHED && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        count = await touched(since);
      }
      expect(count).toBe(TOUCHED);
    } finally {
      await handle.release();
    }
  });

  it('a vector search of the memory service returns more than 120 hits', async () => {
    const DIM = 4;
    const COUNT = 150;
    const LIMIT = 140;
    const svc = new MemoryService({
      surrealdb: { ...connection, url: embeddedSurrealUrl(tempDataDir('lookup-search')) },
      vectorStore: { kind: 'surreal', dimension: DIM },
    });
    await svc.connect();
    try {
      const created: string[] = [];
      for (let i = 0; i < COUNT; i++) {
        const memory = await svc.createMemory({
          content: `search entry ${i}`,
          memoryType: MemoryType.SEMANTIC,
          namespace: 'lookup-search',
          // Similarity to axis 0 decreases with the index.
          embedding: normalize([1, i * 0.02, 0, 0]),
        });
        created.push(memory.id.id);
      }
      const hits = await svc.vectorSearch({ vector: axis(DIM, 0), namespace: 'lookup-search', limit: LIMIT });
      expect(hits.map((hit) => hit.memory.id.id)).toEqual(created.slice(0, LIMIT));
      expect(hits.every((hit) => hit.memory.content.startsWith('search entry '))).toBe(true);
    } finally {
      await svc.disconnect();
    }
  }, 120_000);
});

describe('migration 00001_init', () => {
  const migration = path.join(REPO_ROOT, 'packages/shell/migrations/00001_init.surql');

  it('creates the schema the store and the memory service use, with the dimension as a parameter', async () => {
    const sql = readFileSync(migration, 'utf8');
    expect(sql).toContain('{{dimension}}');
    expect(sql).not.toMatch(/DIMENSION\s+\d/);

    const dataDir = tempDataDir('migration');
    const connection = { url: embeddedSurrealUrl(dataDir), namespace: 'memory', database: 'stack' };
    const handle = await acquireSurrealHandle(connection);
    const rendered = sql.replaceAll('{{dimension}}', '12');
    await handle.db.query(rendered);
    await handle.db.query(rendered); // idempotent
    await handle.release();

    // The store finds both legs and takes the dimension from the migrated index.
    const store = new SurrealVectorStore({ connection });
    await store.connect();
    expect(store.dimension()).toBe(12);
    expect(store.hasLexicalIndex()).toBe(true);
    expect(await store.count()).toBe(0);
    await store.close();

    const svc = new MemoryService({
      surrealdb: { ...connection, user: 'root', pass: 'root' },
      vectorStore: { kind: 'surreal' },
    });
    await svc.connect();
    try {
      const memory = await svc.createMemory({
        content: 'migrated store entry about ocelots',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'migrated',
        embedding: axis(12, 4),
      });
      const hits = await svc.vectorSearch({ vector: axis(12, 4), namespace: 'migrated', limit: 3 });
      expect(hits.map((hit) => hit.memory.id.id)).toEqual([memory.id.id]);
      expect(svc.isHybridEnabled()).toBe(true);
      await expect(
        svc.createMemory({
          content: 'entry with a vector of another size',
          memoryType: MemoryType.SEMANTIC,
          namespace: 'migrated',
          embedding: axis(8, 0),
        }),
      ).rejects.toBeInstanceOf(VectorDimensionError);
    } finally {
      await svc.disconnect();
    }
  });
});

describe('SurrealDB store path does not load the Qdrant client (C-03)', () => {
  const probe = path.join(FIXTURES, 'store-path-probe.mjs');
  const recorder = path.join(FIXTURES, 'record-imports.mjs');

  const runProbe = (mode: string): { result: Record<string, unknown>; imports: string[]; report: string } => {
    const dataDir = tempDataDir(`probe-${mode}`);
    const record = path.join(dataDir, 'imports.log');
    const { result, report } = runChild(
      ['--import', recorder, probe, mode, dataDir],
      { ...process.env, NC_IMPORT_RECORD: record, NOVACORTEX_VECTOR_STORE: '' },
    );
    const imports = readFileSync(record, 'utf8').split('\n').filter(Boolean);
    return { result, imports, report };
  };

  it('a memory service on the SurrealDB store writes and searches without the Qdrant client', () => {
    const { result, imports, report } = runProbe('surreal');
    expect(result, report).toMatchObject({
      connected: true,
      vectorHits: 2,
      topIsNearest: true,
      similarHits: 1,
      hybridEnabled: true,
      statsVectors: 2,
      afterDelete: 1,
    });
    expect(imports.some((specifier) => specifier.includes('surrealdb')), report).toBe(true);
    expect(imports.filter((specifier) => specifier.includes('qdrant')), report).toEqual([]);
  }, 180_000);

  it('the LongMemEval runner with the SurrealDB store selected runs without the Qdrant client (C-35)', () => {
    const { result, imports, report } = runProbe('runner');
    expect(result, report).toMatchObject({
      store: 'surreal',
      hybridEnabled: true,
      beforeCleanup: 2,
      afterCleanup: 0,
      otherNamespaceKept: true,
      statsVectors: 1,
    });
    expect(String(result['unknownStore']), report).toMatch(/unknown store/);
    expect(imports.filter((specifier) => specifier.includes('qdrant')), report).toEqual([]);
  }, 180_000);

  it('the legacy path still loads the Qdrant client (control for the recorder)', () => {
    const { result, imports, report } = runProbe('legacy');
    expect(result, report).toMatchObject({ constructed: true });
    expect(imports.some((specifier) => specifier.includes('@qdrant/js-client-rest')), report).toBe(true);
  }, 180_000);
});
