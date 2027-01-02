/**
 * Rerank stage of the text search.
 *
 * The stage sits between the candidate steps (load, time windows, graph
 * boost, recency blend, resolution to the current version) and the cut to
 * the page. It scores the candidate pool through a provider and sorts it.
 * Neighbour turns and relations are added after the cut, so the provider
 * never sees them.
 *
 * A provider that cannot score never fails a search: the candidates keep
 * the order they came in.
 */
import type { SearchResult } from '../../types/memory.js';

export interface RerankProvider {
  /** Short name for traces, for example `http`. */
  readonly name: string;
  /** Time one call may take, in ms. Without it the stage waits RERANK_TIMEOUT_MS. */
  readonly timeoutMs?: number;
  isEnabled(): boolean;
  /** One score per text, aligned by index, or null when the provider cannot score. */
  rerank(query: string, texts: string[]): Promise<number[] | null>;
}

/** Upper bound of the candidate pool, whatever `limit` and `rerankPool` say. */
export const RERANK_POOL_MAX = 100;
/**
 * Characters of a content the provider gets. The local provider then
 * tokenizes a 600-character prefix and cuts the pair at 96 tokens. An HTTP
 * provider may cut further by tokens.
 */
export const RERANK_TEXT_CHARS = 1000;
/** Deadline of one provider call when the provider names none. */
export const RERANK_TIMEOUT_MS = 10_000;

/** Why a rerank was skipped and the candidates kept their order. */
export type RerankSkipReason = 'no scores' | 'error' | 'timeout';

export interface RerankOutcome {
  /** The candidates, sorted by the provider's scores, or as they came in when `skipped` is set. */
  results: SearchResult[];
  skipped?: RerankSkipReason;
}

/**
 * Size of the candidate pool: `rerankPool` when it is a positive integer,
 * otherwise three times `limit` between 20 and 40. Never below `limit` and
 * never above RERANK_POOL_MAX; the upper bound wins for a `limit` above it.
 */
export function rerankPoolSize(limit: number, rerankPool?: unknown): number {
  const wanted =
    typeof rerankPool === 'number' && Number.isSafeInteger(rerankPool) && rerankPool > 0
      ? rerankPool
      : Math.min(Math.max(limit * 3, 20), 40);
  return Math.min(Math.max(wanted, limit), RERANK_POOL_MAX);
}

/** A provider that throws on the question is treated as off. */
export function rerankEnabled(provider: RerankProvider): boolean {
  try {
    return provider.isEnabled() === true;
  } catch {
    return false;
  }
}

export function rerankTrace(provider: string, score: number): string {
  return `rerank ${provider}: ${score.toFixed(3)}`;
}

export function rerankSkipTrace(provider: string, reason: RerankSkipReason): string {
  return `rerank skipped (${provider}: ${reason})`;
}

/** The text of one candidate, cut to RERANK_TEXT_CHARS without splitting a surrogate pair. */
function providerText(content: string): string {
  if (content.length <= RERANK_TEXT_CHARS) return content;
  const last = content.charCodeAt(RERANK_TEXT_CHARS - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return content.slice(0, splitsPair ? RERANK_TEXT_CHARS - 1 : RERANK_TEXT_CHARS);
}

function deadlineOf(provider: RerankProvider): number {
  const own = provider.timeoutMs;
  return typeof own === 'number' && Number.isFinite(own) && own > 0 ? own : RERANK_TIMEOUT_MS;
}

/** One finite score per text, or the reason there is none. A late answer is dropped. */
async function scoreWithin(
  provider: RerankProvider,
  query: string,
  texts: string[],
): Promise<number[] | RerankSkipReason> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), deadlineOf(provider));
  });
  try {
    const call = Promise.resolve().then(() => provider.rerank(query, texts));
    // A rejection after the deadline has no one waiting for it.
    call.catch(() => {});
    const answer = await Promise.race([call, deadline]);
    if (answer === 'timeout') {
      console.warn(`[rerank] ${provider.name} did not answer within ${deadlineOf(provider)} ms`);
      return 'timeout';
    }
    const usable =
      Array.isArray(answer) &&
      answer.length === texts.length &&
      answer.every((score) => typeof score === 'number' && Number.isFinite(score));
    return usable ? answer : 'no scores';
  } catch (error) {
    console.warn(`[rerank] ${provider.name} failed:`, error instanceof Error ? error.message : error);
    return 'error';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Scores the candidates and sorts them by score, highest first; equal scores
 * keep their order. The scores replace the scores of the candidates. A pool
 * of fewer than two candidates has nothing to reorder and is returned as is.
 */
export async function rerankCandidates(
  provider: RerankProvider,
  query: string,
  candidates: SearchResult[],
  explain = false,
): Promise<RerankOutcome> {
  if (candidates.length <= 1) return { results: candidates };
  const answer = await scoreWithin(
    provider,
    query,
    candidates.map((candidate) => providerText(candidate.memory.content)),
  );
  if (typeof answer === 'string') return { results: candidates, skipped: answer };
  const results = candidates
    .map((candidate, index) => ({
      ...candidate,
      score: answer[index]!,
      ...(explain ? { trace: [...(candidate.trace ?? []), rerankTrace(provider.name, answer[index]!)] } : {}),
    }))
    .sort((a, b) => b.score - a.score);
  return { results };
}
