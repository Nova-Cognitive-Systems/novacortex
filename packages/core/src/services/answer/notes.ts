/**
 * The reply grammar of the answer service and the check of its notes.
 *
 *   NOTES:
 *   - [<label>] "<quote>"
 *   - [<label>, <label>] "<quote>" => <value>
 *   COMPUTE: <text>
 *   ANSWER: <text>
 *
 * `parseReply` reads a reply into its parts and checks nothing against a
 * context. `checkNotes` keeps the notes whose labels name entries of the
 * context and whose quote is a passage of the first entry.
 */
import { ANSWER_LABEL_RE, entryByLabel, type AnswerContext } from './context.js';

/** A note as the reply states it. */
export interface RawNote {
  /** The first label names the entry of the quote; further labels name entries that state the same. */
  labels: string[];
  quote: string;
  value?: string;
}

export interface ParsedReply {
  notes: RawNote[];
  /** Lines of the notes that do not fit the grammar. */
  dropped: number;
  /** The text of the `COMPUTE:` line. It is returned and not evaluated. */
  computation?: string;
  answer: string;
}

/** A note that passed the check. */
export interface AnswerNote {
  /** The label of the entry the quote is taken from. */
  label: string;
  /** The id of the memory of that entry, when the entry is a memory. */
  memoryId?: string;
  /** The date of that entry. */
  date?: string;
  quote: string;
  furtherLabels?: string[];
  value?: string;
}

export interface CheckedNotes {
  notes: AnswerNote[];
  /** Notes that were not valid. */
  dropped: number;
}

export const NOTE_VALUE_MAX_CHARS = 200;
export const NOTE_QUOTE_MIN_CHARS = 8;
export const NOTES_KEPT = 12;
export const NOTES_KEPT_WITH_COMPUTATION = 30;

const OPENING_MARKS = '"\u201c\u201d\u201e\u201f\u00ab\u00bb';
const CLOSING_MARKS = OPENING_MARKS;
const MARK = `[${OPENING_MARKS}]`;

const NOTES_LINE = /^\s*NOTES:\s*(.*)$/i;
const COMPUTE_LINE = /^\s*COMPUTE:\s*(.*)$/i;
const ANSWER_LINE = /^\s*ANSWER:\s*(.*)$/i;
const NOTE_LINE = new RegExp(`^\\s*-\\s*\\[([^\\]]*)\\]\\s*${MARK}(.*)$`);
const VALUE_SPLIT = new RegExp(`${MARK} => `);

/** One line of the notes, or nothing when it does not fit the grammar. */
function parseNoteLine(line: string): RawNote | null {
  const match = NOTE_LINE.exec(line);
  if (!match) return null;
  const labels = match[1]!.split(',').map((label) => label.trim());
  if (labels.length === 0 || labels.some((label) => !ANSWER_LABEL_RE.test(label))) return null;

  const rest = match[2]!;
  const split = VALUE_SPLIT.exec(rest);
  if (split) {
    const quote = rest.slice(0, split.index);
    const value = rest.slice(split.index + split[0].length).trim().slice(0, NOTE_VALUE_MAX_CHARS);
    if (quote.trim().length === 0) return null;
    return { labels, quote, ...(value.length > 0 ? { value } : {}) };
  }
  let end = -1;
  for (let index = rest.length - 1; index >= 0; index -= 1) {
    if (CLOSING_MARKS.includes(rest[index]!)) {
      end = index;
      break;
    }
  }
  if (end < 0) return null;
  const quote = rest.slice(0, end);
  if (quote.trim().length === 0) return null;
  return { labels, quote };
}

/** Whether a reply has an `ANSWER:` line. */
export function hasAnswerLine(reply: string): boolean {
  return reply.split(/\r?\n/).some((line) => ANSWER_LINE.test(line));
}

/**
 * Reads a reply. A reply without an `ANSWER:` line is taken as the answer,
 * with no notes. The answer runs from its line to the end of the reply.
 */
export function parseReply(reply: string): ParsedReply {
  const lines = reply.split(/\r?\n/);
  const answerAt = lines.findIndex((line) => ANSWER_LINE.test(line));
  if (answerAt < 0) return { notes: [], dropped: 0, answer: reply.trim() };

  const answer = [ANSWER_LINE.exec(lines[answerAt]!)![1]!, ...lines.slice(answerAt + 1)].join('\n').trim();
  const notes: RawNote[] = [];
  let dropped = 0;
  let computation: string | undefined;
  let section: 'before' | 'notes' | 'after' = 'before';

  const readNote = (line: string): void => {
    const note = parseNoteLine(line);
    if (note) notes.push(note);
    else dropped += 1;
  };

  for (const line of lines.slice(0, answerAt)) {
    const compute = COMPUTE_LINE.exec(line);
    if (compute) {
      // At most one line; a second one is ignored.
      if (computation === undefined && compute[1]!.trim().length > 0) computation = compute[1]!.trim();
      section = 'after';
      continue;
    }
    if (section === 'before') {
      const start = NOTES_LINE.exec(line);
      if (!start) continue;
      section = 'notes';
      const inline = start[1]!.trim();
      if (inline.length > 0 && !/^none\.?$/i.test(inline)) readNote(inline);
      continue;
    }
    if (section === 'notes' && line.trim().length > 0) readNote(line);
  }
  return { notes, dropped, ...(computation !== undefined ? { computation } : {}), answer };
}

/** A text for the comparison of a quote with an entry: Unicode NFKC, runs of white space to one space, case ignored. */
export function normalizeForQuote(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Keeps the valid notes. A note is valid when every label of it names an
 * entry of the context, its normalized quote has at least 8 characters, and
 * that quote is part of the normalized content of the first entry. At most 12
 * valid notes are kept, 30 when the reply has a `COMPUTE:` line.
 */
export function checkNotes(parsed: ParsedReply, context: Pick<AnswerContext, 'entries'>): CheckedNotes {
  const limit = parsed.computation !== undefined ? NOTES_KEPT_WITH_COMPUTATION : NOTES_KEPT;
  const contents = new Map<string, string>();
  const notes: AnswerNote[] = [];
  let dropped = 0;

  for (const raw of parsed.notes) {
    const entries = raw.labels.map((label) => entryByLabel(context, label));
    const first = entries[0];
    const quote = normalizeForQuote(raw.quote);
    let valid = first !== undefined && entries.every((entry) => entry !== undefined) && quote.length >= NOTE_QUOTE_MIN_CHARS;
    if (valid) {
      let content = contents.get(first!.label);
      if (content === undefined) {
        content = normalizeForQuote(first!.content);
        contents.set(first!.label, content);
      }
      valid = content.includes(quote);
    }
    if (!valid) {
      dropped += 1;
      continue;
    }
    if (notes.length >= limit) continue;
    const further = raw.labels.slice(1);
    notes.push({
      label: first!.label,
      ...(first!.memoryId !== undefined ? { memoryId: first!.memoryId } : {}),
      ...(first!.date !== undefined ? { date: first!.date } : {}),
      quote: raw.quote.trim(),
      ...(further.length > 0 ? { furtherLabels: further } : {}),
      ...(raw.value !== undefined ? { value: raw.value } : {}),
    });
  }
  return { notes, dropped };
}
