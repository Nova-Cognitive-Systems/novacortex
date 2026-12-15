/**
 * Hybrid retrieval (integration) — embedded SurrealDB store, mocked embedding
 * endpoint. Verifies: fresh stores get the lexical leg, searchByText runs in
 * hybrid mode, the lexical leg surfaces exact-token matches that dense
 * similarity alone would miss, and migrateToHybrid upgrades a store that was
 * set up without the lexical leg.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryService, MemoryType, SurrealVectorStore, embeddedSurrealUrl, type Memory } from '@memory-stack/core';

const DIM = 8;

const origFetch = globalThis.fetch;

/** Mock ONLY the embedding endpoint; everything else passes through. */
function mockEmbeddings(vectorFor: (text: string) => number[]) {
  globalThis.fetch = (async (url: unknown, init?: unknown) => {
    if (String(url).includes('/embeddings')) {
      const body = JSON.parse(String((init as RequestInit).body)) as { input: string[] };
      return {
        ok: true,
        json: async () => ({
          data: body.input.map((text, index) => ({ embedding: vectorFor(text), index })),
        }),
      } as unknown as Response;
    }
    return origFetch(url as any, init as any);
  }) as typeof fetch;
}

// Deterministic unit vectors along different axes.
const axis = (i: number): number[] => Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0));

const surrealConfig = (dataDir: string) => ({
  url: embeddedSurrealUrl(dataDir),
  user: 'root',
  pass: 'root',
  namespace: 'memory',
  database: 'stack',
});

function makeService(dataDir: string): MemoryService {
  return new MemoryService({
    surrealdb: surrealConfig(dataDir),
    vectorStore: { kind: 'surreal', dimension: DIM },
    embedding: { apiKey: 'test-key', baseUrl: 'http://embed.test/v1' },
  });
}

describe('hybrid retrieval (integration)', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nc-hybrid-it-'));
  const ns = `hybrid_it_${Date.now()}`;
  let svc: MemoryService;
  const created: Memory[] = [];

  beforeAll(async () => {
    svc = makeService(dataDir);
    await svc.connect();
  });

  afterAll(async () => {
    globalThis.fetch = origFetch;
    for (const m of created) await svc.deleteMemory(m.id).catch(() => {});
    await svc.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('fresh collections support hybrid search', () => {
    expect(svc.isHybridEnabled()).toBe(true);
  });

  it('lexical leg surfaces exact-token matches that dense similarity misses', async () => {
    // Two memories on different dense axes; the query vector is orthogonal to
    // BOTH (equal dense similarity), so only the lexical leg can break the tie
    // via the unique token "zebrafish".
    const a = await svc.createMemory({
      content: `generic note about deployment pipelines ${ns}`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
      embedding: axis(0),
    });
    const b = await svc.createMemory({
      content: `research note on zebrafish embryos ${ns}`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
      embedding: axis(1),
    });
    created.push(a, b);

    mockEmbeddings(() => axis(3)); // query dense vector: orthogonal to both
    const { results, mode } = await svc.searchByText('zebrafish', { namespace: ns, explain: true });

    expect(mode).toBe('hybrid');
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]!.memory.id.id).toBe(b.id.id);

    // Explainable recall: every result carries a human-readable trace.
    expect(results[0]!.trace?.[0]).toContain('retrieved via hybrid');
    expect(results[0]!.trace?.some((t) => t.startsWith('index match'))).toBe(true);
  });

  it('falls back to plain semantic search when the query has no indexable tokens', async () => {
    mockEmbeddings(() => axis(0));
    const { results, mode } = await svc.searchByText('the of and', { namespace: ns });
    expect(mode).toBe('semantic');
    // Dense axis(0) query matches memory a best.
    expect(results[0]!.memory.content).toContain('deployment');
  });
});

describe('hybrid migration (integration)', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nc-hybrid-mig-'));
  const ns = `hybrid_mig_${Date.now()}`;
  let svc: MemoryService;
  const created: Memory[] = [];

  beforeAll(async () => {
    // Simulate a pre-v1.3 deployment: the store exists WITHOUT the lexical leg
    // (dense index only, no full-text index).
    const legacy = new SurrealVectorStore({ connection: surrealConfig(dataDir), dimension: DIM, lexical: false });
    await legacy.connect();
    await legacy.close();
    svc = makeService(dataDir);
    await svc.connect();
  });

  afterAll(async () => {
    globalThis.fetch = origFetch;
    for (const m of created) await svc.deleteMemory(m.id).catch(() => {});
    await svc.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('detects a legacy collection, migrates it, and hybrid search works after', async () => {
    expect(svc.isHybridEnabled()).toBe(false);

    const m1 = await svc.createMemory({
      content: `legacy memory about kubernetes clusters ${ns}`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
      embedding: axis(0),
    });
    const m2 = await svc.createMemory({
      content: `legacy memory about axolotl regeneration ${ns}`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
      embedding: axis(1),
    });
    created.push(m1, m2);

    // Pre-migration, text search degrades to dense-only (mode semantic).
    mockEmbeddings(() => axis(3));
    const before = await svc.searchByText('axolotl', { namespace: ns });
    expect(before.mode).toBe('semantic');

    const migration = await svc.migrateToHybrid();
    expect(migration.alreadyHybrid).toBe(false);
    expect(migration.migrated).toBeGreaterThanOrEqual(2);
    expect(svc.isHybridEnabled()).toBe(true);

    // Post-migration: lexical leg resolves the exact token.
    const after = await svc.searchByText('axolotl', { namespace: ns });
    expect(after.mode).toBe('hybrid');
    expect(after.results[0]!.memory.id.id).toBe(m2.id.id);

    // Second run is a no-op.
    const again = await svc.migrateToHybrid();
    expect(again.alreadyHybrid).toBe(true);
  });
});
