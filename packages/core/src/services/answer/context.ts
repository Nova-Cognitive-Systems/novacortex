/**
 * The context of an answer: one numbered entry per returned memory.
 *
 * An entry is one block: its label in square brackets, the date of the memory
 * (its source time, as a calendar date in UTC) and, on the next line, the
 * content, uncut. Blocks are separated by an empty line. The entries of a
 * search result are in its order and have the labels `1`, `2`, ...
 *
 * A label is a token of an optional capital letter and digits, so entries of
 * another kind can be added as a second list with a label prefix (`P1`, `P2`)
 * without a change to the reply grammar.
 */
import type { SearchResult } from '../../types/memory.js';

export const ANSWER_CONTEXT_DEFAULT_CHARS = 60_000;
export const ANSWER_CONTEXT_MIN_CHARS = 2_000;
export const ANSWER_CONTEXT_MAX_CHARS = 200_000;

/** A label as the context prints it and a note names it. */
export const ANSWER_LABEL_RE = /^[A-Z]?\d+$/;

const SEPARATOR = '\n\n';

export interface AnswerContextEntry {
  readonly label: string;
  readonly content: string;
  /** The calendar date of the entry in UTC, `YYYY-MM-DD`. */
  readonly date?: string;
  /** The id of the memory, for an entry of the search result. */
  readonly memoryId?: string;
}

export interface AnswerContext {
  /** The entries as the model gets them. */
  readonly text: string;
  readonly entries: readonly AnswerContextEntry[];
  /** The length of `text`. */
  readonly characters: number;
  /** Entries that did not fit under the cap. They are left out from the end; no entry is cut. */
  readonly entriesLeftOut: number;
}

export interface AnswerContextOptions {
  /** The searched namespace. A memory of another namespace is never an entry. */
  namespace: string;
  /** Cap of `text` in characters, clamped to 2,000 to 200,000. Default 60,000. */
  maxChars?: number;
}

/** Entries of another kind than the search result, labelled `<prefix>1`, `<prefix>2`, ... */
export interface AnswerContextExtra {
  /** One capital letter. */
  prefix: string;
  entries: ReadonlyArray<{ content: string; date?: Date | string }>;
}

/** The cap of a context: the default, or the given value clamped to its range. */
export function clampContextChars(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ANSWER_CONTEXT_DEFAULT_CHARS;
  return Math.min(ANSWER_CONTEXT_MAX_CHARS, Math.max(ANSWER_CONTEXT_MIN_CHARS, Math.floor(value)));
}

/** A time as a calendar date in UTC, or nothing when it is no valid time. */
export function utcDate(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const time = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString().slice(0, 10);
}

/** The results of the searched namespace, each memory once, in the order of the search. */
export function resultsOfNamespace(results: readonly SearchResult[], namespace: string): SearchResult[] {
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

/** One entry as the model gets it. */
export function entryBlock(entry: AnswerContextEntry): string {
  return `[${entry.label}]${entry.date ? ` ${entry.date}` : ''}\n${entry.content}`;
}

/**
 * Builds the context from a search result and, when given, a second list of
 * entries with a label prefix. The entries of the second list come first.
 * Entries that do not fit under the cap are left out from the end and counted.
 */
export function buildAnswerContext(
  results: readonly SearchResult[],
  options: AnswerContextOptions,
  extra?: AnswerContextExtra,
): AnswerContext {
  const all: AnswerContextEntry[] = [];
  if (extra) {
    if (!/^[A-Z]$/.test(extra.prefix)) throw new Error('the label prefix of a context is one capital letter');
    extra.entries.forEach((entry, index) => {
      const date = utcDate(entry.date);
      all.push({ label: `${extra.prefix}${index + 1}`, content: entry.content, ...(date ? { date } : {}) });
    });
  }
  resultsOfNamespace(results, options.namespace).forEach((result, index) => {
    const date = utcDate(result.memory.metadata?.source?.timestamp);
    all.push({
      label: String(index + 1),
      content: result.memory.content,
      ...(date ? { date } : {}),
      memoryId: result.memory.id.id,
    });
  });

  const cap = clampContextChars(options.maxChars);
  const entries: AnswerContextEntry[] = [];
  let text = '';
  for (const entry of all) {
    const block = entryBlock(entry);
    const next = text.length === 0 ? block : `${text}${SEPARATOR}${block}`;
    if (next.length > cap) break;
    entries.push(entry);
    text = next;
  }
  return { text, entries, characters: text.length, entriesLeftOut: all.length - entries.length };
}

/** The entry with this label, or nothing. A label is compared as it is printed: `p1` is not `P1`. */
export function entryByLabel(context: Pick<AnswerContext, 'entries'>, label: string): AnswerContextEntry | undefined {
  if (!ANSWER_LABEL_RE.test(label)) return undefined;
  return context.entries.find((entry) => entry.label === label);
}
