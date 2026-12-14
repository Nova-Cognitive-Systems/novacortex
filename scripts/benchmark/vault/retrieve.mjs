import { distinctNoteIdsFromRankedChunks } from './score.mjs';

const MIN_DISTINCT_NOTES = 5;
const MAX_SEARCH_LIMIT = 200;

/**
 * Expand search limit until at least minDistinct note ids appear in ranked chunks,
 * or the backend returns fewer hits than requested.
 * @param {(query: string, opts: { namespace: string, limit: number }) => Promise<{ rankedChunks: { noteId: string, score?: number }[], mode: string, latencyMs: number }>} searchFn
 */
export async function searchForHit5(searchFn, query, opts) {
  let limit = Math.max(20, opts.limit ?? 20);
  let last = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const result = await searchFn(query, { namespace: opts.namespace, limit });
    last = result;
    const distinct = distinctNoteIdsFromRankedChunks(result.rankedChunks);
    if (distinct.length >= MIN_DISTINCT_NOTES || result.rankedChunks.length < limit) {
      return result;
    }
    limit = Math.min(limit * 2, MAX_SEARCH_LIMIT);
  }
  return last;
}