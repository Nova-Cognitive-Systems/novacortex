/**
 * Embeddings on every service write path. The local fixture model stays on.
 * Backfill fills memories that have no vector; a second run is a no-op.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EmbeddingService,
  InMemoryJobSink,
  MemoryService,
  MemoryType,
  RelationType,
  SurrealDBAdapter,
  SurrealVectorStore,
  embeddedSurrealUrl,
  type Memory,
  type PortableMemory,
} from '../../packages/core/src/index.js';
import { runEmbeddingBackfill } from '../../packages/shell/src/services/embedding-backfill.js';
import { runMemoryDecay } from '../../packages/shell/src/services/decay.js';

const MODEL_DIR = fileURLToPath(new URL('../fixtures/tiny-local-model', import.meta.url));

const embeddingConfig = {
  provider: 'local-onnx' as const,
  modelDir: MODEL_DIR,
  allowFixture: true,
};

function surrealConfig(dataDir: string) {
  return {
    url: embeddedSurrealUrl(dataDir),
    user: 'root',
    pass: 'root',
    namespace: 'memory',
    database: 'stack',
  };
}

function exportChecksum(memories: readonly Memory[], relations: readonly { id: string }[]): string {
  const data = JSON.stringify({
    memoryIds: memories.map((memory) => memory.id.id).sort(),
    relationIds: relations.map((relation) => relation.id).sort(),
    memoryCount: memories.length,
    relationCount: relations.length,
  });
  return createHash('sha256').update(data).digest('hex');
}

function syntheticMemory(namespace: string, id: string, content: string): Memory {
  const now = new Date();
  return {
    id: { id, namespace },
    content,
    contentHash: createHash('sha256').update(content).digest('hex'),
    memoryType: MemoryType.SEMANTIC,
    createdAt: now,
    accessedAt: now,
    version: 1,
    metadata: {
      source: { type: 'api', timestamp: now },
      confidence: 1,
      salience: 5,
      decayRate: 30,
      lastDecayCalculation: now,
      effectiveSalience: 5,
      tags: [],
      entities: [],
      signals: [],
    },
    relations: [],
  };
}

describe('embedding write paths', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nc-embed-paths-'));
  const config = surrealConfig(dataDir);
  const embedder = new EmbeddingService(embeddingConfig);
  let svc: MemoryService;

  beforeAll(async () => {
    svc = new MemoryService({
      surrealdb: config,
      vectorStore: { kind: 'surreal' },
      embedding: embeddingConfig,
    });
    await svc.connect();
    expect(svc.getEmbeddingService().isEnabled()).toBe(true);
    expect(embedder.isEnabled()).toBe(true);
  });

  afterAll(async () => {
    await svc?.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function denseHits(namespace: string, text: string) {
    const vector = await embedder.embed(text, 'passage');
    expect(vector).toBeTruthy();
    const store = new SurrealVectorStore({ connection: config });
    await store.connect();
    try {
      return await store.denseSearch({ vector: vector!, namespace, limit: 5 });
    } finally {
      await store.close();
    }
  }

  it('createMemory stores a vector that denseSearch finds', async () => {
    const namespace = 'embed_create';
    const text = 'create path: the violet kettle sits on the north shelf';
    const created = await svc.createMemory({ content: text, memoryType: MemoryType.SEMANTIC, namespace });
    expect(created.embedding !== undefined && created.embedding.length > 0).toBe(true);
    expect(await svc.hasEmbedding(created.id)).toBe(true);
    const hits = await denseHits(namespace, text);
    expect(hits.some((hit) => hit.text === text)).toBe(true);
  });

  it('updateMemory re-embeds changed content', async () => {
    const namespace = 'embed_update';
    const created = await svc.createMemory({
      content: 'update path: original note about cedar drawers',
      memoryType: MemoryType.SEMANTIC,
      namespace,
    });
    const text = 'update path: revised note about maple drawers';
    const updated = await svc.updateMemory(created.id, { content: text });
    expect(updated?.reEmbedded).toBe(true);
    expect(await svc.hasEmbedding(created.id)).toBe(true);
    const hits = await denseHits(namespace, text);
    expect(hits.some((hit) => hit.text === text)).toBe(true);
  });

  it('importMemories embeds a row that arrived without a vector', async () => {
    const namespace = 'embed_import';
    const text = 'import path: the brass compass points at the harbor';
    const memory = syntheticMemory(namespace, 'import-1', text);
    const portable: PortableMemory = {
      formatVersion: '1.0',
      exportedAt: new Date(),
      memories: [memory],
      relations: [],
      checksum: exportChecksum([memory], []),
    };
    const result = await svc.importMemories(portable);
    expect(result.errors).toEqual([]);
    expect(result.imported).toBe(1);
    const stored = await svc.searchMemories({ namespace, limit: 10 });
    expect(stored).toHaveLength(1);
    expect(await svc.hasEmbedding(stored[0]!.id)).toBe(true);
    const hits = await denseHits(namespace, text);
    expect(hits.some((hit) => hit.text === text)).toBe(true);
  });

  it('a supersedes relation embeds the successor', async () => {
    const namespace = 'embed_supersede';
    const previous = await svc.createMemory({
      content: 'supersede path: the old gate code is 1111',
      memoryType: MemoryType.SEMANTIC,
      namespace,
    });
    const text = 'supersede path: the current gate code is 2222';
    const next = await svc.createMemory({
      content: text,
      memoryType: MemoryType.SEMANTIC,
      namespace,
    });
    await svc.createRelation(next.id, previous.id, RelationType.SUPERSEDES, 1, false, {});
    await svc.updateMemory(previous.id, { invalidatedAt: next.createdAt });
    expect(next.content).toBe(text);
    expect(await svc.hasEmbedding(next.id)).toBe(true);
    const hits = await denseHits(namespace, text);
    expect(hits.some((hit) => hit.text === text)).toBe(true);
    const prior = await svc.getMemory(previous.id);
    expect(prior?.invalidatedAt).toBeTruthy();
  });

  it('does not expose supersedeMemory', () => {
    expect('supersedeMemory' in svc).toBe(false);
  });

  it('keeps the re-embedded vector across a tags update and a decay run', async () => {
    const namespace = 'embed_keep';
    const created = await svc.createMemory({
      content: 'keep path: the original cedar label',
      memoryType: MemoryType.SEMANTIC,
      namespace,
    });
    const text = 'keep path: the revised maple label';
    const updated = await svc.updateMemory(created.id, { content: text });
    expect(updated?.reEmbedded).toBe(true);
    await svc.updateMemory(created.id, { tags: ['drawer'] });
    const at = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    await runMemoryDecay(svc, { now: () => at }, { namespace });
    const stored = await indexVector(config, namespace, created.id.id);
    const fresh = await embedder.embed(text, 'passage');
    expect(stored).toBeTruthy();
    expect(fresh).toBeTruthy();
    expect(cosine(stored!, fresh!)).toBeGreaterThan(0.999);
  });

  it('drops the index vector when a content re-embed fails', async () => {
    const namespace = 'embed_fail';
    const created = await svc.createMemory({
      content: 'fail path: the vector that should be replaced',
      memoryType: MemoryType.SEMANTIC,
      namespace,
    });
    expect(await svc.hasEmbedding(created.id)).toBe(true);
    const serviceEmbedder = svc.getEmbeddingService();
    const original = serviceEmbedder.embed.bind(serviceEmbedder);
    serviceEmbedder.embed = async () => null;
    try {
      const updated = await svc.updateMemory(created.id, {
        content: 'fail path: the content the embedder could not vectorise',
      });
      expect(updated?.reEmbedded).toBe(false);
      expect(await svc.hasEmbedding(created.id)).toBe(false);
    } finally {
      serviceEmbedder.embed = original;
    }
  });

  it('rejects a wrong-dimension vector before any row is written', async () => {
    const namespace = 'embed_dim';
    await svc.createMemory({
      content: 'dimension anchor: a normal passage that fixes the store dimension',
      memoryType: MemoryType.SEMANTIC,
      namespace,
    });
    const text = 'dimension path: this row arrives with a short vector';
    const input = {
      content: text,
      memoryType: MemoryType.SEMANTIC,
      namespace,
      embedding: [1, 0, 0],
    };
    await expect(svc.createMemory(input)).rejects.toThrow(/dimension/i);
    const stored = await svc.searchMemories({ namespace, limit: 10 });
    expect(stored.some((memory) => memory.content === text)).toBe(false);
    await expect(svc.createMemory(input)).rejects.toThrow(/dimension/i);
    const again = await svc.searchMemories({ namespace, limit: 10 });
    expect(again.some((memory) => memory.content === text)).toBe(false);
  });

  it('filters a text search by tags after a tags-only update', async () => {
    const namespace = 'embed_tags';
    const text = 'tag filter passage: the cedar drawer label is unique';
    const created = await svc.createMemory({
      content: text,
      memoryType: MemoryType.SEMANTIC,
      namespace,
      tags: ['alpha'],
    });
    await svc.updateMemory(created.id, { tags: ['beta'] });
    const beta = await svc.searchByText(text, { namespace, tags: ['beta'] });
    const alpha = await svc.searchByText(text, { namespace, tags: ['alpha'] });
    expect(beta.mode).not.toBe('text');
    expect(beta.results).toHaveLength(1);
    expect(beta.results[0]?.memory.metadata.tags).toEqual(['beta']);
    expect(alpha.results).toHaveLength(0);
  });

  it('hides a decayed memory from a minSalience text search', async () => {
    const namespace = 'embed_decay_filter';
    const text = 'salience filter passage: the maple drawer label is unique';
    const created = await svc.createMemory({
      content: text,
      memoryType: MemoryType.SEMANTIC,
      namespace,
      salience: 5,
      decayRate: 30,
    });
    const at = new Date(created.metadata.lastDecayCalculation.getTime() + 60 * 24 * 60 * 60 * 1000);
    await runMemoryDecay(svc, { now: () => at }, { namespace });
    const row = await svc.getMemory(created.id);
    expect(row!.metadata.effectiveSalience).toBeCloseTo(1.25, 5);
    const hits = await svc.searchByText(text, { namespace, minSalience: 3 });
    expect(hits.mode).not.toBe('text');
    expect(hits.results).toHaveLength(0);
  });

  it('replaces the indexed text when the embedder is off', async () => {
    const namespace = 'embed_text_off';
    const created = await svc.createMemory({
      content: 'index text before: the original oak sentence',
      memoryType: MemoryType.SEMANTIC,
      namespace,
    });
    const before = await indexEntry(config, namespace, created.id.id);
    const text = 'index text after: the revised oak sentence';
    const embedder = svc.getEmbeddingService();
    const enabled = embedder.isEnabled.bind(embedder);
    embedder.isEnabled = () => false;
    try {
      const updated = await svc.updateMemory(created.id, { content: text });
      expect(updated?.reEmbedded).toBe(false);
      expect(updated?.content).toBe(text);
    } finally {
      embedder.isEnabled = enabled;
    }
    const after = await indexEntry(config, namespace, created.id.id);
    expect(after?.text).toBe(text);
    expect(after?.vector).toEqual(before?.vector);
  });

  it('ignores an embedding passed to updateMemory', async () => {
    const namespace = 'embed_update_input';
    const created = await svc.createMemory({
      content: 'update input keeps the stored vector',
      memoryType: MemoryType.SEMANTIC,
      namespace,
    });
    const before = await svc.getMemory(created.id);
    await svc.updateMemory(created.id, { embedding: [1, 0, 0] } as never);
    const after = await svc.getMemory(created.id);
    expect(after?.embedding).toEqual(before?.embedding);
    const indexed = await indexEntry(config, namespace, created.id.id);
    expect(indexed?.vector).toEqual(before?.embedding);
  });
});

function cosine(left: number[], right: number[]): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0 || left.length !== right.length) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

async function indexEntry(
  connection: ReturnType<typeof surrealConfig>,
  namespace: string,
  id: string,
): Promise<{ text?: string; vector?: number[] } | undefined> {
  const store = new SurrealVectorStore({ connection });
  await store.connect();
  try {
    const entries = await store.get([`${namespace}:${id}`], { withVector: true });
    return entries[0];
  } finally {
    await store.close();
  }
}

async function indexVector(
  connection: ReturnType<typeof surrealConfig>,
  namespace: string,
  id: string,
): Promise<number[] | undefined> {
  return (await indexEntry(connection, namespace, id))?.vector;
}

describe('embedding backfill', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nc-embed-backfill-'));
  const config = surrealConfig(dataDir);
  const namespace = 'embed_backfill';
  const texts = Array.from({ length: 50 }, (_, index) => `backfill memory ${index}: synthetic token ${index}`);
  const embedder = new EmbeddingService(embeddingConfig);
  let svc: MemoryService;

  beforeAll(async () => {
    svc = new MemoryService({
      surrealdb: config,
      vectorStore: { kind: 'surreal' },
      embedding: embeddingConfig,
    });
    await svc.connect();
    expect(svc.getEmbeddingService().isEnabled()).toBe(true);
    const adapter = new SurrealDBAdapter(config);
    for (const text of texts) {
      await adapter.create({ content: text, memoryType: MemoryType.SEMANTIC, namespace });
    }
    await adapter.disconnect();
  });

  afterAll(async () => {
    await svc?.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function vectorSnapshot(): Promise<string[]> {
    const memories = await svc.searchMemories({ namespace, limit: 100 });
    const ids = memories.map((memory) => `${memory.id.namespace}:${memory.id.id}`);
    const store = new SurrealVectorStore({ connection: config });
    await store.connect();
    try {
      const entries = await store.get(ids, { withVector: true });
      return entries
        .map((entry) => `${entry.id}:${(entry.vector ?? []).join(',')}`)
        .sort();
    } finally {
      await store.close();
    }
  }

  it('fills 50 memories without a vector and a second run changes nothing', async () => {
    const { runEmbeddingBackfill } = await import('../../packages/shell/src/services/embedding-backfill.js');
    const jobs = new InMemoryJobSink();
    const first = await runEmbeddingBackfill(svc, jobs, { namespace, limit: 100 });
    expect(first.filled).toBe(50);
    expect(jobs.list()).toHaveLength(50);
    const before = await vectorSnapshot();
    expect(before).toHaveLength(50);

    const second = await runEmbeddingBackfill(svc, jobs, { namespace, limit: 100 });
    expect(second.filled).toBe(0);
    expect(second.enqueued).toBe(0);
    expect(jobs.list()).toHaveLength(50);
    expect(await vectorSnapshot()).toEqual(before);

    const sample = texts[0]!;
    const vector = await embedder.embed(sample, 'passage');
    expect(vector).toBeTruthy();
    const store = new SurrealVectorStore({ connection: config });
    await store.connect();
    try {
      const hits = await store.denseSearch({ vector: vector!, namespace, limit: 5 });
      expect(hits.some((hit) => hit.text === sample)).toBe(true);
    } finally {
      await store.close();
    }
  });
});

describe('embedding backfill pages every row', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nc-embed-backfill-page-'));
  const config = surrealConfig(dataDir);
  const namespace = 'embed_backfill_page';
  const count = 1001;
  let svc: MemoryService;

  beforeAll(async () => {
    svc = new MemoryService({
      surrealdb: config,
      vectorStore: { kind: 'surreal' },
      embedding: embeddingConfig,
    });
    await svc.connect();
    const adapter = new SurrealDBAdapter(config);
    for (let index = 0; index < count; index += 1) {
      await adapter.create({
        content: `paged backfill ${index}: synthetic token ${index}`,
        memoryType: MemoryType.SEMANTIC,
        namespace,
      });
    }
    await adapter.disconnect();
  }, 120_000);

  afterAll(async () => {
    await svc?.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('fills every memory past the first page and a second run changes nothing', async () => {
    const { runEmbeddingBackfill } = await import('../../packages/shell/src/services/embedding-backfill.js');
    const jobs = new InMemoryJobSink();
    const first = await runEmbeddingBackfill(svc, jobs, { namespace });
    expect(first.filled).toBe(count);
    expect(first.remaining).toBe(0);
    expect(jobs.list()).toHaveLength(count);
    const second = await runEmbeddingBackfill(svc, jobs, { namespace });
    expect(second.filled).toBe(0);
    expect(second.enqueued).toBe(0);
    expect(second.remaining).toBe(0);
    expect(jobs.list()).toHaveLength(count);
  }, 120_000);
});

describe('namespace isolation and embed chunks', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nc-embed-scope-'));
  const config = surrealConfig(dataDir);
  const namespaceA = 'scope_a';
  const namespaceB = 'scope_b';
  let svc: MemoryService;

  beforeAll(async () => {
    svc = new MemoryService({
      surrealdb: config,
      vectorStore: { kind: 'surreal' },
      embedding: embeddingConfig,
    });
    await svc.connect();
    const adapter = new SurrealDBAdapter(config);
    for (const namespace of [namespaceA, namespaceB]) {
      for (let index = 0; index < 2; index += 1) {
        await adapter.create({
          content: `scope ${namespace} row ${index}`,
          memoryType: MemoryType.SEMANTIC,
          namespace,
          salience: 5,
          decayRate: 30,
        });
      }
    }
    for (let index = 0; index < 70; index += 1) {
      await adapter.create({
        content: `chunk page row ${index}`,
        memoryType: MemoryType.SEMANTIC,
        namespace: 'chunk_page',
      });
    }
    for (let index = 0; index < 6; index += 1) {
      await adapter.create({
        content: `chunk fail row ${index}`,
        memoryType: MemoryType.SEMANTIC,
        namespace: 'chunk_fail',
      });
    }
    await adapter.disconnect();
  });

  afterAll(async () => {
    await svc?.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('pages, backfills and decays only the named namespace', async () => {
    const page = await svc.listMemoriesById({ namespace: namespaceA, limit: 50, includeInvalidated: true });
    expect(page).toHaveLength(2);
    expect(page.every((memory) => memory.id.namespace === namespaceA)).toBe(true);
    const jobs = new InMemoryJobSink();
    const filled = await runEmbeddingBackfill(svc, jobs, { namespace: namespaceA });
    expect(filled.filled).toBe(2);
    for (const memory of page) expect(await svc.hasEmbedding(memory.id)).toBe(true);
    const other = await svc.listMemoriesById({ namespace: namespaceB, limit: 50, includeInvalidated: true });
    expect(other).toHaveLength(2);
    for (const memory of other) {
      expect(await svc.hasEmbedding(memory.id)).toBe(false);
      expect(memory.metadata.effectiveSalience).toBe(5);
    }
    expect(jobs.list().every((job) => job.payload['namespace'] === namespaceA)).toBe(true);
    const at = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    await runMemoryDecay(svc, { now: () => at }, { namespace: namespaceA });
    const untouched = await svc.listMemoriesById({ namespace: namespaceB, limit: 50, includeInvalidated: true });
    expect(untouched.every((memory) => memory.metadata.effectiveSalience === 5)).toBe(true);
    const decayed = await svc.listMemoriesById({ namespace: namespaceA, limit: 50, includeInvalidated: true });
    expect(decayed.every((memory) => memory.metadata.effectiveSalience < 5)).toBe(true);
  });

  it('embeds a page in batches no larger than 64', async () => {
    const sizes: number[] = [];
    const embedder = svc.getEmbeddingService();
    const original = embedder.embed.bind(embedder);
    embedder.embed = async (textOrTexts: string | string[], kind?: 'query' | 'passage') => {
      const texts = Array.isArray(textOrTexts) ? textOrTexts : [textOrTexts];
      sizes.push(texts.length);
      if (texts.length > 64) return Array.isArray(textOrTexts) ? texts.map(() => null) : null;
      return original(textOrTexts, kind);
    };
    try {
      const result = await runEmbeddingBackfill(svc, new InMemoryJobSink(), { namespace: 'chunk_page' });
      expect(result.filled).toBe(70);
      expect(result.remaining).toBe(0);
      expect(sizes.length).toBeGreaterThan(1);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(64);
    } finally {
      embedder.embed = original;
    }
  });

  it('counts a failed embed chunk and fills the rest', async () => {
    const embedder = svc.getEmbeddingService();
    const original = embedder.embed.bind(embedder);
    let calls = 0;
    embedder.embed = async (textOrTexts: string | string[], kind?: 'query' | 'passage') => {
      const texts = Array.isArray(textOrTexts) ? textOrTexts : [textOrTexts];
      calls += 1;
      if (calls === 1) return Array.isArray(textOrTexts) ? texts.map(() => null) : null;
      return original(textOrTexts, kind);
    };
    try {
      const result = await runEmbeddingBackfill(svc, new InMemoryJobSink(), {
        namespace: 'chunk_fail',
        batchSize: 4,
      });
      expect(calls).toBeGreaterThan(1);
      expect(result.filled).toBe(2);
      expect(result.remaining).toBe(4);
    } finally {
      embedder.embed = original;
    }
  });
});
