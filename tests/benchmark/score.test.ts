import { describe, expect, it } from 'vitest';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  distinctNoteIdsFromRankedChunks,
  evaluateHit5,
} from '../../scripts/benchmark/vault/score.mjs';
import { searchForHit5 } from '../../scripts/benchmark/vault/retrieve.mjs';
import { loadMiniCorpus } from '../../scripts/benchmark/vault/corpus.mjs';
import { readEmbedCache, writeEmbedCache, mergeEmbedCache } from '../../scripts/benchmark/vault/embed-cache.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

describe('searchForHit5 (P0.6)', () => {
  it('requests a higher limit when the first page has fewer than five distinct notes', async () => {
    const calls: number[] = [];
    const searchFn = async (_query: string, opts: { limit: number }) => {
      calls.push(opts.limit);
      if (opts.limit < 40) {
        return {
          rankedChunks: Array.from({ length: opts.limit }, () => ({ noteId: 'dup', score: 1 })),
          mode: 'fixture-lexical',
          latencyMs: 1,
        };
      }
      return {
        rankedChunks: [
          ...Array.from({ length: 30 }, () => ({ noteId: 'dup', score: 1 })),
          { noteId: 'target-note', score: 0.5 },
          { noteId: 'n2', score: 0.4 },
          { noteId: 'n3', score: 0.3 },
          { noteId: 'n4', score: 0.2 },
          { noteId: 'n5', score: 0.1 },
        ],
        mode: 'fixture-lexical',
        latencyMs: 2,
      };
    };
    const result = await searchForHit5(searchFn, 'q', { namespace: 'ns' });
    expect(calls.length).toBeGreaterThan(1);
    expect(result.rankedChunks.some((r) => r.noteId === 'target-note')).toBe(true);
    const hit = evaluateHit5(result.rankedChunks, ['target-note']);
    expect(hit.hit5).toBe(true);
  });
});

const MINI_CORPUS = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/mini/corpus.json');

describe('embed-cache merge (P0.6 R2)', () => {
  it('preserves a stored vector when merging a ready marker', () => {
    const dir = mkdtempSync(join(tmpdir(), 'embed-cache-'));
    const key = 'abc';
    writeEmbedCache(dir, key, { vector: [0.1, 0.2, 0.3], ready: false });
    mergeEmbedCache(dir, key, { ready: true, ingestionMode: 'substrate' });
    const entry = readEmbedCache(dir, key);
    expect(entry?.ready).toBe(true);
    expect(entry?.vector).toEqual([0.1, 0.2, 0.3]);
  });
});

describe('corpus enriched flag (P0.6)', () => {
  it('changes chunk text when enriched is enabled', () => {
    const vault = MINI_CORPUS;
    const substrate = loadMiniCorpus({ vault, enriched: false });
    const enriched = loadMiniCorpus({ vault, enriched: true });
    expect(enriched.ingestionMode).toBe('enriched');
    expect(substrate.chunkList[0].text).not.toEqual(enriched.chunkList[0].text);
  });
});