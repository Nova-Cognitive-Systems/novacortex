/**
 * Takes the real question out of a search query that carries a prepended
 * system prompt. A query like that matches almost nothing, because the
 * prompt text dominates it. The prompt comes first, so the question is at
 * the end.
 */

const SHORT_QUERY_CHARS = 200;
const MIN_EXTRACT_CHARS = 10;
const TAIL_CHARS = 500;

const SENTENCE_END = '.!?';

/**
 * The sentence that ends with the last question mark of the text, or undefined
 * when the text has none. One pass from that question mark back to the
 * sentence end before it: the time grows with the length of the text. The
 * query is text of a caller and this runs on the event loop, so no pattern
 * that can backtrack is used here.
 */
function lastQuestion(query: string): string | undefined {
  const end = query.lastIndexOf('?');
  if (end < 0) return undefined;
  let start = end;
  while (start > 0 && !SENTENCE_END.includes(query[start - 1]!)) start -= 1;
  return query.slice(start, end + 1).trim();
}

export function sanitizeSearchQuery(query: string): string {
  // A short query is never a prompt plus a question.
  if (query.length <= SHORT_QUERY_CHARS) return query;

  const question = lastQuestion(query);
  if (question !== undefined && question.length >= MIN_EXTRACT_CHARS) return question;

  // Else the last sentence.
  const sentences = query.split(/[.!?]+/).filter((sentence) => sentence.trim().length > 0);
  if (sentences.length >= 2) {
    const tail = sentences[sentences.length - 1]!.trim();
    if (tail.length >= MIN_EXTRACT_CHARS) return tail;
  }

  return query.slice(-TAIL_CHARS).trim();
}
