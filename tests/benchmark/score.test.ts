import { describe, expect, it } from 'vitest';
import {
  distinctNoteIdsFromRankedChunks,
  evaluateHit5,
} from '../../scripts/benchmark/vault/score.mjs';

describe('benchmark hit rule (P0.6)', () => {
  it('hits when the expected note is at rank 5 among distinct notes', () => {
    const ranked = ['a', 'b', 'c', 'd', 'syn-n01', 'syn-n99'];
    const r = evaluateHit5(ranked, ['syn-n01']);
    expect(r.hit5).toBe(true);
    expect(r.rank).toBe(5);
  });

  it('misses when the expected note is only at rank 6', () => {
    const ranked = ['a', 'b', 'c', 'd', 'e', 'syn-n01'];
    const r = evaluateHit5(ranked, ['syn-n01']);
    expect(r.hit5).toBe(false);
    expect(r.rank).toBe(6);
  });

  it('hits if any of several expected notes appears in the top 5 distinct', () => {
    const ranked = ['x', 'syn-n02', 'syn-n01', 'y', 'z'];
    const r = evaluateHit5(ranked, ['syn-n01', 'syn-n03']);
    expect(r.hit5).toBe(true);
    expect(r.rank).toBe(3);
  });

  it('counts duplicate chunks of the same note only once when ranking', () => {
    const chunks = [
      { noteId: 'syn-n01', score: 0.9 },
      { noteId: 'syn-n01', score: 0.85 },
      { noteId: 'syn-n02', score: 0.8 },
      { noteId: 'syn-n03', score: 0.7 },
      { noteId: 'syn-n04', score: 0.6 },
      { noteId: 'syn-n05', score: 0.5 },
      { noteId: 'syn-n01', score: 0.4 },
    ];
    const distinct = distinctNoteIdsFromRankedChunks(chunks);
    expect(distinct).toEqual(['syn-n01', 'syn-n02', 'syn-n03', 'syn-n04', 'syn-n05']);
    const r = evaluateHit5(distinct, ['syn-n01']);
    expect(r.hit5).toBe(true);
    expect(r.rank).toBe(1);
  });
});