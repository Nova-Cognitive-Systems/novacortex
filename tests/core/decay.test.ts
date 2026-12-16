/**
 * Decay uses one unit, half-life in days, and does not depend on the run
 * interval. The clock is injected. Nothing waits on wall time.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryService, MemoryType, embeddedSurrealUrl } from '../../packages/core/src/index.js';
import {
  runDecay,
  runMemoryDecay,
  type DecayClock,
  type DecaySubject,
} from '../../packages/shell/src/services/decay.js';

const HALF_LIFE_DAYS = 30;
const SALIENCE = 8;
const DAYS = 10;
const TOLERANCE = 1e-6;
const START = new Date('2026-01-01T00:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

interface Row extends DecaySubject {
  id: string;
}

async function afterSchedule(stepHours: number): Promise<number> {
  const row: Row = {
    id: 'm1',
    salience: SALIENCE,
    halfLifeDays: HALF_LIFE_DAYS,
    anchor: START,
    effectiveSalience: SALIENCE,
  };
  const end = START.getTime() + DAYS * DAY_MS;
  let cursor = START.getTime();
  while (cursor < end) {
    cursor = Math.min(end, cursor + stepHours * 60 * 60 * 1000);
    const at = new Date(cursor);
    const clock: DecayClock = { now: () => at };
    await runDecay(
      {
        list: async () => [row],
        write: async (_subject, effectiveSalience) => {
          row.effectiveSalience = effectiveSalience;
        },
      },
      clock,
    );
  }
  return row.effectiveSalience;
}

describe('decay interval independence', () => {
  it('1 daily run and 24 hourly runs match after 10 days', async () => {
    const daily = await afterSchedule(24);
    const hourly = await afterSchedule(1);
    const expected = SALIENCE * Math.pow(0.5, DAYS / HALF_LIFE_DAYS);
    expect(Math.abs(daily - hourly)).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs(daily - expected)).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs(hourly - expected)).toBeLessThanOrEqual(TOLERANCE);
  });

  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('a stored memory keeps its base salience and the decay anchor', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'nc-decay-'));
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
        content: 'decay subject: synthetic salience anchor',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'decay_ns',
        salience: SALIENCE,
      });
      await svc.updateMemory(created.id, {
        lastDecayCalculation: START,
        effectiveSalience: SALIENCE,
      });
      const at = new Date(START.getTime() + DAYS * DAY_MS);
      await runMemoryDecay(svc, { now: () => at }, { namespace: 'decay_ns' });
      const read = await svc.getMemory(created.id);
      const expected = SALIENCE * Math.pow(0.5, DAYS / HALF_LIFE_DAYS);
      expect(read!.metadata.salience).toBe(SALIENCE);
      expect(Math.abs(read!.metadata.effectiveSalience - expected)).toBeLessThanOrEqual(TOLERANCE);
      expect(Math.abs(read!.metadata.lastDecayCalculation.getTime() - START.getTime())).toBeLessThan(1000);
    } finally {
      await svc.disconnect();
    }
  });

  it('derives half-life from a legacy per-day rate and clamps a saturated rate', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'nc-decay-legacy-'));
    dirs.push(dataDir);
    const svc = await openDecayService(dataDir);
    try {
      const cases = [
        { rate: 0.5, days: 1, factor: 0.5 },
        { rate: 0.1, days: Math.log(2) / -Math.log(0.9), factor: 0.5 },
        { rate: 0.05, days: Math.log(2) / -Math.log(0.95), factor: 0.5 },
        { rate: 0, days: 10, factor: 1 },
        { rate: 1, days: DAYS, factor: Math.pow(0.5, DAYS / HALF_LIFE_DAYS) },
        { rate: 30, days: DAYS, factor: Math.pow(0.5, DAYS / HALF_LIFE_DAYS) },
      ];
      for (const item of cases) {
        const created = await svc.createMemory({
          content: `legacy decay rate ${item.rate}`,
          memoryType: MemoryType.SEMANTIC,
          namespace: 'legacy_decay',
          salience: SALIENCE,
          decayRate: item.rate,
        });
        await svc.updateMemory(created.id, {
          lastDecayCalculation: START,
          effectiveSalience: SALIENCE,
        });
        await runMemoryDecay(svc, { now: () => new Date(START.getTime() + item.days * DAY_MS) }, {
          namespace: 'legacy_decay',
        });
        const read = await svc.getMemory(created.id);
        const expected = SALIENCE * item.factor;
        expect(Math.abs(read!.metadata.effectiveSalience - expected)).toBeLessThanOrEqual(TOLERANCE);
        expect(read!.metadata.decayRate).toBe(item.rate);
      }
    } finally {
      await svc.disconnect();
    }
  });

  it('decays every row past the first page in one run', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'nc-decay-page-'));
    dirs.push(dataDir);
    const svc = await openDecayService(dataDir);
    const count = 1001;
    try {
      for (let index = 0; index < count; index += 1) {
        await svc.createMemory({
          content: `paged decay ${index}`,
          memoryType: MemoryType.SEMANTIC,
          namespace: 'decay_page',
          salience: SALIENCE,
          decayRate: HALF_LIFE_DAYS,
        });
      }
      const at = new Date(Date.now() + DAYS * DAY_MS);
      const first = await runMemoryDecay(svc, { now: () => at }, { namespace: 'decay_page' });
      expect(first.examined).toBe(count);
      const rows = await svc.searchMemories({ namespace: 'decay_page', limit: count, includeInvalidated: true });
      expect(rows).toHaveLength(count);
      for (const row of rows) {
        const elapsedDays = (at.getTime() - row.metadata.lastDecayCalculation.getTime()) / DAY_MS;
        const expected = SALIENCE * Math.pow(0.5, elapsedDays / HALF_LIFE_DAYS);
        expect(Math.abs(row.metadata.effectiveSalience - expected)).toBeLessThanOrEqual(TOLERANCE);
      }
      const second = await runMemoryDecay(svc, { now: () => at }, { namespace: 'decay_page' });
      expect(second.updated).toBe(0);
    } finally {
      await svc.disconnect();
    }
  }, 120_000);
});

async function openDecayService(dataDir: string): Promise<MemoryService> {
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
  return svc;
}
