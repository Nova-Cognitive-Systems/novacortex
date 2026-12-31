/**
 * AnswerService: a question in, an answer from the memories of one namespace out.
 *
 * The service searches one namespace, builds a numbered context, and asks a
 * chat model for notes (quoted passages of the entries) and an answer. It
 * checks every note against its entry. A refusal stands only when no valid
 * note exists, or when a second look at the quoted entries refuses as well.
 *
 * At most two model calls are made per answer. The question and the content of
 * the returned memories are sent to the model behind the `AnswerModel` port.
 * Nothing is written to the store.
 */
import type { SearchResult, VectorSearchOptions } from '../../types/memory.js';
import type { MemoryService } from '../memory-service.js';
import {
  buildAnswerContext,
  clampContextChars,
  entryBlock,
  entryByLabel,
  resultsOfNamespace,
  utcDate,
  type AnswerContext,
  type AnswerContextEntry,
} from './context.js';
import { checkNotes, parseReply, type AnswerNote } from './notes.js';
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
  notes: AnswerNote[];
  /** Note lines that did not fit the grammar, and notes that were not valid. */
  notesDropped: number;
  computation?: string;
  secondLook: boolean;
  /** One line on what the entries do not state, after a refusal of the second look. */
  missing?: string;
  /** The mode of the search. */
  mode: 'hybrid' | 'semantic' | 'text';
  context: AnswerContextCounts;
  usage: AnswerUsage;
  protocol: { version: string; hash: string };
  results?: SearchResult[];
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

function counts(context: AnswerContext): AnswerContextCounts {
  return { entries: context.entries.length, characters: context.characters, entriesLeftOut: context.entriesLeftOut };
}

export class AnswerService {
  constructor(
    private readonly memory: MemoryService,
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
  async buildContext(question: string, options: AnswerOptions): Promise<AnswerContextResult> {
    const prepared = await this.prepare(question, options);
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
    const call = async (system: string, user: string, limit: number): Promise<string | null> => {
      usage.calls += 1;
      const reply = await model.completeText(system, user, limit);
      if (!reply) return null;
      usage.inputTokens += Number.isFinite(reply.inputTokens) ? reply.inputTokens : 0;
      usage.outputTokens += Number.isFinite(reply.outputTokens) ? reply.outputTokens : 0;
      return reply.text;
    };
    const result = (fields: Pick<AnswerResult, 'answer' | 'abstained' | 'notes' | 'notesDropped' | 'secondLook'> & {
      computation?: string;
      missing?: string;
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
    if (checked.notes.length === 0) {
      return result({ ...base, answer: parsed.answer, abstained: true, secondLook: false });
    }

    // A refusal with at least one valid note: one more call on the entries that the notes name.
    const second = await call(
      SECOND_LOOK_SYSTEM_TEXT,
      secondLookUserText(date, this.notedEntries(prepared.context, checked.notes), question),
      SECOND_LOOK_MAX_OUTPUT_TOKENS,
    );
    const look = second === null ? null : this.readSecondLook(second);
    if (look?.answer !== undefined) {
      return result({ ...base, answer: look.answer, abstained: false, secondLook: true });
    }
    return result({
      ...base,
      answer: parsed.answer,
      abstained: true,
      secondLook: true,
      ...(look?.missing !== undefined ? { missing: look.missing } : {}),
    });
  }

  private async prepare(question: string, options: AnswerOptions): Promise<Prepared> {
    const found = await this.memory.searchByText(question, searchOptions(options));
    const results = resultsOfNamespace(found.results, options.namespace);
    const context = buildAnswerContext(results, { namespace: options.namespace, maxChars: clampContextChars(options.maxContextChars) });
    return { context, mode: found.mode, results };
  }

  /** The entries that the valid notes name by any of their labels, each in full, in the order of the context. */
  private notedEntries(context: AnswerContext, notes: readonly AnswerNote[]): string {
    const named = new Set<AnswerContextEntry>();
    for (const note of notes) {
      for (const label of [note.label, ...(note.furtherLabels ?? [])]) {
        const entry = entryByLabel(context, label);
        if (entry) named.add(entry);
      }
    }
    return context.entries
      .filter((entry) => named.has(entry))
      .map(entryBlock)
      .join('\n\n');
  }

  /** An answer of the second look, or its refusal with the line on what is missing. */
  private readSecondLook(reply: string): { answer?: string; missing?: string } {
    const answer = parseReply(reply).answer;
    const missing = MISSING_LINE.exec(reply)?.[1]?.trim().slice(0, MISSING_MAX_CHARS);
    if (missing !== undefined || answer.length === 0 || isRefusal(answer)) {
      return missing !== undefined && missing.length > 0 ? { missing } : {};
    }
    return { answer };
  }
}
