/**
 * Hit rule for vault benchmark: expected note must appear among the first five
 * distinct notes in ranked results. Tie-break: score desc, note id asc (caller).
 */

/**
 * @param {{ noteId: string, score?: number }[]} rankedChunks
 * @returns {string[]}
 */
export function distinctNoteIdsFromRankedChunks(rankedChunks) {
  const seen = new Set();
  const out = [];
  for (const row of rankedChunks) {
    const id = row.noteId;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * @param {string[] | { noteId: string }[]} rankedNoteIds note ids in rank order (chunks deduped when objects)
 * @param {string[]} expectedNoteIds
 */
export function evaluateHit5(rankedNoteIds, expectedNoteIds) {
  const distinct =
    rankedNoteIds.length > 0 && typeof rankedNoteIds[0] === 'object'
      ? distinctNoteIdsFromRankedChunks(rankedNoteIds)
      : distinctFromStringList(/** @type {string[]} */ (rankedNoteIds));

  const rank = expandRankedToDistinctPositions(rankedNoteIds, expectedNoteIds);

  return {
    hit5: rank !== null && rank <= 5,
    rank: rank ?? 0,
  };
}

/** @param {string[]} ids */
function distinctFromStringList(ids) {
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * @param {string[] | { noteId: string }[]} ranked
 * @param {string[]} expected
 * @returns {number | null}
 */
function expandRankedToDistinctPositions(ranked, expected) {
  const seen = new Set();
  let distinctPos = 0;
  for (const row of ranked) {
    const id = typeof row === 'string' ? row : row.noteId;
    if (seen.has(id)) continue;
    seen.add(id);
    distinctPos += 1;
    if (expected.includes(id)) return distinctPos;
  }
  return null;
}

/**
 * @param {{ id: string, type: string, hit5: boolean }[]} questions
 */
export function summarizeByType(questions) {
  const counts = { F: 0, P: 0, T: 0, Z: 0 };
  for (const q of questions) {
    const t = q.type;
    if (t in counts && q.hit5) counts[t] += 1;
  }
  const total = questions.filter((q) => q.hit5).length;
  return { ...counts, total };
}

/**
 * @param {number[]} values
 */
export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const arr = [...sorted].sort((a, b) => a - b);
  return arr[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))];
}