import type { JobSink, MemoryService } from '@memory-stack/core';

/** One job per memory. A second enqueue of the same key is not created. */
export const EMBEDDING_BACKFILL_KIND = 'embedding-backfill';

export interface EmbeddingBackfillResult {
  examined: number;
  filled: number;
  enqueued: number;
}

export function embeddingBackfillKey(namespace: string, id: string): string {
  return `${EMBEDDING_BACKFILL_KIND}:${namespace}:${id}`;
}

/**
 * Finds memories without a vector, announces one job per memory, and fills the
 * vector. A second run finds nothing left to fill and creates no jobs.
 */
export async function runEmbeddingBackfill(
  service: MemoryService,
  jobs: JobSink,
  options: { namespace?: string; limit?: number } = {},
): Promise<EmbeddingBackfillResult> {
  const embedder = service.getEmbeddingService();
  if (!embedder.isEnabled()) return { examined: 0, filled: 0, enqueued: 0 };

  const memories = await service.searchMemories({
    ...(options.namespace ? { namespace: options.namespace } : {}),
    limit: options.limit ?? 1000,
    includeInvalidated: true,
  });
  const missing = [];
  for (const memory of memories) {
    if (await service.hasEmbedding(memory.id)) continue;
    missing.push(memory);
  }
  if (missing.length === 0) return { examined: memories.length, filled: 0, enqueued: 0 };

  const vectors = await embedder.embed(
    missing.map((memory) => memory.content),
    'passage',
  );
  let filled = 0;
  let enqueued = 0;
  for (let index = 0; index < missing.length; index += 1) {
    const memory = missing[index]!;
    const queued = await jobs.enqueue({
      kind: EMBEDDING_BACKFILL_KIND,
      key: embeddingBackfillKey(memory.id.namespace, memory.id.id),
      payload: { namespace: memory.id.namespace, id: memory.id.id },
    });
    if (queued.created) enqueued += 1;
    const vector = vectors[index];
    if (!vector || vector.length === 0) continue;
    if (await service.storeEmbedding(memory.id, vector)) filled += 1;
  }
  return { examined: memories.length, filled, enqueued };
}
