/**
 * The query plan of the answer service (K.27): whether a question is searched
 * with sub-queries beside its own words, and with which.
 *
 * A question that needs several occurrences from different conversations is
 * often not covered by one search with the words of the question. With
 * `decompose` the service asks the model for up to 4 sub-queries before it
 * searches. The plan call gets a fixed system text and the question as its
 * user text, and nothing of the store. Its reply is one JSON object,
 * `{"needed": boolean, "queries": string[]}`.
 *
 * With `decompose: 'auto'` a check without a model decides whether the plan
 * call is made: the question holds one of the cues of `DECOMPOSE_CUES`.
 *
 * A reply that cannot be read means no decomposition, never an error.
 */
import { createHash } from 'node:crypto';
import { normalizeForQuote } from './protocol.js';

/** The values of the option `decompose`. */
export const DECOMPOSE_MODES = Object.freeze(['off', 'auto', 'always'] as const);
export type DecomposeMode = (typeof DECOMPOSE_MODES)[number];

/** Output limit of the plan call, in tokens. */
export const QUERY_PLAN_MAX_OUTPUT_TOKENS = 200;
/** The most sub-queries a plan keeps. With the question a search has at most 5 queries. */
export const QUERY_PLAN_MAX_QUERIES = 4;
export const QUERY_PLAN_QUERY_MIN_CHARS = 3;
export const QUERY_PLAN_QUERY_MAX_CHARS = 200;

/**
 * The cues of `decompose: 'auto'`, in English and in German. A question holds
 * a cue when its text, with runs of white space as one space and without
 * case, contains the cue.
 */
export const DECOMPOSE_CUES: readonly string[] = Object.freeze([
  'how many',
  'how much',
  'how often',
  'in total',
  'total',
  'altogether',
  'combined',
  'difference',
  'average',
  'wie viele',
  'wie viel',
  'wie oft',
  'insgesamt',
  'zusammen',
  'unterschied',
  'durchschnitt',
]);

/** Whether a question holds a cue of `DECOMPOSE_CUES`. No model is called. */
export function hasDecomposeCue(question: string): boolean {
  const text = normalizeForQuote(String(question ?? ''));
  return text.length > 0 && DECOMPOSE_CUES.some((cue) => text.includes(cue));
}

/** The system text of the plan call. */
export const QUERY_PLAN_SYSTEM_TEXT = `You prepare a search in the memory of a user: notes and earlier conversations of the user with their assistant. You get one question of the user and nothing of the memory.

Decide whether one search with the words of the question is likely to miss a part of what the answer needs. That is the case when the answer needs several separate occurrences, events, items or facts that were probably mentioned at different times or in other words than the question uses, for example for a count, a sum, an average or a comparison.

If so, write up to ${QUERY_PLAN_MAX_QUERIES} short search queries. Each query names one kind of occurrence, one item or one fact that the answer needs, in words the user would have used when mentioning it. Do not repeat the question and do not answer it. If one search is enough, no query is needed.

Reply with one JSON object and nothing else: {"needed": true or false, "queries": ["..."]}. Write the queries in the language of the question.`;

/** SHA-256 of the system text of the plan call. */
export const QUERY_PLAN_HASH = createHash('sha256').update(QUERY_PLAN_SYSTEM_TEXT).digest('hex');

export interface QueryPlan {
  /** The plan asks for sub-queries and names at least one that is kept. */
  needed: boolean;
  /** The kept sub-queries, without the question. */
  queries: string[];
}

const NO_PLAN: QueryPlan = Object.freeze({ needed: false, queries: [] }) as QueryPlan;

/** The JSON object of a reply: the reply itself, or the text from its first `{` to its last `}`. */
function jsonObject(reply: string): unknown {
  const candidates = [reply.trim()];
  const from = reply.indexOf('{');
  const to = reply.lastIndexOf('}');
  if (from >= 0 && to > from) candidates.push(reply.slice(from, to + 1));
  for (const text of candidates) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // The next candidate.
    }
  }
  return undefined;
}

/**
 * Reads the reply of a plan call. Keeps at most 4 queries of 3 to 200
 * characters, with runs of white space as one space, without the question
 * itself and without a duplicate; both are compared after the normalization
 * of the note check. No reply, a reply that is no such object, `needed` other
 * than `true` and a list without a kept query are all no plan.
 */
export function parseQueryPlan(reply: string | null | undefined, question: string): QueryPlan {
  if (typeof reply !== 'string' || reply.trim().length === 0) return { ...NO_PLAN, queries: [] };
  const parsed = jsonObject(reply);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...NO_PLAN, queries: [] };
  const { needed, queries } = parsed as { needed?: unknown; queries?: unknown };
  if (needed !== true || !Array.isArray(queries)) return { ...NO_PLAN, queries: [] };

  const seen = new Set<string>([normalizeForQuote(question)]);
  const kept: string[] = [];
  for (const entry of queries) {
    if (typeof entry !== 'string') continue;
    const query = entry.replace(/\s+/g, ' ').trim();
    if (query.length < QUERY_PLAN_QUERY_MIN_CHARS || query.length > QUERY_PLAN_QUERY_MAX_CHARS) continue;
    const key = normalizeForQuote(query);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(query);
    if (kept.length >= QUERY_PLAN_MAX_QUERIES) break;
  }
  return kept.length > 0 ? { needed: true, queries: kept } : { ...NO_PLAN, queries: [] };
}
