/**
 * A dimension change at start enqueues a reindex job. The sink is in memory
 * and idempotent by key. The schema file keeps the probed dimension.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  InMemoryJobSink,
  openDimensionSchema,
  reconcileEmbeddingDimension,
} from '../../packages/shell/src/embeddings/probe.js';

const MODEL_ID = 'Xenova/multilingual-e5-small';

describe('embedding dimension probe', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('enqueues a reindex job when the model dimension changes', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-dim-'));
    dirs.push(dir);
    const schema = openDimensionSchema(dir);
    schema.write({ modelId: 'previous-model', dimension: 8, reindexKey: null });
    const jobs = new InMemoryJobSink();
    const lines: string[] = [];
    const input = {
      modelId: MODEL_ID,
      probe: async () => ({ status: 'ok' as const, dimension: 32 }),
      schema,
      jobs,
      log: (line: string) => lines.push(line),
    };

    const first = await reconcileEmbeddingDimension(input);
    expect(first.status).toBe('ok');
    if (first.status !== 'ok') return;
    expect(first.dimension).toBe(32);
    expect(first.reindex).toEqual({ created: true });

    const stored = openDimensionSchema(dir).read();
    expect(stored).toEqual({
      modelId: MODEL_ID,
      dimension: 32,
      reindexKey: `${MODEL_ID}:32`,
    });
    expect(jobs.list()).toEqual([
      {
        kind: 'reindex',
        key: `${MODEL_ID}:32`,
        payload: {
          modelId: MODEL_ID,
          dimension: 32,
          previousModelId: 'previous-model',
          previousDimension: 8,
        },
      },
    ]);
    expect(lines.join('\n')).toContain('8');
    expect(lines.join('\n')).toContain('32');

    const second = await reconcileEmbeddingDimension(input);
    expect(second.status).toBe('ok');
    if (second.status !== 'ok') return;
    expect(second.reindex).toEqual({ created: false });
    expect(jobs.list()).toHaveLength(1);
  });
});
