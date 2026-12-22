import type { MemoryService } from '@memory-stack/core';
import { RelationType } from '@memory-stack/core';
import type { ProcessorConfig } from './processor-config.js';

export async function runConsolidation(
  memoryService: MemoryService,
  consolidation: ProcessorConfig['consolidation'],
  stats: { memoriesConsolidated: number },
): Promise<number> {
  console.log('[Processor] Running consolidation...');
  let consolidated = 0;

  try {
    await memoryService.connect();
    const memories = await memoryService.searchMemories({ limit: 500 });
    const byNamespace = new Map<string, typeof memories>();
    for (const memory of memories) {
      const ns = memory.id.namespace;
      if (!byNamespace.has(ns)) byNamespace.set(ns, []);
      byNamespace.get(ns)!.push(memory);
    }

    for (const [namespace, nsMemories] of byNamespace) {
      if (nsMemories.length < consolidation.minMemoriesForConsolidation) continue;

      const processed = new Set<string>();
      for (const memory of nsMemories) {
        if (processed.has(memory.id.id)) continue;

        const similar = await memoryService.findSimilar(memory.id, 10, namespace);
        const cluster = similar.filter(
          (s) => (s.score ?? 0) >= consolidation.similarityThreshold && !processed.has(s.memory.id.id),
        );

        if (cluster.length >= consolidation.minMemoriesForConsolidation - 1) {
          const members = [memory, ...cluster.map((c) => c.memory)];
          const primary = members.reduce((best, m) =>
            (m.metadata.effectiveSalience > best.metadata.effectiveSalience ? m : best),
          );
          const primaryRels = await memoryService.getRelations(primary.id);

          for (const item of cluster) {
            const dup = item.memory;
            if (dup.id.id === primary.id.id) continue;

            const alreadyConsolidated = primaryRels.some(
              (r) =>
                r.relationType === RelationType.SUPERSEDES
                && r.toMemory.id === dup.id.id
                && r.toMemory.namespace === dup.id.namespace,
            );
            if (alreadyConsolidated) {
              processed.add(dup.id.id);
              continue;
            }

            try {
              await memoryService.createRelation(
                primary.id,
                dup.id,
                RelationType.SUPERSEDES,
                item.score ?? 1,
                false,
                { reason: 'consolidation', similarity: item.score ?? null },
              );
              const demoted = Math.max(0, dup.metadata.salience * 0.5);
              await memoryService.updateMemory(dup.id, { salience: demoted });
              stats.memoriesConsolidated++;
            } catch (e) {
              console.error('[Processor] Consolidation merge error:', e);
            }
            processed.add(dup.id.id);
          }
          processed.add(memory.id.id);
          consolidated++;
          console.log(`[Processor] Consolidated cluster of ${members.length} → primary ${primary.id.id}`);
        }
      }
    }

    console.log(`[Processor] Consolidation complete: ${consolidated} clusters consolidated`);
  } catch (error) {
    const msg = `Consolidation error: ${error}`;
    console.error('[Processor]', msg);
    throw new Error(msg);
  }

  return consolidated;
}