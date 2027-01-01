/**
 * Fusion of the ranked pages of several queries (K.27).
 *
 * `MemoryService.searchByQueries` runs each query through the ranking of the
 * text search and hands the pages to `fuseRankedPages`. The fusion is by
 * reciprocal rank: a result on rank `r` of a page (1 is the best) adds
 * `1 / (60 + r)` to the value of its memory, so a memory that several queries
 * found is ranked above a memory with the same ranks on fewer pages.
 *
 * The function is pure. It reads the pages and returns new result objects.
 */
import type { SearchResult } from '../../types/memory.js';

/** The constant of the reciprocal rank fusion. */
export const MULTI_QUERY_RRF_K = 60;
/** The most results a fused page holds, whatever the limit. */
export const MULTI_QUERY_PAGE_MAX = 50;
/** The fused page holds up to this many times the limit of one query. */
export const MULTI_QUERY_PAGE_FACTOR = 1.5;
/** The most queries of one call. */
export const MULTI_QUERY_MAX_QUERIES = 5;

export interface FuseOptions {
  /** The page size of one query. The fused page holds up to `min(50, ceil(1.5 × limit))` results. */
  limit: number;
  /** Add one trace line per result that names the queries and the ranks. */
  explain?: boolean;
}

/** A result of the fused page. */
export interface FusedResult extends SearchResult {
  /** The fusion value. */
  score: number;
  /** The pages that hold the memory, as indexes into the input, in ascending order. */
  pages: number[];
  /** The rank of the memory on each of those pages, 1 is the best. */
  ranks: number[];
}

/** The size of a fused page for the page size of one query. */
export function fusedPageSize(limit: number): number {
  const base = Number.isFinite(limit) && limit > 0 ? limit : 1;
  return Math.min(MULTI_QUERY_PAGE_MAX, Math.ceil(MULTI_QUERY_PAGE_FACTOR * base));
}

interface Fused {
  /** The result of the best rank; of the first page that has that rank. */
  best: SearchResult;
  bestRank: number;
  id: string;
  value: number;
  pages: number[];
  ranks: number[];
}

/**
 * Fuses ranked pages. The order is: the higher fusion value, then the better
 * best rank, then the smaller memory id. A memory that a page holds twice
 * counts with its first place on that page. The memory, the `via` mark and
 * the trace of a fused result are those of its best rank.
 */
export function fuseRankedPages(
  pages: ReadonlyArray<ReadonlyArray<SearchResult>>,
  options: FuseOptions,
): FusedResult[] {
  const byKey = new Map<string, Fused>();
  pages.forEach((page, pageIndex) => {
    const onPage = new Set<string>();
    page.forEach((result, index) => {
      const id = result.memory.id.id;
      const key = `${result.memory.id.namespace}\0${id}`;
      if (onPage.has(key)) return;
      onPage.add(key);
      const rank = index + 1;
      const entry = byKey.get(key);
      if (!entry) {
        byKey.set(key, { best: result, bestRank: rank, id, value: 0, pages: [pageIndex], ranks: [rank] });
        return;
      }
      entry.pages.push(pageIndex);
      entry.ranks.push(rank);
      if (rank < entry.bestRank) {
        entry.best = result;
        entry.bestRank = rank;
      }
    });
  });

  // The value of a memory is the sum over its ranks in ascending order, so two
  // memories with the same ranks on other pages have the same value to the bit.
  for (const entry of byKey.values()) {
    entry.value = [...entry.ranks].sort((a, b) => a - b).reduce((sum, rank) => sum + 1 / (MULTI_QUERY_RRF_K + rank), 0);
  }

  const ordered = [...byKey.values()].sort((a, b) => {
    if (a.value !== b.value) return b.value - a.value;
    if (a.bestRank !== b.bestRank) return a.bestRank - b.bestRank;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return ordered.slice(0, fusedPageSize(options.limit)).map((entry) => {
    const fused: FusedResult = {
      memory: entry.best.memory,
      score: entry.value,
      ...(entry.best.via !== undefined ? { via: entry.best.via } : {}),
      ...(entry.best.trace !== undefined ? { trace: [...entry.best.trace] } : {}),
      pages: [...entry.pages],
      ranks: [...entry.ranks],
    };
    if (options.explain) {
      const found = entry.pages.map((page, index) => `query ${page + 1} rank ${entry.ranks[index]}`).join(', ');
      fused.trace = [...(fused.trace ?? []), `fused over ${pages.length} queries (reciprocal rank, k=${MULTI_QUERY_RRF_K}): ${found}`];
    }
    return fused;
  });
}
