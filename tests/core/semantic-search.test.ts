/**
 * searchByText (integration) — requires the live dev stack.
 *
 * Regression test for the headline-feature gap where no first-party interface
 * embedded a search *query*, so semantic search was unreachable. `searchByText`
 * now embeds the query (when enabled) and otherwise transparently falls back to
 * substring search. This test pins the deterministic fallback path; the live
 * semantic path is exercised end-to-end against the API.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryService, embeddedSurrealUrl, MemoryType, type Memory } from '@memory-stack/core';

describe('searchByText (integration)', () => {
  let svc: MemoryService;
  const dataDir = mkdtempSync(join(tmpdir(), 'nc-semantic-search-'));
  let savedKey: string | undefined;
  const ns = 'semsearch_unit';
  const created: Memory[] = [];

  beforeAll(async () => {
    // Force embeddings OFF for a deterministic substring-fallback assertion.
    savedKey = process.env['OPENAI_API_KEY'];
    delete process.env['OPENAI_API_KEY'];

    svc = new MemoryService({
      surrealdb: {
        url: embeddedSurrealUrl(dataDir),
        user: 'root',
        pass: 'root',
        namespace: 'memory',
        database: 'stack',
      },
      vectorStore: { kind: 'surreal' },
      // No embedding config + no key → embeddings disabled.
    });
    await svc.connect();
  });

  afterAll(async () => {
    for (const m of created) await svc.deleteMemory(m.id).catch(() => {});
    await svc.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
    if (savedKey !== undefined) process.env['OPENAI_API_KEY'] = savedKey;
  });

  it('reports embeddings disabled when no key is configured', () => {
    expect(svc.getEmbeddingService().isEnabled()).toBe(false);
  });

  it('falls back to substring text search when embeddings are disabled', async () => {
    const marker = `zzxq-${Date.now()}`;
    const m = await svc.createMemory({
      content: `unique marker phrase ${marker} for fallback search`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
    });
    created.push(m);

    const { results, mode } = await svc.searchByText(marker, { namespace: ns });
    expect(mode).toBe('text');
    expect(results.some((r) => r.memory.content.includes(marker))).toBe(true);
  });
});
