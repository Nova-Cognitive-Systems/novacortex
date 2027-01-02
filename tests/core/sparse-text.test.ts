/**
 * Sparse text vectors (BM25-style TF, IDF applied server-side by Qdrant) and
 * the deterministic temporal query parser.
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, it, expect } from 'vitest';
import { buildSparseVector, tokenizeForSparse, parseTemporalQuery, chunkText } from '@novacortex/core';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

describe('tokenizeForSparse', () => {
  it('lowercases, strips punctuation, drops stopwords and 1-char tokens', () => {
    expect(tokenizeForSparse('The USER prefers Dark-Mode, obviously!')).toEqual([
      'user',
      'prefers',
      'dark-mode',
      'obviously',
    ]);
  });

  it('keeps identifier-ish tokens (versions, paths, error codes)', () => {
    const tokens = tokenizeForSparse('error ECONNREFUSED in v1.2.1 at /api/memories');
    expect(tokens).toContain('econnrefused');
    expect(tokens).toContain('v1.2.1');
    expect(tokens).toContain('api/memories');
  });

  it('returns [] for stopword-only or empty text', () => {
    expect(tokenizeForSparse('the of and')).toEqual([]);
    expect(tokenizeForSparse('')).toEqual([]);
  });
});

describe('buildSparseVector', () => {
  it('is deterministic and aligns indices/values', () => {
    const a = buildSparseVector('qdrant hybrid search with qdrant');
    const b = buildSparseVector('qdrant hybrid search with qdrant');
    expect(a).toEqual(b);
    expect(a!.indices.length).toBe(a!.values.length);
    expect(a!.indices.length).toBe(3); // qdrant, hybrid, search (with = stopword)
    expect(a!.indices.every((i) => Number.isInteger(i) && i >= 0)).toBe(true);
  });

  it('weights repeated terms higher (TF saturation)', () => {
    const single = buildSparseVector('qdrant filler alpha beta gamma')!;
    const repeated = buildSparseVector('qdrant qdrant qdrant filler alpha beta gamma')!;
    const tokenIdx = buildSparseVector('qdrant')!.indices[0]!;
    const w1 = single.values[single.indices.indexOf(tokenIdx)]!;
    const w3 = repeated.values[repeated.indices.indexOf(tokenIdx)]!;
    expect(w3).toBeGreaterThan(w1);
  });

  it('returns null when nothing is indexable', () => {
    expect(buildSparseVector('a of the')).toBeNull();
  });
});

describe('parseTemporalQuery', () => {
  const now = new Date('2026-07-03T12:00:00Z');

  it('maps "yesterday" to the start of the previous day and cleans the query', () => {
    const parsed = parseTemporalQuery('what did I decide yesterday about the deploy', now);
    expect(parsed.createdAfter?.toISOString()).toBe('2026-07-02T00:00:00.000Z');
    expect(parsed.createdBefore?.toISOString()).toBe('2026-07-03T00:00:00.000Z');
    expect(parsed.dateTokens).toEqual(['2026/07/02']);
    expect(parsed.cleaned).toBe('what did I decide about the deploy');
  });

  it('maps "last N days" and "N days ago"', () => {
    const a = parseTemporalQuery('changes in the last 3 days', now);
    expect(now.getTime() - a.createdAfter!.getTime()).toBe(3 * 24 * 3_600_000);
    const b = parseTemporalQuery('the decision 10 days ago', now);
    expect(now.getTime() - b.createdAfter!.getTime()).toBe(10 * 24 * 3_600_000);
  });

  it('leaves unrecognized queries untouched', () => {
    const parsed = parseTemporalQuery('favorite editor of the user', now);
    expect(parsed.createdAfter).toBeUndefined();
    expect(parsed.cleaned).toBe('favorite editor of the user');
  });

  it('never returns an empty cleaned query', () => {
    const parsed = parseTemporalQuery('yesterday', now);
    expect(parsed.cleaned).toBe('yesterday');
    expect(parsed.createdAfter).toBeDefined();
  });

  it('resolves "last Saturday" to the previous Saturday, not today', () => {
    // 2023/04/22 is a Saturday.
    const saturday = new Date('2023-04-22T08:01:00Z');
    const parsed = parseTemporalQuery('Who did I go with to the music event last Saturday?', saturday);
    expect(parsed.dateTokens).toEqual(['2023/04/15']);
    expect(parsed.createdAfter?.toISOString()).toBe('2023-04-15T00:00:00.000Z');
    expect(parsed.createdBefore?.toISOString()).toBe('2023-04-16T00:00:00.000Z');
  });

  it('resolves today, yesterday, this week and this month on the UTC day', () => {
    const script = `
      import { parseTemporalQuery } from ${JSON.stringify(pathToFileURL(join(repoRoot, 'packages/core/dist/index.js')).href)};
      const late = new Date('2026-07-03T23:30:00Z');
      if (late.getDate() !== 4) throw new Error('TZ did not move the local day');
      const today = parseTemporalQuery('what did I decide today', late);
      const yesterday = parseTemporalQuery('what did I decide yesterday', late);
      const sunday = new Date('2026-07-05T23:30:00Z');
      if (sunday.getDay() !== 1) throw new Error('TZ did not move the local weekday');
      const week = parseTemporalQuery('what did I decide this week', sunday);
      const monthEnd = new Date('2026-07-31T23:30:00Z');
      if (monthEnd.getMonth() !== 7) throw new Error('TZ did not move the local month');
      const month = parseTemporalQuery('what did I decide this month', monthEnd);
      process.stdout.write(JSON.stringify({
        today: today.createdAfter?.toISOString(),
        todayBefore: today.createdBefore?.toISOString(),
        todayToken: today.dateTokens,
        yesterday: yesterday.createdAfter?.toISOString(),
        yesterdayToken: yesterday.dateTokens,
        week: week.createdAfter?.toISOString(),
        month: month.createdAfter?.toISOString(),
      }));
    `;
    const ran = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      env: { ...process.env, TZ: 'Asia/Tokyo' },
    });
    expect(ran.status, ran.stderr).toBe(0);
    expect(JSON.parse(ran.stdout)).toEqual({
      today: '2026-07-03T00:00:00.000Z',
      todayBefore: '2026-07-04T00:00:00.000Z',
      todayToken: ['2026/07/03'],
      yesterday: '2026-07-02T00:00:00.000Z',
      yesterdayToken: ['2026/07/02'],
      week: '2026-06-29T00:00:00.000Z',
      month: '2026-07-01T00:00:00.000Z',
    });
  });

  it('resolves a UTC Monday across the year boundary in America/Los_Angeles', () => {
    const script = `
      import { parseTemporalQuery } from ${JSON.stringify(pathToFileURL(join(repoRoot, 'packages/core/dist/index.js')).href)};
      // 2024-01-01 was a Monday. In America/Los_Angeles this instant is still Sunday 2023-12-31.
      const monday = new Date('2024-01-01T07:30:00Z');
      if (monday.getDay() !== 0) throw new Error('TZ did not move the local weekday');
      if (monday.getFullYear() !== 2023) throw new Error('TZ did not keep the local year');
      const today = parseTemporalQuery('what did I decide today', monday);
      const yesterday = parseTemporalQuery('what did I decide yesterday', monday);
      const week = parseTemporalQuery('what did I decide this week', monday);
      const month = parseTemporalQuery('what did I decide this month', monday);
      process.stdout.write(JSON.stringify({
        today: today.createdAfter?.toISOString(),
        todayBefore: today.createdBefore?.toISOString(),
        todayToken: today.dateTokens,
        yesterday: yesterday.createdAfter?.toISOString(),
        yesterdayToken: yesterday.dateTokens,
        week: week.createdAfter?.toISOString(),
        month: month.createdAfter?.toISOString(),
      }));
    `;
    const ran = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      env: { ...process.env, TZ: 'America/Los_Angeles' },
    });
    expect(ran.status, ran.stderr).toBe(0);
    expect(JSON.parse(ran.stdout)).toEqual({
      today: '2024-01-01T00:00:00.000Z',
      todayBefore: '2024-01-02T00:00:00.000Z',
      todayToken: ['2024/01/01'],
      yesterday: '2023-12-31T00:00:00.000Z',
      yesterdayToken: ['2023/12/31'],
      week: '2024-01-01T00:00:00.000Z',
      month: '2024-01-01T00:00:00.000Z',
    });
  });

  it('resolves "two months ago" against the reference day', () => {
    const ref = new Date('2023-03-11T05:28:00Z');
    const parsed = parseTemporalQuery('I mentioned visiting a museum two months ago.', ref);
    expect(parsed.dateTokens).toContain('2023/01/11');
    expect(parsed.createdAfter).toBeDefined();
    expect(parsed.createdBefore).toBeDefined();
  });
});

describe('chunkText', () => {
  it('leaves a short turn unchanged', () => {
    expect(chunkText('short turn')).toEqual(['short turn']);
  });

  it('keeps a fact that sits past the first 2,000 characters', () => {
    const text = `${'a'.repeat(8200)} Budget: $2,000 ${'b'.repeat(100)}`;
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toContain('$2,000');
    expect(chunks.some((chunk) => chunk.includes('$2,000'))).toBe(true);
  });
});
