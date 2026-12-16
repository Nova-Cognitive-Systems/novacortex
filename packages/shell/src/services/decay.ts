import type { MemoryService } from '@memory-stack/core';

/**
 * Salience after t days is salience0 * 0.5^(t / halfLifeDays).
 * Legacy `decayRate` is the half-life in days and `lastDecayCalculation` is
 * the start. A decay run does not move that start, so the result does not
 * depend on how often the run happens.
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

const MS_PER_DAY = 24 * 60 * 60 * 1000;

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

export async function runDecay<T extends DecaySubject>(
  batch: DecayBatch<T>,
  clock: DecayClock,
): Promise<{ examined: number; updated: number }> {
  const at = clock.now();
  const subjects = await batch.list();
  let updated = 0;
  for (const subject of subjects) {
    const next = projectSalience(subject, at);
    if (Object.is(next, subject.effectiveSalience)) continue;
    await batch.write(subject, next);
    subject.effectiveSalience = next;
    updated += 1;
  }
  return { examined: subjects.length, updated };
}

interface StoredDecay extends DecaySubject {
  id: { id: string; namespace: string };
}

export async function runMemoryDecay(
  service: MemoryService,
  clock: DecayClock,
  options: { namespace?: string; limit?: number } = {},
): Promise<{ examined: number; updated: number }> {
  return runDecay<StoredDecay>(
    {
      list: async () => {
        const memories = await service.searchMemories({
          ...(options.namespace ? { namespace: options.namespace } : {}),
          limit: options.limit ?? 1000,
          includeInvalidated: true,
        });
        return memories.map((memory) => ({
          id: memory.id,
          salience: memory.metadata.salience,
          halfLifeDays: memory.metadata.decayRate,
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
