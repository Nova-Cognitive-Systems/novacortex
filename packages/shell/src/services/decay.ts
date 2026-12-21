import type { MemoryService } from '@memory-stack/core';

/**
 * Salience after t days is salience0 * 0.5^(t / halfLifeDays).
 * The stored `decayRate` is not rewritten.
 *
 * A legacy per-day rate in (0, 1), as written by MCP and sessions, becomes
 * halfLifeDays = ln(2) / -ln(1 - decayRate). 0 means no decay. A rate of 1 or
 * more saturates and uses the configured minimum half-life, which is also the
 * adapter default of 30 days, so a stored 30 still means a 30-day half-life.
 * `lastDecayCalculation` is the start and a decay run does not move it.
 */
export interface DecayClock {
  now(): Date;
}

export interface DecaySubject {
  salience: number;
  halfLifeDays: number;
  anchor: Date;
  effectiveSalience: number;
}

/** Adapter default and the floor for a saturated legacy rate. */
export const MIN_HALF_LIFE_DAYS = 30;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function halfLifeDaysFromDecayRate(decayRate: number): number {
  if (!Number.isFinite(decayRate) || decayRate <= 0) return 0;
  if (decayRate < 1) return Math.log(2) / -Math.log(1 - decayRate);
  return MIN_HALF_LIFE_DAYS;
}

export function projectSalience(subject: DecaySubject, at: Date): number {
  if (!Number.isFinite(subject.salience)) return subject.salience;
  if (!(subject.halfLifeDays > 0)) return subject.salience;
  const elapsedDays = (at.getTime() - subject.anchor.getTime()) / MS_PER_DAY;
  if (!(elapsedDays > 0)) return subject.salience;
  return subject.salience * Math.pow(0.5, elapsedDays / subject.halfLifeDays);
}

export interface DecayBatch<T extends DecaySubject> {
  list(): Promise<readonly T[]>;
  write(subject: T, effectiveSalience: number): Promise<void>;
}

function nearlyUnchanged(next: number, current: number): boolean {
  const scale = Math.max(1, Math.abs(next), Math.abs(current));
  return Math.abs(next - current) <= 1e-9 * scale;
}

export async function runDecay<T extends DecaySubject>(
  batch: DecayBatch<T>,
  clock: DecayClock,
): Promise<{ examined: number; updated: number }> {
  const at = clock.now();
  const subjects = await batch.list();
  let updated = 0;
  for (const subject of subjects) {
    const next = projectSalience(subject, at);
    if (nearlyUnchanged(next, subject.effectiveSalience)) continue;
    await batch.write(subject, next);
    subject.effectiveSalience = next;
    updated += 1;
  }
  return { examined: subjects.length, updated };
}

interface StoredDecay extends DecaySubject {
  id: { id: string; namespace: string };
}

const PAGE = 1000;

export async function runMemoryDecay(
  service: MemoryService,
  clock: DecayClock,
  options: { namespace?: string; limit?: number } = {},
): Promise<{ examined: number; updated: number }> {
  const pageSize = options.limit ?? PAGE;
  return runDecay<StoredDecay>(
    {
      list: async () => {
        const memories = [];
        let afterId: string | undefined;
        for (;;) {
          const page = await service.listMemoriesById({
            ...(options.namespace ? { namespace: options.namespace } : {}),
            ...(afterId ? { afterId } : {}),
            limit: pageSize,
            includeInvalidated: true,
          });
          if (page.length === 0) break;
          memories.push(...page);
          const last = page[page.length - 1]!;
          if (last.id.id === afterId) break;
          afterId = last.id.id;
          if (page.length < pageSize) break;
        }
        return memories.map((memory) => ({
          id: memory.id,
          salience: memory.metadata.salience,
          halfLifeDays: halfLifeDaysFromDecayRate(memory.metadata.decayRate),
          anchor: memory.metadata.lastDecayCalculation,
          effectiveSalience: memory.metadata.effectiveSalience,
        }));
      },
      write: async (subject, effectiveSalience) => {
        await service.updateMemory(subject.id, { effectiveSalience });
      },
    },
    clock,
  );
}
