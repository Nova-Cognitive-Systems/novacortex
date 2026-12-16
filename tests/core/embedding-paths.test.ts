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
  SurrealDBAdapter,
  SurrealVectorStore,
  embeddedSurrealUrl,
  type Memory,
  type PortableMemory,
} from '../../packages/core/src/index.js';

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

  it('supersedeMemory embeds the successor', async () => {
    const namespace = 'embed_supersede';
    const previous = await svc.createMemory({
      content: 'supersede path: the old gate code is 1111',
      memoryType: MemoryType.SEMANTIC,
      namespace,
    });
    const text = 'supersede path: the current gate code is 2222';
    const next = await svc.supersedeMemory(previous.id, {
      content: text,
      memoryType: MemoryType.SEMANTIC,
      namespace,
    });
    expect(next.content).toBe(text);
    const hits = await denseHits(namespace, text);
    expect(hits.some((hit) => hit.text === text)).toBe(true);
  });
});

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
