/**
 * The query sanitizer of MCP. It runs on text a caller sends, on the event
 * loop, so its time must grow with the length of the text and no faster.
 *
 * The first part pins the time on long queries. The second pins the answers:
 * they are the ones of the v1.3.2 pattern, which is kept here as the
 * reference and only ever runs on short texts.
 */
import { describe, expect, it } from 'vitest';
import { sanitizeSearchQuery } from '../../packages/shell/src/mcp/query-sanitizer.js';

const LONG = 200_000;
/** Far above the linear time (a few ms) and far below the quadratic one (tens of seconds), so a busy runner does not fail it. */
const BUDGET_MS = 250;

function elapsedMs(run: () => unknown): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

/** The sanitizer of v1.3.2. Its first pattern needs quadratic time on a text without a question mark. */
function referenceSanitizer(query: string): string {
  if (query.length <= 200) return query;
  const question = query.match(/([^.!?]*\?)(?:[^?]*)$/)?.[1]?.trim();
  if (question !== undefined && question.length >= 10) return question;
  const sentences = query.split(/[.!?]+/).filter((sentence) => sentence.trim().length > 0);
  if (sentences.length >= 2) {
    const tail = sentences[sentences.length - 1]!.trim();
    if (tail.length >= 10) return tail;
  }
  return query.slice(-500).trim();
}

/** A fixed sequence, so a failure names the same text on every run. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

describe('MCP query sanitizer', () => {
  it('finishes a 200,000 character query without a question mark within the time budget', () => {
    const texts: Array<[string, string]> = [
      ['one run of letters', 'a'.repeat(LONG)],
      ['words', 'lorem ipsum '.repeat(LONG / 12)],
      ['sentences', 'A sentence of the prompt. '.repeat(LONG / 26)],
      ['exclamations', 'no! '.repeat(LONG / 4)],
      ['line breaks', 'line\n'.repeat(LONG / 5)],
    ];
    for (const [label, text] of texts) {
      expect(text).not.toContain('?');
      expect(text.length, label).toBeGreaterThanOrEqual(LONG - 30);
      expect(elapsedMs(() => sanitizeSearchQuery(text)), label).toBeLessThan(BUDGET_MS);
    }
  });

  it('finishes a 200,000 character query with question marks within the time budget', () => {
    const texts: Array<[string, string]> = [
      ['question at the start', `What is it? ${'a'.repeat(LONG)}`],
      ['question at the end', `${'a'.repeat(LONG)} what is the deadline?`],
      ['question marks only', '?'.repeat(LONG)],
      ['a question per sentence', 'Is it so? '.repeat(LONG / 10)],
    ];
    for (const [label, text] of texts) {
      expect(elapsedMs(() => sanitizeSearchQuery(text)), label).toBeLessThan(BUDGET_MS);
    }
  });

  it('returns a short query unchanged', () => {
    expect(sanitizeSearchQuery('where does the cat sleep?')).toBe('where does the cat sleep?');
    expect(sanitizeSearchQuery('a'.repeat(200))).toBe('a'.repeat(200));
  });

  it('takes the last question out of a prompt that comes first', () => {
    const prompt = 'You are a helpful assistant. Always answer briefly! '.repeat(6);
    expect(sanitizeSearchQuery(`${prompt}Where does the cat sleep at night?`)).toBe('Where does the cat sleep at night?');
    expect(sanitizeSearchQuery(`${prompt}Is it here? Where does the cat sleep at night?`)).toBe('Where does the cat sleep at night?');
    expect(sanitizeSearchQuery(`${prompt}Where does the cat sleep at night? thanks`)).toBe('Where does the cat sleep at night?');
    expect(sanitizeSearchQuery(`${prompt}\nWhere does the cat\nsleep at night?`)).toBe('Where does the cat\nsleep at night?');
  });

  it('falls back to the last sentence, then to the end of the text', () => {
    const prompt = 'You are a helpful assistant. Always answer briefly! '.repeat(6);
    expect(sanitizeSearchQuery(`${prompt}The cat sleeps on the sofa`)).toBe('The cat sleeps on the sofa');
    // A question and a last sentence that are both too short: the last 500 characters.
    const short = `${'A sentence of the prompt. '.repeat(30)}The cat sleeps on the sofa. Ok?`;
    expect(sanitizeSearchQuery(short)).toBe(short.slice(-500).trim());
    expect(sanitizeSearchQuery('x'.repeat(900))).toBe('x'.repeat(500));
  });

  it('answers as the v1.3.2 pattern does', () => {
    const pieces = ['a', 'bc', 'the cat', ' ', '  ', '\n', '.', '!', '?', '??', '?!', '. ', ' ?', 'where', ' sleeps on the sofa'];
    const next = sequence(20261222);
    for (let round = 0; round < 3000; round += 1) {
      let text = '';
      const length = 150 + Math.floor(next() * 250);
      while (text.length < length) text += pieces[Math.floor(next() * pieces.length)]!;
      expect(sanitizeSearchQuery(text), JSON.stringify(text)).toBe(referenceSanitizer(text));
    }
  });
});
