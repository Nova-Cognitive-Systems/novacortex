/**
 * AnswerService: a question in, an answer from the memories of one namespace out.
 *
 * The service searches one namespace, builds a numbered context, and asks a
 * chat model for notes (quoted passages of the entries) and an answer. For a
 * question that counts or computes the notes are an enumeration, one line per
 * occurrence, followed by one `COMPUTE:` line (protocol.ts). The service
 * checks every note against its entry and computes nothing itself.
 *
 * With `decompose` the service first asks the model for sub-queries, from the
 * question alone (query-plan.ts), and searches with the question and the
 * sub-queries in one call of `searchByQueries`. Without a plan it searches
 * with the question, as `searchByText` does.
 *
 * At most two model calls are made per answer: the plan call and the answer
 * call. The question is sent to the model on both; the content of the
 * returned memories is sent on the answer call only. Nothing is written to
 * the store, and the sub-queries are not logged.
 */
import type { MultiQuerySearchOptions, SearchResult, VectorSearchOptions } from '../../types/memory.js';
import type { MemoryService } from '../memory-service.js';
import {
  ANSWER_MAX_OUTPUT_TOKENS,
  ANSWER_PROTOCOL_HASH,
  ANSWER_PROTOCOL_VERSION,
  ANSWER_SYSTEM_TEXT,
  answerUserText,
  checkNotes,
  isRefusal,
  parseReply,
  type AnswerNote,
  type NoteEntry,
} from './protocol.js';
import {
  DECOMPOSE_MODES,
  QUERY_PLAN_MAX_OUTPUT_TOKENS,
  QUERY_PLAN_SYSTEM_TEXT,
  hasDecomposeCue,
  parseQueryPlan,
  type DecomposeMode,
} from './query-plan.js';

/** A reply of a chat model with its token counts. */
export interface AnswerModelReply {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /**
   * The reply ended at the output limit. Without this field the service takes
   * a reply with as many output tokens as the limit allows as cut.
   */
  truncated?: boolean;
}

/** The port to a chat model. */
export interface AnswerModel {
  /** One completion for a system text and a user text. Nothing when the model gave no reply. */
  completeText(system: string, user: string, maxOutputTokens: number): Promise<AnswerModelReply | null>;
}

/** The two searches of the memory service that an answer uses. */
export type AnswerSearch = Pick<MemoryService, 'searchByText' | 'searchByQueries'>;

/** The options of the text search that an answer may set. The namespace is not among them. */
export const ANSWER_SEARCH_OPTION_KEYS = Object.freeze([
  'limit',
  'expandTurns',
  'expandRelations',
  'rerank',
  'rerankPool',
  'memoryTypes',
  'tags',
  'minSalience',
  'asOf',
  'includeInvalidated',
  'resolveToCurrent',
  'recencyWeight',
  'graphBoost',
  'parseTemporal',
] as const);

export type AnswerSearchOptions = Partial<Pick<VectorSearchOptions, (typeof ANSWER_SEARCH_OPTION_KEYS)[number]>>;

export const ANSWER_SEARCH_DEFAULTS = Object.freeze({ limit: 10, expandTurns: 2 });
export const ANSWER_SEARCH_MAX_LIMIT = 50;

export const ANSWER_CONTEXT_DEFAULT_CHARS = 60_000;
export const ANSWER_CONTEXT_MIN_CHARS = 2_000;
export const ANSWER_CONTEXT_MAX_CHARS = 200_000;

export interface AnswerOptions {
  /** The one namespace that is searched. */
  namespace: string;
  /** Options of the text search. Default: `limit` 10, `expandTurns` 2. */
  search?: AnswerSearchOptions;
  /** The current date that the model is told. Default: the time of the call. */
  now?: Date | string;
  /** Cap of the context in characters, clamped to 2,000 to 200,000. Default 60,000. */
  maxContextChars?: number;
  /** Return the search results that the context was built from. Default `false`. */
  includeResults?: boolean;
  /**
   * Search with sub-queries beside the question. `off` (default): never.
   * `auto`: ask the model for a plan when the question holds a cue of
   * `DECOMPOSE_CUES`. `always`: ask for a plan for every question.
   */
  decompose?: DecomposeMode;
}

export interface AnswerContextCounts {
  entries: number;
  characters: number;
  entriesLeftOut: number;
}

export interface AnswerUsage {
  /** Model calls that were made, with or without a reply. */
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

export interface AnswerDecomposition {
  /** The plan call was made. */
  planCalled: boolean;
  /** The plan asked for sub-queries and at least one was kept. */
  needed: boolean;
  /** The sub-queries of the search, without the question. */
  queries: string[];
}

export interface AnswerResult {
  answer: string;
  /** The answer is the refusal. */
  abstained: boolean;
  /** The valid notes. For a question that counts or computes: one note per occurrence, with its value. */
  notes: AnswerNote[];
  /** Note lines that did not fit the grammar, and notes that were not valid. */
  notesDropped: number;
  /** The text of the `COMPUTE:` line, as the model wrote it. */
  computation?: string;
  /** The mode of the search. */
  mode: 'hybrid' | 'semantic' | 'text';
  decomposition: AnswerDecomposition;
  context: AnswerContextCounts;
  usage: AnswerUsage;
  protocol: { version: string; hash: string };
  /** The search results of the context. */
  results?: SearchResult[];
}

export interface AnswerContextResult {
  context: AnswerContextCounts;
  mode: 'hybrid' | 'semantic' | 'text';
  /** The entries as the model would get them. */
  text: string;
  results?: SearchResult[];
}

export type AnswerErrorCode = 'model_not_configured' | 'no_reply' | 'incomplete_reply';

const ANSWER_ERROR_MESSAGES: Record<AnswerErrorCode, string> = {
  model_not_configured: 'no model is configured',
  no_reply: 'the model gave no reply',
  incomplete_reply: 'the model gave no complete reply',
};

/**
 * `model_not_configured`: the service has no model. `no_reply`: the model
 * gave no reply to the answer call. `incomplete_reply`: the reply of the
 * answer call was cut at its output limit, or it is a list of notes without
 * an `ANSWER:` line. No answer is read from such a reply: a count from a cut
 * enumeration would be a wrong count.
 */
export class AnswerError extends Error {
  readonly code: AnswerErrorCode;

  constructor(code: AnswerErrorCode, message?: string) {
    super(message ?? ANSWER_ERROR_MESSAGES[code]);
    this.name = 'AnswerError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// The context: one numbered entry per returned memory
// ---------------------------------------------------------------------------

export interface AnswerContext {
  /** The entries as the model gets them. */
  readonly text: string;
  readonly entries: readonly NoteEntry[];
  /** The length of `text`. */
  readonly characters: number;
  /** Entries that did not fit under the cap. They are left out from the end; no entry is cut. */
  readonly entriesLeftOut: number;
}

const ENTRY_SEPARATOR = '\n\n';

/** The cap of a context: the default, or the given value clamped to its range. */
export function clampContextChars(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ANSWER_CONTEXT_DEFAULT_CHARS;
  return Math.min(ANSWER_CONTEXT_MAX_CHARS, Math.max(ANSWER_CONTEXT_MIN_CHARS, Math.floor(value)));
}

/** A time as a calendar date in UTC, or nothing when it is no valid time. */
function utcDate(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const time = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString().slice(0, 10);
}

/** The results of the searched namespace, each memory once, in the order of the search. */
function resultsOfNamespace(results: readonly SearchResult[], namespace: string): SearchResult[] {
  const seen = new Set<string>();
  const kept: SearchResult[] = [];
  for (const result of results) {
    const id = result?.memory?.id;
    if (!id || id.namespace !== namespace || seen.has(id.id)) continue;
    seen.add(id.id);
    kept.push(result);
  }
  return kept;
}

/**
 * Builds the context from a search result. An entry is one block: its label
 * in square brackets, the date of the memory (its source time, as a calendar
 * date in UTC) and, on the next line, the content, uncut. Blocks are
 * separated by an empty line. The entries are in the order of the search and
 * have the labels `1`, `2`, ... A memory of another namespace is never an
 * entry. Entries that do not fit under the cap are left out from the end and
 * counted.
 */
export function buildAnswerContext(
  results: readonly SearchResult[],
  options: { namespace: string; maxChars?: number },
): AnswerContext {
  const cap = clampContextChars(options.maxChars);
  const all = resultsOfNamespace(results, options.namespace);
  const entries: NoteEntry[] = [];
  let text = '';
  for (let index = 0; index < all.length; index += 1) {
    const memory = all[index]!.memory;
    const date = utcDate(memory.metadata?.source?.timestamp);
    const label = String(index + 1);
    const block = `[${label}]${date ? ` ${date}` : ''}\n${memory.content}`;
    const next = text.length === 0 ? block : `${text}${ENTRY_SEPARATOR}${block}`;
    if (next.length > cap) break;
    entries.push({ label, content: memory.content, ...(date ? { date } : {}), memoryId: memory.id.id });
    text = next;
  }
  return { text, entries, characters: text.length, entriesLeftOut: all.length - entries.length };
}

// ---------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------

interface Prepared {
  context: AnswerContext;
  mode: 'hybrid' | 'semantic' | 'text';
  results: SearchResult[];
}

function searchOptions(options: AnswerOptions): MultiQuerySearchOptions {
  const given = (options.search ?? {}) as Record<string, unknown>;
  const picked: Record<string, unknown> = { ...ANSWER_SEARCH_DEFAULTS };
  for (const key of ANSWER_SEARCH_OPTION_KEYS) {
    if (given[key] !== undefined) picked[key] = given[key];
  }
  const limit = Number(picked['limit']);
  picked['limit'] = Number.isFinite(limit) ? Math.min(ANSWER_SEARCH_MAX_LIMIT, Math.max(1, Math.floor(limit))) : ANSWER_SEARCH_DEFAULTS.limit;
  // The namespace is the isolation of an answer. It is never taken from the search options.
  return { ...picked, namespace: options.namespace } as MultiQuerySearchOptions;
}

function counts(context: AnswerContext): AnswerContextCounts {
  return { entries: context.entries.length, characters: context.characters, entriesLeftOut: context.entriesLeftOut };
}

function decomposeMode(options: AnswerOptions): DecomposeMode {
  const mode = options.decompose ?? 'off';
  if (!DECOMPOSE_MODES.includes(mode)) {
    throw new TypeError(`decompose must be one of ${DECOMPOSE_MODES.join(', ')}`);
  }
  return mode;
}

export class AnswerService {
  constructor(
    private readonly memory: AnswerSearch,
    private readonly model: AnswerModel | null,
  ) {}

  /** True when a model is configured. `buildContext` works without one. */
  isEnabled(): boolean {
    return this.model !== null;
  }

  /**
   * Runs the search with the question alone and builds the context that
   * `answer` would send for it without a plan. Makes no model call.
   */
  async buildContext(question: string, options: AnswerOptions): Promise<AnswerContextResult> {
    const prepared = await this.prepare(question, [], options);
    return {
      context: counts(prepared.context),
      mode: prepared.mode,
      text: prepared.context.text,
      ...(options.includeResults ? { results: prepared.results } : {}),
    };
  }

  async answer(question: string, options: AnswerOptions): Promise<AnswerResult> {
    const model = this.model;
    if (!model) throw new AnswerError('model_not_configured');
    const mode = decomposeMode(options);

    const usage: AnswerUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
    const call = async (system: string, user: string, limit: number): Promise<AnswerModelReply | null> => {
      usage.calls += 1;
      const reply = await model.completeText(system, user, limit);
      if (!reply) return null;
      usage.inputTokens += Number.isFinite(reply.inputTokens) ? reply.inputTokens : 0;
      usage.outputTokens += Number.isFinite(reply.outputTokens) ? reply.outputTokens : 0;
      return reply;
    };

    // The plan call gets the question and nothing of the store.
    const decomposition: AnswerDecomposition = { planCalled: false, needed: false, queries: [] };
    if (mode === 'always' || (mode === 'auto' && hasDecomposeCue(question))) {
      decomposition.planCalled = true;
      const planReply = await call(QUERY_PLAN_SYSTEM_TEXT, question, QUERY_PLAN_MAX_OUTPUT_TOKENS);
      const plan = parseQueryPlan(planReply?.text ?? null, question);
      decomposition.needed = plan.needed;
      decomposition.queries = plan.queries;
    }

    const prepared = await this.prepare(question, decomposition.queries, options);
    const date = utcDate(options.now) ?? utcDate(new Date())!;
    const reply = await call(ANSWER_SYSTEM_TEXT, answerUserText(date, prepared.context.text, question), ANSWER_MAX_OUTPUT_TOKENS);
    if (reply === null) throw new AnswerError('no_reply');
    // A reply that ended at the output limit may stop inside the list or inside the answer.
    const cut = reply.truncated ?? reply.outputTokens >= ANSWER_MAX_OUTPUT_TOKENS;
    const parsed = parseReply(reply.text);
    if (cut || parsed.unfinished) throw new AnswerError('incomplete_reply');
    const checked = checkNotes(parsed, prepared.context.entries);

    return {
      answer: parsed.answer,
      abstained: isRefusal(parsed.answer),
      notes: checked.notes,
      notesDropped: parsed.dropped + checked.dropped,
      ...(parsed.computation !== undefined ? { computation: parsed.computation } : {}),
      mode: prepared.mode,
      decomposition,
      context: counts(prepared.context),
      usage,
      protocol: { version: ANSWER_PROTOCOL_VERSION, hash: ANSWER_PROTOCOL_HASH },
      ...(options.includeResults ? { results: prepared.results } : {}),
    };
  }

  /** One search: with the question alone, or with the question first and the sub-queries after it. */
  private async prepare(question: string, subQueries: readonly string[], options: AnswerOptions): Promise<Prepared> {
    const search = searchOptions(options);
    const found = subQueries.length > 0
      ? await this.memory.searchByQueries([question, ...subQueries], search)
      : await this.memory.searchByText(question, search);
    const results = resultsOfNamespace(found.results, options.namespace);
    const context = buildAnswerContext(results, { namespace: options.namespace, maxChars: options.maxContextChars });
    return { context, mode: found.mode, results };
  }
}
