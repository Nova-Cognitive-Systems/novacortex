const TYPES = ['F', 'P', 'T', 'Z'];

/**
 * Distinct notes, best score kept. Order: score descending, note id ascending.
 * Rank is 1-based.
 */
export function rankNotes(hits) {
  const best = new Map();
  for (const hit of hits ?? []) {
    if (!hit || typeof hit.noteId !== 'string' || hit.noteId.length === 0) continue;
    const score = typeof hit.score === 'number' && Number.isFinite(hit.score) ? hit.score : 0;
    const prev = best.get(hit.noteId);
    if (!prev || score > prev.score) best.set(hit.noteId, { noteId: hit.noteId, score });
  }
  const ranked = [...best.values()].sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.noteId < b.noteId) return -1;
    if (a.noteId > b.noteId) return 1;
    return 0;
  });
  return ranked.map((row, index) => ({ noteId: row.noteId, score: row.score, rank: index + 1 }));
}

/**
 * Hit when any expected note is among the first 5 distinct notes.
 * `rank` is the best (lowest) 1-based rank of an expected note, or null.
 */
export function scoreHits(hits, expectedNoteIds) {
  const expected = new Set(expectedNoteIds ?? []);
  let best = null;
  for (const row of rankNotes(hits)) {
    if (!expected.has(row.noteId)) continue;
    if (best === null || row.rank < best) best = row.rank;
  }
  return { hit5: best !== null && best <= 5, rank: best };
}

export function summarize(questions) {
  const summary = { F: 0, P: 0, T: 0, Z: 0, total: 0 };
  for (const question of questions ?? []) {
    if (!question?.hit5) continue;
    summary.total += 1;
    if (TYPES.includes(question.type)) summary[question.type] += 1;
  }
  return summary;
}

export function latencyPercentiles(valuesMs) {
  const sorted = (valuesMs ?? [])
    .filter((value) => typeof value === 'number' && Number.isFinite(value))
    .sort((a, b) => a - b);
  const pick = (percentile) => {
    if (sorted.length === 0) return 0;
    const rank = Math.ceil((percentile / 100) * sorted.length);
    const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
    return sorted[index];
  };
  return { p50: pick(50), p95: pick(95) };
}
