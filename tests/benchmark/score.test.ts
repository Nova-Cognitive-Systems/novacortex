import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { latencyPercentiles, scoreHits, summarize } from '../../scripts/benchmark/vault/score.mjs';

interface ScoreCase {
  expected: string[];
  hits: { noteId: string; score: number; chunkId?: string }[];
  hit5: boolean;
  rank: number | null;
}

const cases = JSON.parse(
  readFileSync(new URL('./fixtures/score-cases.json', import.meta.url), 'utf8'),
) as Record<string, ScoreCase>;

describe('hit rule', () => {
  for (const [name, fixture] of Object.entries(cases)) {
    it(name, () => {
      const scored = scoreHits(fixture.hits, fixture.expected);
      expect(scored.hit5).toBe(fixture.hit5);
      expect(scored.rank).toBe(fixture.rank);
    });
  }

  it('summarizes hits by question type', () => {
    expect(
      summarize([
        { type: 'F', hit5: true },
        { type: 'F', hit5: false },
        { type: 'P', hit5: true },
        { type: 'T', hit5: true },
        { type: 'Z', hit5: false },
      ]),
    ).toEqual({ F: 1, P: 1, T: 1, Z: 0, total: 3 });
  });

  it('reports p50 and p95 latency', () => {
    expect(latencyPercentiles([10, 20, 30, 40, 100])).toEqual({ p50: 30, p95: 100 });
  });
});
