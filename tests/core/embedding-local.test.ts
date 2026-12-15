/**
 * Local in-process embeddings. The unit model lives at
 * tests/fixtures/tiny-local-model (no network). A missing model fails the run.
 * The ten German pairs are synthetic.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EmbeddingService } from '../../packages/core/src/services/embedding-service.js';
import { embedLocal, probeLocal } from '../../packages/core/src/services/embedding-local.js';

const MODEL_DIR = fileURLToPath(new URL('../fixtures/tiny-local-model', import.meta.url));

interface PairFixture {
  pairs: { id: string; sentence: string; paraphrase: string; unrelated: string }[];
}

const FIXTURE = JSON.parse(
  readFileSync(new URL('../fixtures/embedding-de-pairs.json', import.meta.url), 'utf8'),
) as PairFixture;

function cosine(left: number[], right: number[]): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  const width = Math.min(left.length, right.length);
  for (let index = 0; index < width; index += 1) {
    const x = left[index] ?? 0;
    const y = right[index] ?? 0;
    dot += x * y;
    leftNorm += x * x;
    rightNorm += y * y;
  }
  return dot / Math.sqrt(leftNorm * rightNorm);
}

function maxAbsDiff(left: number[], right: number[]): number {
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff = Math.max(diff, Math.abs((left[index] ?? 0) - (right[index] ?? 0)));
  }
  return diff;
}

describe('local onnx embeddings', () => {
  it('returns the same vector for the same text', async () => {
    const text = FIXTURE.pairs[0]?.sentence ?? '';
    const [first] = await embedLocal([text], 'passage', { modelDir: MODEL_DIR });
    const [second] = await embedLocal([text], 'passage', { modelDir: MODEL_DIR });
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).toHaveLength(second?.length ?? 0);
    expect(maxAbsDiff(first ?? [], second ?? [])).toBeLessThanOrEqual(1e-5);
  });

  it('embeds a batch of 8 texts', async () => {
    const texts = Array.from({ length: 8 }, (_, index) => `Satz Nummer ${index} steht allein im Stapel.`);
    const vectors = await embedLocal(texts, 'query', { modelDir: MODEL_DIR });
    expect(vectors).toHaveLength(8);
    const dimension = vectors[0]?.length ?? 0;
    expect(dimension).toBeGreaterThan(0);
    for (const vector of vectors) expect(vector).toHaveLength(dimension);
  });

  it('matches the probe dimension', async () => {
    const probed = await probeLocal({ modelDir: MODEL_DIR });
    expect(probed.status).toBe('ok');
    if (probed.status !== 'ok') return;
    const [vector] = await embedLocal(['dimension probe'], 'query', { modelDir: MODEL_DIR });
    expect(vector).toHaveLength(probed.dimension);
  });

  it('places a German paraphrase closer than an unrelated sentence', async () => {
    expect(FIXTURE.pairs).toHaveLength(10);
    for (const pair of FIXTURE.pairs) {
      const [sentence, paraphrase, unrelated] = await embedLocal(
        [pair.sentence, pair.paraphrase, pair.unrelated],
        'passage',
        { modelDir: MODEL_DIR },
      );
      expect(sentence, pair.id).toBeTruthy();
      expect(paraphrase, pair.id).toBeTruthy();
      expect(unrelated, pair.id).toBeTruthy();
      const near = cosine(sentence ?? [], paraphrase ?? []);
      const far = cosine(sentence ?? [], unrelated ?? []);
      expect(near, pair.id).toBeGreaterThan(far);
    }
  });

  it('serves local-onnx through EmbeddingService', async () => {
    const service = new EmbeddingService({ provider: 'local-onnx', modelDir: MODEL_DIR });
    expect(service.isEnabled()).toBe(true);
    const probed = await service.probe();
    expect(probed.status).toBe('ok');
    if (probed.status !== 'ok') return;
    const vectors = await service.embed(['hallo welt'], 'passage');
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toHaveLength(probed.dimension);
  });
});
