/**
 * Local in-process embeddings. The unit model lives at
 * tests/fixtures/tiny-local-model (no network). A missing model fails the run.
 * The ten German pairs are synthetic.
 *
 * The pinned model tests use the checksum-verified cache. They fail when the
 * cache cannot be filled. They do not skip.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EmbeddingService } from '../../packages/core/src/services/embedding-service.js';
import {
  LOCAL_MODEL_ID,
  downloadPinnedModel,
  embedLocal,
  probeLocal,
} from '../../packages/core/src/services/embedding-local.js';

const MODEL_DIR = fileURLToPath(new URL('../fixtures/tiny-local-model', import.meta.url));
const FIXTURE_OPTIONS = { modelDir: MODEL_DIR, allowFixture: true };
const PINNED_ROOT = path.join(tmpdir(), 'novacortex-pinned-e5');

interface PairFixture {
  pairs: { id: string; sentence: string; paraphrase: string; unrelated: string }[];
}

const PAIRS = JSON.parse(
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
    const text = PAIRS.pairs[0]?.sentence ?? '';
    const [first] = await embedLocal([text], 'passage', FIXTURE_OPTIONS);
    const [second] = await embedLocal([text], 'passage', FIXTURE_OPTIONS);
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).toHaveLength(second?.length ?? 0);
    expect(maxAbsDiff(first ?? [], second ?? [])).toBeLessThanOrEqual(1e-5);
  });

  it('embeds a batch of 8 texts', async () => {
    const texts = Array.from({ length: 8 }, (_, index) => `Satz Nummer ${index} steht allein im Stapel.`);
    const vectors = await embedLocal(texts, 'query', FIXTURE_OPTIONS);
    expect(vectors).toHaveLength(8);
    const dimension = vectors[0]?.length ?? 0;
    expect(dimension).toBeGreaterThan(0);
    for (const vector of vectors) expect(vector).toHaveLength(dimension);
  });

  it('matches the probe dimension', async () => {
    const probed = await probeLocal(FIXTURE_OPTIONS);
    expect(probed.status).toBe('ok');
    if (probed.status !== 'ok') return;
    const [vector] = await embedLocal(['dimension probe'], 'query', FIXTURE_OPTIONS);
    expect(vector).toHaveLength(probed.dimension);
  });

  it('places a German paraphrase closer than an unrelated sentence', async () => {
    expect(PAIRS.pairs).toHaveLength(10);
    for (const pair of PAIRS.pairs) {
      const [sentence, paraphrase, unrelated] = await embedLocal(
        [pair.sentence, pair.paraphrase, pair.unrelated],
        'passage',
        FIXTURE_OPTIONS,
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
    const service = new EmbeddingService({ provider: 'local-onnx', modelDir: MODEL_DIR, allowFixture: true });
    expect(service.isEnabled()).toBe(true);
    const probed = await service.probe();
    expect(probed.status).toBe('ok');
    if (probed.status !== 'ok') return;
    const vectors = await service.embed(['hallo welt'], 'passage');
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toHaveLength(probed.dimension);
  });
});

const GOLDEN_TOKEN_IDS: { text: string; ids: number[] }[] = [
  { text: 'query: hallo welt', ids: [0, 41, 1294, 12, 23664, 31, 2950, 18, 2] },
  { text: 'passage: Der Hund läuft über die Straße.', ids: [0, 46692, 12, 1310, 49083, 93974, 1659, 68, 90515, 5, 2] },
  { text: 'query: 😀', ids: [0, 41, 1294, 12, 21119, 2] },
  { text: 'passage: Hallo 👋 Welt', ids: [0, 46692, 12, 54029, 6, 246511, 12389, 2] },
  { text: 'query: a\u200db', ids: [0, 41, 1294, 12, 10, 876, 2] },
  {
    text: 'passage: family \u{1F468}\u200d\u{1F469}\u200d\u{1F467}',
    ids: [0, 46692, 12, 14449, 6, 244314, 6, 244785, 6, 245719, 2],
  },
  { text: 'query: café', ids: [0, 41, 1294, 12, 26216, 2] },
  { text: 'passage: ß', ids: [0, 46692, 12, 6, 20036, 2] },
];

function l2(vector: number[]): number {
  let sum = 0;
  for (const value of vector) sum += value * value;
  return Math.sqrt(sum);
}

describe('local embedding bounds and the production model', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-emb-'));
    dirs.push(dir);
    return dir;
  }

  it('rejects a fixture model unless the test switch is set', async () => {
    await expect(embedLocal(['hallo'], 'passage', { modelDir: MODEL_DIR })).rejects.toThrow(
      /fixture embedding model is not accepted/,
    );
  });

  it('rejects meta.json plus an arbitrary model.onnx in production mode', async () => {
    const dataDir = tempDir();
    const modelDir = path.join(dataDir, 'models', LOCAL_MODEL_ID);
    mkdirSync(modelDir, { recursive: true });
    writeFileSync(path.join(modelDir, 'meta.json'), `${JSON.stringify({ format: 'tiny-trigram', dimension: 32 })}\n`);
    writeFileSync(path.join(modelDir, 'model.onnx'), readFileSync(path.join(MODEL_DIR, 'model.onnx')));
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (input) => {
      calls.push(String(input));
      throw new Error('unexpected download');
    };
    const previous = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    try {
      const probed = await probeLocal({
        dataDir,
        modelId: LOCAL_MODEL_ID,
        downloadIfMissing: true,
      });
      expect(probed.status).toBe('unreachable');
      if (probed.status === 'unreachable') {
        expect(probed.error).toMatch(/fixture embedding model is not accepted/);
      }
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = original;
      if (previous === undefined) delete process.env['NODE_ENV'];
      else process.env['NODE_ENV'] = previous;
    }
  });

  it('rejects a model id that leaves the model root', async () => {
    await expect(embedLocal(['hallo'], 'passage', {
      modelId: '../secret',
      dataDir: tempDir(),
    })).rejects.toThrow(/not allowed/);
  });

  it('does not download because NODE_ENV is production', async () => {
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (input) => {
      calls.push(String(input));
      throw new Error('download attempted');
    };
    const previous = process.env['NODE_ENV'];
    const previousData = process.env['NOVACORTEX_DATA_DIR'];
    process.env['NODE_ENV'] = 'production';
    delete process.env['NOVACORTEX_DATA_DIR'];
    try {
      const probed = await probeLocal({ dataDir: tempDir(), modelId: LOCAL_MODEL_ID });
      expect(probed.status).toBe('unreachable');
      if (probed.status === 'unreachable') expect(probed.error).toMatch(/missing/);
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = original;
      if (previous === undefined) delete process.env['NODE_ENV'];
      else process.env['NODE_ENV'] = previous;
      if (previousData === undefined) delete process.env['NOVACORTEX_DATA_DIR'];
      else process.env['NOVACORTEX_DATA_DIR'] = previousData;
    }
  });

  it('rejects a pinned file whose checksum does not match', async () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, 'onnx'), { recursive: true });
    for (const relative of ['config.json', 'tokenizer_config.json', 'special_tokens_map.json', 'tokenizer.json']) {
      writeFileSync(path.join(dir, relative), 'not the pinned file');
    }
    writeFileSync(path.join(dir, 'onnx', 'model_quantized.onnx'), 'not the pinned model');
    await expect(embedLocal(['hallo'], 'passage', { modelDir: dir })).rejects.toThrow(/checksum mismatch/);
  });

  it('rejects a download whose bytes do not match the pinned checksum', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(tempDir(), { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('aborts a stalled download', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = () => new Promise(() => {});
    try {
      const stalled = downloadPinnedModel(tempDir(), { timeoutMs: 40 });
      const timed = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('still waiting')), 200);
      });
      await expect(Promise.race([stalled, timed])).rejects.toThrow(/timeout|aborted/i);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not collide when two downloads share a directory', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    const root = tempDir();
    try {
      const results = await Promise.allSettled([
        downloadPinnedModel(root, { timeoutMs: 2000 }),
        downloadPinnedModel(root, { timeoutMs: 2000 }),
      ]);
      expect(results).toHaveLength(2);
      for (const result of results) {
        expect(result.status).toBe('rejected');
        if (result.status === 'rejected') {
          expect(String(result.reason)).toMatch(/checksum mismatch/);
          expect(String(result.reason)).not.toMatch(/ENOENT/);
        }
      }
    } finally {
      globalThis.fetch = original;
    }
  });

  it('caps each text at maxInputChars', async () => {
    const head = 'a'.repeat(8);
    const [shortRow, longRow] = await embedLocal([head, `${head}ZZZ`], 'passage', {
      ...FIXTURE_OPTIONS,
      maxInputChars: 8,
    });
    expect(maxAbsDiff(shortRow ?? [], longRow ?? [])).toBeLessThanOrEqual(1e-5);
    const service = new EmbeddingService({
      provider: 'local-onnx',
      modelDir: MODEL_DIR,
      allowFixture: true,
      maxInputChars: 8,
    });
    const rows = await service.embed([head, `${head}ZZZ`], 'passage');
    expect(maxAbsDiff(rows[0] ?? [], rows[1] ?? [])).toBeLessThanOrEqual(1e-5);
  });

  it('rejects a batch larger than the local limit', async () => {
    const texts = Array.from({ length: 33 }, (_, index) => `Satz ${index}`);
    await expect(embedLocal(texts, 'passage', FIXTURE_OPTIONS)).rejects.toThrow(/batch exceeds/);
  });

  it('leaves the event loop free while a warmed batch runs', async () => {
    await embedLocal(['warm'], 'passage', FIXTURE_OPTIONS);
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 1);
    await embedLocal(
      Array.from({ length: 8 }, (_, index) => `Satz ${index} mit genug Text fuer die Schleife.`),
      'passage',
      FIXTURE_OPTIONS,
    );
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });

  it('returns null from the single-text path when the local model is missing', async () => {
    const service = new EmbeddingService({ provider: 'local-onnx', modelDir: tempDir() });
    await expect(service.embed('hallo')).resolves.toBeNull();
  });

  it('returns null rows for a disabled remote batch', async () => {
    const previous = process.env['OPENAI_API_KEY'];
    delete process.env['OPENAI_API_KEY'];
    try {
      const service = new EmbeddingService({ apiKey: '' });
      await expect(service.embed(['a', 'b'], 'passage')).resolves.toEqual([null, null]);
    } finally {
      if (previous === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = previous;
    }
  });

  it('embeds a single query with the query prefix', async () => {
    const service = new EmbeddingService({ provider: 'local-onnx', modelDir: MODEL_DIR, allowFixture: true });
    const query = await service.embed('hund', 'query');
    const passage = await service.embed('hund', 'passage');
    expect(query).toBeTruthy();
    expect(passage).toBeTruthy();
    expect(maxAbsDiff(query ?? [], passage ?? [])).toBeGreaterThan(1e-5);
  });
});

describe('pinned multilingual-e5-small', () => {
  let modelDir = '';

  beforeAll(async () => {
    await downloadPinnedModel(PINNED_ROOT);
    modelDir = path.join(PINNED_ROOT, LOCAL_MODEL_ID);
  }, 180_000);

  it('matches reference token ids, including emoji and U+200D', async () => {
    const local = await import('../../packages/core/src/services/embedding-local.js') as {
      encodeE5Text?: (tokenizerPath: string, text: string) => Promise<number[]>;
    };
    expect(typeof local.encodeE5Text).toBe('function');
    const encode = local.encodeE5Text;
    if (!encode) return;
    for (const row of GOLDEN_TOKEN_IDS) {
      const ids = await encode(path.join(modelDir, 'tokenizer.json'), row.text);
      expect(ids, row.text).toEqual(row.ids);
    }
  }, 180_000);

  it('rejects the fixture files when they sit beside the pinned model', async () => {
    const meta = path.join(modelDir, 'meta.json');
    const extra = path.join(modelDir, 'model.onnx');
    writeFileSync(meta, `${JSON.stringify({ format: 'tiny-trigram', dimension: 32 })}\n`);
    writeFileSync(extra, readFileSync(path.join(MODEL_DIR, 'model.onnx')));
    try {
      const probed = await probeLocal({ modelDir });
      expect(probed).toEqual({ status: 'ok', dimension: 384 });
    } finally {
      rmSync(meta, { force: true });
      rmSync(extra, { force: true });
    }
  }, 180_000);

  it('keeps one text independent of the other texts in the batch', async () => {
    const sentence = PAIRS.pairs[0]?.sentence ?? '';
    const mates = Array.from({ length: 7 }, (_, index) => `Nebenbei ${index} steht ein anderer Satz.`);
    const [alone] = await embedLocal([sentence], 'passage', { modelDir });
    const mixed = await embedLocal([sentence, ...mates], 'passage', { modelDir });
    expect(alone).toBeTruthy();
    expect(mixed[0]).toBeTruthy();
    expect(maxAbsDiff(alone ?? [], mixed[0] ?? [])).toBeLessThanOrEqual(1e-5);
  }, 180_000);

  it('returns a unit vector', async () => {
    const [vector] = await embedLocal(['Der Hund läuft.'], 'passage', { modelDir });
    expect(vector).toBeTruthy();
    expect(vector).toHaveLength(384);
    expect(Math.abs(l2(vector ?? []) - 1)).toBeLessThanOrEqual(1e-5);
  }, 180_000);

  it('places each German paraphrase closer than the unrelated sentence', async () => {
    for (const pair of PAIRS.pairs) {
      const [sentence, paraphrase, unrelated] = await embedLocal(
        [pair.sentence, pair.paraphrase, pair.unrelated],
        'passage',
        { modelDir },
      );
      const near = cosine(sentence ?? [], paraphrase ?? []);
      const far = cosine(sentence ?? [], unrelated ?? []);
      expect(near, pair.id).toBeGreaterThan(far);
    }
  }, 180_000);
});
