/**
 * Decay persistence (integration) — requires the live dev stack (SurrealDB + Qdrant).
 *
 * Regression test for the bug where the decay processor called
 * `updateMemory(id, {})` with an empty object, so decayed salience was never
 * persisted. The fix adds `effectiveSalience` / `lastDecayCalculation` to
 * UpdateMemoryInput and persists them WITHOUT resetting the base `salience`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { MemoryService, MemoryType, embeddedSurrealUrl } from '@memory-stack/core';

describe('decay persistence (integration)', () => {
  let svc: MemoryService;
  const dataDir = mkdtempSync(join(tmpdir(), 'nc-decay-persist-'));

  beforeAll(async () => {
    svc = new MemoryService({
      surrealdb: {
        url: embeddedSurrealUrl(dataDir),
        user: 'root',
        pass: 'root',
        namespace: 'memory',
        database: 'stack',
      },
      vectorStore: { kind: 'surreal' },
      embedding: { useEnvFallback: false },
    });
    await svc.connect();
  });

  afterAll(async () => {
    await svc.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('persists effectiveSalience + lastDecayCalculation without resetting base salience', async () => {
    const created = await svc.createMemory({
      content: `decay-persistence-test-${Date.now()}`,
      memoryType: MemoryType.SEMANTIC,
      namespace: 'decay_test',
      salience: 8,
    });

    try {
      expect(created.metadata.salience).toBe(8);
      expect(created.metadata.effectiveSalience).toBe(8);

      const decayedAt = new Date();
      const updated = await svc.updateMemory(created.id, {
        effectiveSalience: 4.25,
        lastDecayCalculation: decayedAt,
      });

      expect(updated).toBeTruthy();
      // Decayed value is persisted...
      expect(updated!.metadata.effectiveSalience).toBeCloseTo(4.25, 2);
      // ...but the base salience is untouched.
      expect(updated!.metadata.salience).toBe(8);

      // And it survives a fresh read.
      const reread = await svc.getMemory(created.id);
      expect(reread!.metadata.effectiveSalience).toBeCloseTo(4.25, 2);
      expect(reread!.metadata.salience).toBe(8);
    } finally {
      await svc.deleteMemory(created.id);
    }
  });
});
