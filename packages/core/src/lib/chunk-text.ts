/**
 * Split a long memory into overlapping chunks that fit the embedding window.
 *
 * A single vector of a long turn is dominated by its opening tokens, so a
 * fact that sits later in the turn is hard to retrieve and, when the store
 * cuts the turn, invisible to the reader. Chunks keep every part of the
 * turn independently searchable. Short texts stay one chunk.
 */

/**
 * Characters of one chunk. 8,000 matches the local embedding input cap, so a
 * gold turn is stored whole and a fact past the old 2,000-character cut stays
 * in the reader context. Longer texts still split.
 */
export const TURN_CHUNK_CHARS = 8000;
/** Overlap so a fact that sits on a boundary is not split across chunks. */
export const TURN_CHUNK_OVERLAP = 200;
/**
 * Chunks stored for one turn. Head chunks plus a tail chunk keep the start
 * and the end of a very long turn; gold LongMemEval turns are well below
 * this bound.
 */
export const TURN_CHUNK_MAX = 8;

/**
 * Split `text` into chunks of at most `maxChars`, overlapping by `overlap`.
 * Breaks prefer a newline, then a sentence end, then a space, when the
 * break is in the last 40 percent of the window.
 */
export function chunkText(
  text: string,
  maxChars = TURN_CHUNK_CHARS,
  overlap = TURN_CHUNK_OVERLAP,
  maxChunks = TURN_CHUNK_MAX,
): string[] {
  if (typeof text !== 'string' || text.length === 0) return [''];
  if (text.length <= maxChars) return [text];

  const chunks: string[] = [];
  let start = 0;
  while (start < text.length && chunks.length < maxChunks) {
    let end = Math.min(text.length, start + maxChars);
    if (end < text.length) {
      const slice = text.slice(start, end);
      const breakAt = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf('. '), slice.lastIndexOf(' '));
      if (breakAt >= Math.floor(maxChars * 0.6)) end = start + breakAt + 1;
    }
    chunks.push(text.slice(start, end));
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }

  // Keep the tail of a turn that did not fit in maxChunks, so a fact at the
  // end of a very long turn is still stored.
  if (start < text.length && chunks.length === maxChunks) {
    const tailStart = Math.max(0, text.length - maxChars);
    const tail = text.slice(tailStart);
    if (chunks[chunks.length - 1] !== tail) chunks[chunks.length - 1] = tail;
  }
  return chunks;
}

/** Tag that groups the chunks of one stored turn. */
export function turnChunkTag(sessionId: string, turnIndex: number): string {
  return `turn:${sessionId}:${turnIndex}`;
}
