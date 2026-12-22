/**
 * Processor decay runs are idempotent: a second pass with the same clock changes nothing.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  InMemoryJobSink,
  MemoryService,
  MemoryType,
  embeddedSurrealUrl,
} from '../../packages/core/src/index.js';
import { type DecayClock } from '../../packages/shell/src/services/decay.js';
import { MemoryProcessor } from '../../packages/shell/src/services/processor.js';

const SALIENCE = 8;
const START = new Date('2026-01-01T00:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS = 10;

describe('processor idempotence', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('does not rewrite salience on a second decay run at the same instant', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'nc-proc-idem-'));
    dirs.push(dataDir);
    const svc = new MemoryService({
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
    try {
      const created = await svc.createMemory({
        content: 'processor idempotence: synthetic decay subject',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'proc_idem',
        salience: SALIENCE,
      });
      await svc.updateMemory(created.id, {
        lastDecayCalculation: START,
        effectiveSalience: SALIENCE,
      });
      const jobs = new InMemoryJobSink();
      const processor = new MemoryProcessor(svc, jobs);
      const at = new Date(START.getTime() + DAYS * DAY_MS);
      const clock: DecayClock = { now: () => at };

      const first = await processor.runDecayProcessing({ clock });
      const afterFirst = await svc.getMemory(created.id);
      const second = await processor.runDecayProcessing({ clock });
      const afterSecond = await svc.getMemory(created.id);

      expect(first).toBeGreaterThan(0);
      expect(second).toBe(0);
      expect(afterSecond!.metadata.effectiveSalience).toBe(afterFirst!.metadata.effectiveSalience);
      expect(afterSecond!.metadata.salience).toBe(SALIENCE);
    } finally {
      await svc.disconnect();
    }
  });
});