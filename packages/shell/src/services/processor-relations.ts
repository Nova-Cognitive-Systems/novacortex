import type { MemoryService } from '@memory-stack/core';
import { RelationType } from '@memory-stack/core';
import type { ProcessorConfig } from './processor-config.js';

export async function runRelationDiscovery(
  memoryService: MemoryService,
  relationDiscovery: ProcessorConfig['relationDiscovery'],
  stats: { relationsCreated: number },
  embedFirst: () => Promise<number>,
  opts: { namespace?: string; limit?: number } = {},
): Promise<number> {
  console.log(`[Processor] Running relation discovery${opts.namespace ? ` (namespace=${opts.namespace})` : ''}...`);
  let created = 0;

  try {
    await memoryService.connect();
    await embedFirst();

    const memories = await memoryService.searchMemories({
      ...(opts.namespace ? { namespace: opts.namespace } : {}),
      limit: opts.limit ?? 200,
    });

    for (const memory of memories) {
      const existingRelations = await memoryService.getRelations(memory.id);
      if (existingRelations.length >= relationDiscovery.maxRelationsPerMemory) continue;

      let similar;
      try {
        similar = await memoryService.findSimilar(
          memory.id,
          relationDiscovery.maxRelationsPerMemory + 1,
          memory.id.namespace,
        );
      } catch {
        continue;
      }

      for (const result of similar) {
        if (
          result.memory.id.id === memory.id.id
          && result.memory.id.namespace === memory.id.namespace
        ) continue;
        if (result.memory.id.namespace !== memory.id.namespace) continue;
        if ((result.score ?? 0) < relationDiscovery.similarityThreshold) continue;

        const hasRelation = existingRelations.some(
          (r) =>
            (r.toMemory.id === result.memory.id.id && r.toMemory.namespace === result.memory.id.namespace)
            || (r.fromMemory.id === result.memory.id.id && r.fromMemory.namespace === result.memory.id.namespace),
        );
        if (hasRelation) continue;

        try {
          await memoryService.createRelation(
            memory.id,
            result.memory.id,
            RelationType.RELATED_TO,
            result.score ?? 0.8,
            true,
            { autoDiscovered: true, discoveredAt: new Date().toISOString() },
          );
          created++;
          stats.relationsCreated++;
        } catch {
          // relation may exist
        }
      }
    }

    console.log(`[Processor] Relation discovery complete: ${created} relations created`);
  } catch (error) {
    const msg = `Relation discovery error: ${error}`;
    console.error('[Processor]', msg);
    throw new Error(msg);
  }

  return created;
}