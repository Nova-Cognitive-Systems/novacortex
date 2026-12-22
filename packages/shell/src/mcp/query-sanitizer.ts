/**
 * Takes the real question out of a search query that carries a prepended
 * system prompt. A query like that matches almost nothing, because the
 * prompt text dominates it. The prompt comes first, so the question is at
 * the end.
 */

const SHORT_QUERY_CHARS = 200;
const MIN_EXTRACT_CHARS = 10;
const TAIL_CHARS = 500;

export function sanitizeSearchQuery(query: string): string {
  // A short query is never a prompt plus a question.
  if (query.length <= SHORT_QUERY_CHARS) return query;

  // The last sentence that ends with a question mark.
  const question = query.match(/([^.!?]*\?)(?:[^?]*)$/)?.[1]?.trim();
  if (question !== undefined && question.length >= MIN_EXTRACT_CHARS) return question;

  // Else the last sentence.
  const sentences = query.split(/[.!?]+/).filter((sentence) => sentence.trim().length > 0);
  if (sentences.length >= 2) {
    const tail = sentences[sentences.length - 1]!.trim();
    if (tail.length >= MIN_EXTRACT_CHARS) return tail;
  }

  return query.slice(-TAIL_CHARS).trim();
}
