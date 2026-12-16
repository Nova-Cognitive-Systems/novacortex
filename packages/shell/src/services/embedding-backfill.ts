import type { JobSink, MemoryService } from '@memory-stack/core';

/** One job per memory. A second enqueue of the same key is not created. */
export const EMBEDDING_BACKFILL_KIND = 'embedding-backfill';

export interface EmbeddingBackfillResult {
  examined: number;
  filled: number;
  enqueued: number;
  /** Memories that still have no vector after this run. */
  remaining: number;
}

export function embeddingBackfillKey(namespace: string, id: string): string {
  return `${EMBEDDING_BACKFILL_KIND}:${namespace}:${id}`;
}

const PAGE = 1000;

/** One embed request. A remote limit must not depend on the page size. */
export const EMBEDDING_BACKFILL_BATCH = 64;

/**
 * Finds memories without a vector, announces one job per memory, and fills the
 * vector. Pages by id, so a store larger than one page is finished in one run.
 * A second run finds nothing left to fill and creates no jobs.
 */
export async function runEmbeddingBackfill(
  service: MemoryService,
  jobs: JobSink,
  options: { namespace?: string; limit?: number; batchSize?: number } = {},
): Promise<EmbeddingBackfillResult> {
  const embedder = service.getEmbeddingService();
  if (!embedder.isEnabled()) return { examined: 0, filled: 0, enqueued: 0, remaining: 0 };

  const pageSize = options.limit ?? PAGE;
  const batchSize = Math.max(1, options.batchSize ?? EMBEDDING_BACKFILL_BATCH);
  let examined = 0;
  let filled = 0;
  let enqueued = 0;
  let remaining = 0;
  let afterId: string | undefined;
  for (;;) {
    const page = await service.listMemoriesById({
      ...(options.namespace ? { namespace: options.namespace } : {}),
      ...(afterId ? { afterId } : {}),
      limit: pageSize,
      includeInvalidated: true,
    });
    if (page.length === 0) break;
    examined += page.length;
    const missing = [];
    for (const memory of page) {
      if (await service.hasEmbedding(memory.id)) continue;
      missing.push(memory);
    }
    for (let start = 0; start < missing.length; start += batchSize) {
      const chunk = missing.slice(start, start + batchSize);
      const vectors = await embedder.embed(
        chunk.map((memory) => memory.content),
        'passage',
      );
      for (let index = 0; index < chunk.length; index += 1) {
        const memory = chunk[index]!;
        const queued = await jobs.enqueue({
          kind: EMBEDDING_BACKFILL_KIND,
          key: embeddingBackfillKey(memory.id.namespace, memory.id.id),
          payload: { namespace: memory.id.namespace, id: memory.id.id },
        });
        if (queued.created) enqueued += 1;
        const vector = vectors[index];
        if (!vector || vector.length === 0 || !(await service.storeEmbedding(memory.id, vector))) {
          remaining += 1;
          continue;
        }
        filled += 1;
      }
    }
    const last = page[page.length - 1]!;
    if (last.id.id === afterId || page.length < pageSize) break;
    afterId = last.id.id;
  }
  return { examined, filled, enqueued, remaining };
}
