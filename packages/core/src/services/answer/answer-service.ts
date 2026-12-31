/**
 * AnswerService: a question in, an answer from the memories of one namespace out.
 *
 * The service searches one namespace, builds a numbered context, and asks a
 * chat model for notes (quoted passages of the entries) and an answer. It
 * checks every note against its entry. A refusal never stands after one call:
 * the service searches wider, and a second look reads the whole context of
 * the first call and what the wider search added. The refusal stands when the
 * second look refuses as well, and when the second look gives no complete
 * reply: no reply, a reply without an `ANSWER:` line, or a reply that was cut
 * off at its output limit.
 *
 * At most two model calls are made per answer. The question and the content of
 * the returned memories are sent to the model behind the `AnswerModel` port.
 * Nothing is written to the store.
 */
import type { SearchResult, VectorSearchOptions } from '../../types/memory.js';
import type { MemoryService } from '../memory-service.js';
import { RERANK_POOL_MAX } from '../recall/rerank-stage.js';
import {
  buildAnswerContext,
  clampContextChars,
  resultsOfNamespace,
  utcDate,
  type AnswerContext,
} from './context.js';
import { checkNotes, hasAnswerLine, parseReply, type AnswerNote } from './notes.js';
import {
  ANSWER_MAX_OUTPUT_TOKENS,
  ANSWER_PLAIN_SYSTEM_TEXT,
  ANSWER_PROTOCOL_HASH,
  ANSWER_PROTOCOL_VERSION,
  ANSWER_SYSTEM_TEXT,
  PLAIN_MAX_OUTPUT_TOKENS,
  SECOND_LOOK_MAX_OUTPUT_TOKENS,
  SECOND_LOOK_SYSTEM_TEXT,
  answerUserText,
  isRefusal,
  secondLookUserText,
} from './protocol.js';

/** A reply of a chat model with its token counts. */
export interface AnswerModelReply {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /**
   * Whether the endpoint ended the reply at the output limit. A port that
   * knows sets it. Without it the service takes a reply with as many output
   * tokens as the limit allows as cut off.
   */
  truncated?: boolean;
}

/** The port to a chat model. */
export interface AnswerModel {
  /** One completion for a system text and a user text. Nothing when the model gave no reply. */
  completeText(system: string, user: string, maxOutputTokens: number): Promise<AnswerModelReply | null>;
}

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

export interface AnswerOptions {
  /** The one namespace that is searched. */
  namespace: string;
  /** Options of the text search. Default: `limit` 10, `expandTurns` 2. */
  search?: AnswerSearchOptions;
  /** The current date that the model is told. Default: the time of the call. */
  now?: Date | string;
  /** `false` asks for the answer only: one call, no note check, no second look. Default `true`. */
  notes?: boolean;
  /** Cap of the context in characters, clamped to 2,000 to 200,000. Default 60,000. */
  maxContextChars?: number;
  /** Return the search results that the context was built from. Default `false`. */
  includeResults?: boolean;
}

export interface AnswerContextRequest extends AnswerOptions {
  /** `true` builds the context of the second look: the context of the first call and the entries of the wider search. Default `false`. */
  secondLook?: boolean;
}

export interface AnswerContextCounts {
  entries: number;
  characters: number;
  entriesLeftOut: number;
}

export interface AnswerUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

export interface AnswerResult {
  answer: string;
  /** The answer is the refusal. */
  abstained: boolean;
  /** At least one note is valid. True also for a refusal that stands after the second look. */
  grounded: boolean;
  /** The valid notes of the call that gave the result. After a second look without a valid note: those of the first call. */
  notes: AnswerNote[];
  /** Note lines that did not fit the grammar, and notes that were not valid. */
  notesDropped: number;
  computation?: string;
  secondLook: boolean;
  /** One line on what the entries do not state, after a refusal of the second look. */
  missing?: string;
  /** The mode of the search. */
  mode: 'hybrid' | 'semantic' | 'text';
  /** The context of the first call. */
  context: AnswerContextCounts;
  /** The context of the second look, when it ran: the context of the first call and the entries of the wider search. */
  secondLookContext?: AnswerContextCounts;
  /**
   * `true` when the second look gave no complete reply: no reply, a reply
   * without an `ANSWER:` line, or a reply that was cut off at its output
   * limit. The refusal of the first call is then the result.
   */
  secondLookIncomplete?: boolean;
  usage: AnswerUsage;
  protocol: { version: string; hash: string };
  /** The search results of the context of the first call. */
  results?: SearchResult[];
  /** The search results of the context of the second look, when it ran. */
  secondLookResults?: SearchResult[];
}

export interface AnswerContextResult {
  context: AnswerContextCounts;
  mode: 'hybrid' | 'semantic' | 'text';
  /** The entries as the model would get them. */
  text: string;
  results?: SearchResult[];
}

export type AnswerErrorCode = 'model_not_configured' | 'no_reply';

/** `model_not_configured`: the service has no model. `no_reply`: the model gave no reply to the first call. */
export class AnswerError extends Error {
  readonly code: AnswerErrorCode;

  constructor(code: AnswerErrorCode, message?: string) {
    super(message ?? (code === 'no_reply' ? 'the model gave no reply' : 'no model is configured'));
    this.name = 'AnswerError';
    this.code = code;
  }
}

interface Prepared {
  context: AnswerContext;
  mode: 'hybrid' | 'semantic' | 'text';
  results: SearchResult[];
}

const MISSING_LINE = /^\s*MISSING:\s*(.*)$/im;
const MISSING_MAX_CHARS = 300;

function searchOptions(options: AnswerOptions): Omit<VectorSearchOptions, 'vector'> {
  const given = (options.search ?? {}) as Record<string, unknown>;
  const picked: Record<string, unknown> = { ...ANSWER_SEARCH_DEFAULTS };
  for (const key of ANSWER_SEARCH_OPTION_KEYS) {
    if (given[key] !== undefined) picked[key] = given[key];
  }
  const limit = Number(picked['limit']);
  picked['limit'] = Number.isFinite(limit) ? Math.min(ANSWER_SEARCH_MAX_LIMIT, Math.max(1, Math.floor(limit))) : ANSWER_SEARCH_DEFAULTS.limit;
  // The namespace is the isolation of an answer. It is never taken from the search options.
  return { ...picked, namespace: options.namespace } as Omit<VectorSearchOptions, 'vector'>;
}

/**
 * The search of the second look, with the question of the first call: the
 * widest search that an answer may ask for. It returns `ANSWER_SEARCH_MAX_LIMIT`
 * memories, and a reranker reads its largest pool of candidates; every other
 * option is the one of the first call, the neighbour turns included.
 *
 * A first search ranks a pool of candidates and returns the head of it. A
 * turn that states what is asked in other words than the question is ranked
 * below that head or outside the pool, and so is a turn that is one of
 * several that a question needs. The wider search reaches those.
 */
export function widerSearch(base: Omit<VectorSearchOptions, 'vector'>): Omit<VectorSearchOptions, 'vector'> {
  return { ...base, limit: ANSWER_SEARCH_MAX_LIMIT, rerankPool: RERANK_POOL_MAX };
}

function counts(context: AnswerContext): AnswerContextCounts {
  return { entries: context.entries.length, characters: context.characters, entriesLeftOut: context.entriesLeftOut };
}

export class AnswerService {
  constructor(
    private readonly memory: Pick<MemoryService, 'searchByText'>,
    private readonly model: AnswerModel | null,
  ) {}

  /** True when a model is configured. `buildContext` works without one. */
  isEnabled(): boolean {
    return this.model !== null;
  }

  /**
   * Runs the search and builds the context that `answer` would send for the
   * same question and options. Makes no model call.
   */
  async buildContext(question: string, options: AnswerContextRequest): Promise<AnswerContextResult> {
    const first = await this.prepare(question, options);
    const prepared = options.secondLook === true ? await this.widen(question, options, first) : first;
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

    const prepared = await this.prepare(question, options);
    const date = utcDate(options.now) ?? utcDate(new Date())!;
    const usage: AnswerUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
    // The last reply was cut off at its output limit: the port says so, or it
    // says nothing and the reply has as many output tokens as the limit allows.
    let cut = false;
    const call = async (system: string, user: string, limit: number): Promise<string | null> => {
      usage.calls += 1;
      cut = false;
      const reply = await model.completeText(system, user, limit);
      if (!reply) return null;
      usage.inputTokens += Number.isFinite(reply.inputTokens) ? reply.inputTokens : 0;
      usage.outputTokens += Number.isFinite(reply.outputTokens) ? reply.outputTokens : 0;
      cut = typeof reply.truncated === 'boolean' ? reply.truncated : Number.isFinite(reply.outputTokens) && reply.outputTokens >= limit;
      return reply.text;
    };
    const result = (fields: Pick<AnswerResult, 'answer' | 'abstained' | 'notes' | 'notesDropped' | 'secondLook'> & {
      computation?: string;
      missing?: string;
      secondLookContext?: AnswerContextCounts;
      secondLookIncomplete?: boolean;
      secondLookResults?: SearchResult[];
    }): AnswerResult => ({
      ...fields,
      // One rule on every path: the result holds at least one valid note.
      grounded: fields.notes.length > 0,
      mode: prepared.mode,
      context: counts(prepared.context),
      usage,
      protocol: { version: ANSWER_PROTOCOL_VERSION, hash: ANSWER_PROTOCOL_HASH },
      ...(options.includeResults ? { results: prepared.results } : {}),
    });

    const user = answerUserText(date, prepared.context.text, question);

    if (options.notes === false) {
      const reply = await call(ANSWER_PLAIN_SYSTEM_TEXT, user, PLAIN_MAX_OUTPUT_TOKENS);
      if (reply === null) throw new AnswerError('no_reply');
      const answer = parseReply(reply).answer;
      return result({ answer, abstained: isRefusal(answer), notes: [], notesDropped: 0, secondLook: false });
    }

    const reply = await call(ANSWER_SYSTEM_TEXT, user, ANSWER_MAX_OUTPUT_TOKENS);
    if (reply === null) throw new AnswerError('no_reply');
    const parsed = parseReply(reply);
    const checked = checkNotes(parsed, prepared.context);
    const base = {
      notes: checked.notes,
      notesDropped: parsed.dropped + checked.dropped,
      ...(parsed.computation !== undefined ? { computation: parsed.computation } : {}),
    };

    if (!isRefusal(parsed.answer)) {
      return result({ ...base, answer: parsed.answer, abstained: false, secondLook: false });
    }

    // A refusal, with or without a note: a wider search, and one more call on
    // the whole context of the first call and the entries that the search added.
    const wide = await this.widen(question, options, prepared);
    const seen = {
      secondLookContext: counts(wide.context),
      ...(options.includeResults ? { secondLookResults: wide.results } : {}),
    };
    const second = await call(SECOND_LOOK_SYSTEM_TEXT, secondLookUserText(date, wide.context.text, question), SECOND_LOOK_MAX_OUTPUT_TOKENS);
    const look = second === null ? null : this.readSecondLook(second, wide.context, cut);
    // The notes of the result are those of the second look when it wrote a valid one.
    const notes = look && look.notes.length > 0 ? look.notes : checked.notes;
    const dropped = base.notesDropped + (look?.dropped ?? 0);
    // An answer overturns the refusal only when the reply is complete and with
    // a passage that was found in an entry.
    if (look?.answer !== undefined && notes.length > 0) {
      return result({
        notes,
        notesDropped: dropped,
        ...(look.computation !== undefined ? { computation: look.computation } : {}),
        answer: look.answer,
        abstained: false,
        secondLook: true,
        ...seen,
      });
    }
    return result({
      ...base,
      notes,
      notesDropped: dropped,
      answer: parsed.answer,
      abstained: true,
      secondLook: true,
      ...(look?.missing !== undefined ? { missing: look.missing } : {}),
      ...(look === null || look.incomplete ? { secondLookIncomplete: true } : {}),
      ...seen,
    });
  }

  private async prepare(question: string, options: AnswerOptions): Promise<Prepared> {
    const found = await this.memory.searchByText(question, searchOptions(options));
    const results = resultsOfNamespace(found.results, options.namespace);
    const context = buildAnswerContext(results, { namespace: options.namespace, maxChars: clampContextChars(options.maxContextChars) });
    return { context, mode: found.mode, results };
  }

  /**
   * The context of the second look: the results of the first call in their
   * order, so every entry keeps its label, and after them what the wider
   * search returned and the first call did not have. The cap is the same.
   */
  private async widen(question: string, options: AnswerOptions, first: Prepared): Promise<Prepared> {
    const base = searchOptions(options);
    const seen = new Set(first.results.map((result) => result.memory.id.id));
    const added: SearchResult[] = [];
    const found = await this.memory.searchByText(question, widerSearch(base));
    for (const result of resultsOfNamespace(found.results, options.namespace)) {
      if (seen.has(result.memory.id.id)) continue;
      seen.add(result.memory.id.id);
      added.push(result);
    }
    const results = [...first.results, ...added];
    const context = buildAnswerContext(results, { namespace: options.namespace, maxChars: clampContextChars(options.maxContextChars) });
    return { context, mode: first.mode, results };
  }

  /**
   * An answer of the second look with its checked notes, or its refusal with
   * the line on what is missing.
   *
   * The second look gives an answer only in a complete reply. A reply that
   * was cut off at its output limit is not an answer, whatever it holds: its
   * answer line may be missing or end in the middle of a word. A reply
   * without an `ANSWER:` line is not an answer either; the rule of the first
   * call, which takes such a reply as the answer, would turn a list of notes
   * into the answer here.
   */
  private readSecondLook(
    reply: string,
    context: AnswerContext,
    cut: boolean,
  ): { answer?: string; missing?: string; notes: AnswerNote[]; dropped: number; computation?: string; incomplete: boolean } {
    const missing = MISSING_LINE.exec(reply)?.[1]?.trim().slice(0, MISSING_MAX_CHARS);
    if (!hasAnswerLine(reply)) {
      // A line on what is missing is a refusal of its own; anything else is a reply that was not finished.
      return { notes: [], dropped: 0, incomplete: cut || missing === undefined, ...(missing !== undefined && missing.length > 0 ? { missing } : {}) };
    }
    const parsed = parseReply(reply);
    const checked = checkNotes(parsed, context);
    const read = { notes: checked.notes, dropped: parsed.dropped + checked.dropped, incomplete: cut };
    if (cut) return { ...read, ...(missing !== undefined && missing.length > 0 ? { missing } : {}) };
    if (missing !== undefined || parsed.answer.length === 0 || isRefusal(parsed.answer)) {
      return { ...read, ...(missing !== undefined && missing.length > 0 ? { missing } : {}) };
    }
    return { ...read, answer: parsed.answer, ...(parsed.computation !== undefined ? { computation: parsed.computation } : {}) };
  }
}
