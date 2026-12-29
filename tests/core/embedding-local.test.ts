/**
 * Local in-process embeddings. The unit model lives at
 * tests/fixtures/tiny-local-model (no network). A missing model fails the run.
 * The ten German pairs are synthetic.
 *
 * The pinned model tests use the checksum-verified cache. They fail when the
 * cache cannot be filled. They do not skip.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EmbeddingService } from '../../packages/core/src/services/embedding-service.js';
import {
  LOCAL_MODEL_FILES,
  LOCAL_MODEL_ID,
  downloadPinnedModel,
  embedLocal,
  probeLocal,
  redactSecrets,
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
  // One unk id for a run of characters that are not in the vocab (CJK Ext-B).
  { text: 'query: \u{20000}\u{20001}\u{20002}', ids: [0, 41, 1294, 12, 6, 3, 2] },
  // A known Tibetan piece stays, and the following unknown run is one unk id.
  { text: 'passage: ཀཁག', ids: [0, 46692, 12, 6, 248773, 3, 2] },
  // Conjoining Hangul jamo stay apart. NFKC would compose them.
  { text: 'query: \u1100\u1161', ids: [0, 41, 1294, 12, 6, 244134, 246073, 2] },
  // Fullwidth A plus a combining mark maps to A, not to a composed letter.
  { text: 'passage: \uFF21\u0301', ids: [0, 46692, 12, 62, 2] },
  // Halfwidth katakana maps to the fullwidth pieces.
  { text: 'passage: ｶﾀｶﾅ', ids: [0, 46692, 12, 6, 10045, 10793, 10045, 17456, 2] },
  // The fi ligature maps to the two-letter piece.
  { text: 'query: \uFB01', ids: [0, 41, 1294, 12, 809, 2] },
];

function l2(vector: number[]): number {
  let sum = 0;
  for (const value of vector) sum += value * value;
  return Math.sqrt(sum);
}

describe('local embedding bounds and the production model', () => {
  const dirs: string[] = [];
  let knownBootId = '';

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-emb-'));
    dirs.push(dir);
    return dir;
  }

  function hostKey(host: string): string {
    return createHash('sha256').update(host).digest('hex').slice(0, 16);
  }

  function otherBoot(bootId: string): string {
    return `${bootId.startsWith('0') ? '1' : '0'}${bootId.slice(1)}`;
  }

  async function thisBootId(): Promise<string> {
    if (knownBootId) return knownBootId;
    const root = tempDir();
    const ownerPath = path.join(root, LOCAL_MODEL_ID, '.download.lock', 'owner.json');
    let bootId = '';
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      bootId = (JSON.parse(readFileSync(ownerPath, 'utf8')) as { bootId?: string }).bootId ?? '';
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    try {
      await downloadPinnedModel(root, { timeoutMs: 1000 });
    } catch (error) {
      if (!(error instanceof Error) || !/checksum mismatch/.test(error.message)) throw error;
    } finally {
      globalThis.fetch = original;
    }
    if (!/^[0-9a-f]{16}$/.test(bootId)) throw new Error('download lock did not record a boot id');
    knownBootId = bootId;
    return bootId;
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

  it('embeds a batch larger than 32 by splitting it', async () => {
    const texts = Array.from({ length: 33 }, (_, index) => `Satz ${index}`);
    const vectors = await embedLocal(texts, 'passage', FIXTURE_OPTIONS);
    expect(vectors).toHaveLength(33);
    const [alone] = await embedLocal([texts[0] ?? ''], 'passage', FIXTURE_OPTIONS);
    expect(maxAbsDiff(vectors[0] ?? [], alone ?? [])).toBeLessThanOrEqual(1e-5);
    const service = new EmbeddingService({
      provider: 'local-onnx',
      modelDir: MODEL_DIR,
      allowFixture: true,
    });
    const rows = await service.embed(texts, 'passage');
    expect(rows).toHaveLength(33);
    expect(rows.every((row) => Array.isArray(row) && row.length > 0)).toBe(true);
  });

  it('embeds when the working directory is / or a data directory', () => {
    const entry = fileURLToPath(new URL('../../packages/core/dist/services/embedding-local.js', import.meta.url));
    const script = `
      import { embedLocal } from ${JSON.stringify(entry)};
      const vectors = await embedLocal(['hallo'], 'passage', {
        modelDir: ${JSON.stringify(MODEL_DIR)},
        allowFixture: true,
      });
      if (!vectors[0] || vectors[0].length === 0) process.exit(2);
    `;
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-data-'));
    dirs.push(dataDir);
    for (const cwd of ['/', dataDir]) {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd,
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(result.status, `${cwd}\n${result.stderr}`).toBe(0);
    }
  }, 90_000);

  it('recovers a download lock left by a dead process', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      const raced = Promise.race([
        downloadPinnedModel(root, { timeoutMs: 1000 }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('still waiting')), 2000)),
      ]);
      await expect(raced).rejects.toThrow(/checksum mismatch/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('stops waiting for a live download lock at the caller timeout', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    let now = Date.now();
    const lines: string[] = [];
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      throw new Error('network must not be reached');
    };
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      startedAt: now - 1000,
      heartbeatAt: now,
      expiresAt: now + 60_000,
    }));
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
        log: (line) => lines.push(line),
      })).rejects.toThrow(/lock timed out/);
      expect(calls).toBe(0);
      expect(lines.filter((line) => line.includes('waiting'))).toHaveLength(1);
      expect(lines.some((line) => line.includes('recovering'))).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('recovers a live pid whose heartbeat has stopped', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    let now = Date.now();
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      startedAt: now,
      heartbeatAt: now - 10_000,
      expiresAt: now + 60_000,
    }));
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
      })).rejects.toThrow(/checksum mismatch/);
      expect(calls).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('recovers a lock left by a previous boot of the same pid', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    let now = Date.now();
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      bootId: 'previous-boot',
      startedAt: now,
      heartbeatAt: now,
      expiresAt: now + 60_000,
    }));
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
      })).rejects.toThrow(/checksum mismatch/);
      expect(calls).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('leaves a taken-over lock in place when the previous owner finishes', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      const ownerPath = path.join(lock, 'owner.json');
      const owner = JSON.parse(readFileSync(ownerPath, 'utf8')) as { token?: string };
      writeFileSync(ownerPath, JSON.stringify({ ...owner, token: 'taken-over-token' }));
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(lock)).toBe(true);
      const owner = JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')) as { token?: string };
      expect(owner.token).toBe('taken-over-token');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('removes a partial file left by a terminated download', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const partial = path.join(modelDir, 'config.json.1.abcd.partial');
    mkdirSync(lock, { recursive: true });
    writeFileSync(partial, 'leftover');
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(partial)).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not take a fresh lock owned by another host with the same pid', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    let now = Date.now();
    const lines: string[] = [];
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      bootId: 'other-boot',
      hostId: `other-host-${hostname()}`,
      startedAt: now,
      heartbeatAt: now,
      expiresAt: now + 60_000,
    }));
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
        log: (line) => lines.push(line),
      })).rejects.toThrow(/lock timed out/);
      expect(calls).toBe(0);
      expect(lines.some((line) => line.includes('recovering'))).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not take a fresh lock from another host when that pid is not alive here', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    let now = Date.now();
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      bootId: 'other-boot',
      hostId: `other-host-${hostname()}`,
      startedAt: now,
      heartbeatAt: now,
      expiresAt: now + 60_000,
    }));
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
      })).rejects.toThrow(/lock timed out/);
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('recovers a fresh lock from a previous boot on the same host', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    let now = Date.now();
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      bootId: 'previous-boot',
      hostId: hostname(),
      startedAt: now,
      heartbeatAt: now,
      expiresAt: now + 60_000,
    }));
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
      })).rejects.toThrow(/checksum mismatch/);
      expect(calls).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not treat an empty owner file as stale while its mtime is inside the heartbeat limit', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const ownerPath = path.join(lock, 'owner.json');
    mkdirSync(lock, { recursive: true });
    writeFileSync(ownerPath, '');
    const wall = Date.now();
    utimesSync(ownerPath, wall / 1000, wall / 1000);
    utimesSync(lock, (wall - 10_000) / 1000, (wall - 10_000) / 1000);
    let now = statSync(ownerPath).mtimeMs;
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
      })).rejects.toThrow(/lock timed out/);
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('treats an empty owner file as stale when its mtime is past the heartbeat limit', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const ownerPath = path.join(lock, 'owner.json');
    mkdirSync(lock, { recursive: true });
    writeFileSync(ownerPath, '');
    const wall = Date.now();
    utimesSync(ownerPath, (wall - 10_000) / 1000, (wall - 10_000) / 1000);
    utimesSync(lock, wall / 1000, wall / 1000);
    let now = statSync(lock).mtimeMs;
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
      })).rejects.toThrow(/checksum mismatch/);
      expect(calls).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('stops heartbeating after another owner takes the lock token', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const ownerPath = path.join(lock, 'owner.json');
    let replaced = false;
    let restored = false;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      if (!replaced) {
        const owner = JSON.parse(readFileSync(ownerPath, 'utf8')) as { token?: string };
        writeFileSync(ownerPath, JSON.stringify({ ...owner, token: 'taken-over-token' }));
        replaced = true;
      }
      const started = Date.now();
      while (Date.now() - started < 2200) {
        try {
          const raw = readFileSync(ownerPath, 'utf8');
          if (raw.trim()) {
            const current = JSON.parse(raw) as { token?: string };
            if (current.token !== 'taken-over-token') restored = true;
          }
        } catch {
          // The owner file can be absent for an instant while it is replaced.
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 10_000 })).rejects.toThrow(/checksum mismatch/);
      expect(replaced).toBe(true);
      expect(restored).toBe(false);
      expect(existsSync(lock)).toBe(true);
      const owner = JSON.parse(readFileSync(ownerPath, 'utf8')) as { token?: string };
      expect(owner.token).toBe('taken-over-token');
    } finally {
      globalThis.fetch = original;
    }
  }, 15_000);

  it('keeps a fresh partial whose pid is still alive', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const bootId = await thisBootId();
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    const livePartial = path.join(modelDir, `config.json.b${bootId}.${process.pid}.abcd1234.partial`);
    const deadPartial = path.join(modelDir, `config.json.${dead.pid}.deadbeef.partial`);
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    writeFileSync(livePartial, 'live');
    writeFileSync(deadPartial, 'dead');
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(livePartial)).toBe(true);
      expect(existsSync(deadPartial)).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('removes a partial older than the heartbeat limit even when its pid is alive', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const bootId = await thisBootId();
    const partial = path.join(modelDir, `config.json.b${bootId}.${process.pid}.abcd1234.partial`);
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    writeFileSync(partial, 'old');
    const aged = Date.now() - 10_000;
    utimesSync(partial, aged / 1000, aged / 1000);
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(partial)).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('removes a fresh partial left by another boot of the same pid', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const bootId = otherBoot(await thisBootId());
    const partial = path.join(modelDir, `config.json.b${bootId}.${process.pid}.abcd1234.partial`);
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    writeFileSync(partial, 'restart');
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(partial)).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('keeps a fresh partial owned by another host', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const bootId = otherBoot(await thisBootId());
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    const partial = path.join(
      modelDir,
      `config.json.h${hostKey('other-host-partial')}.b${bootId}.${dead.pid}.abcd1234.partial`,
    );
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    writeFileSync(partial, 'foreign');
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(partial)).toBe(true);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('removes an old partial owned by another host', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const bootId = otherBoot(await thisBootId());
    const partial = path.join(
      modelDir,
      `config.json.h${hostKey('other-host-partial')}.b${bootId}.${process.pid}.abcd1234.partial`,
    );
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    writeFileSync(partial, 'foreign-old');
    const aged = Date.now() - 10_000;
    utimesSync(partial, aged / 1000, aged / 1000);
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(partial)).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('keeps a fresh partial from the same boot in another pid namespace', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const bootId = await thisBootId();
    const partial = path.join(modelDir, `config.json.b${bootId}.n999999.${process.pid}.abcd1234.partial`);
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    writeFileSync(partial, 'other-namespace');
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(partial)).toBe(true);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not take a fresh lock from another pid namespace that reused this pid', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    let now = Date.now();
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      bootId: 'previous-boot',
      hostId: hostname(),
      pidNs: 'pid:[1]',
      startedAt: now,
      heartbeatAt: now,
      expiresAt: now + 60_000,
    }));
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
      })).rejects.toThrow(/lock timed out/);
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not take a fresh lock from another pid namespace when its pid is dead here', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    let now = Date.now();
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      bootId: 'other-boot',
      hostId: hostname(),
      pidNs: 'pid:[1]',
      startedAt: now,
      heartbeatAt: now,
      expiresAt: now + 60_000,
    }));
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
      })).rejects.toThrow(/lock timed out/);
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('recovers a fresh lock from a previous boot in the same pid namespace', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    mkdirSync(lock, { recursive: true });
    let now = Date.now();
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      bootId: 'previous-boot',
      hostId: hostname(),
      pidNs: readlinkSync('/proc/self/ns/pid'),
      startedAt: now,
      heartbeatAt: now,
      expiresAt: now + 60_000,
    }));
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
      })).rejects.toThrow(/checksum mismatch/);
      expect(calls).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('records the host id on the lock it writes', async () => {
    const root = tempDir();
    const ownerPath = path.join(root, LOCAL_MODEL_ID, '.download.lock', 'owner.json');
    let hostId = '';
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      hostId = (JSON.parse(readFileSync(ownerPath, 'utf8')) as { hostId?: string }).hostId ?? '';
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(hostId).toBe(hostname());
    } finally {
      globalThis.fetch = original;
    }
  });

  it('records the pid namespace on the lock it writes', async () => {
    const root = tempDir();
    const ownerPath = path.join(root, LOCAL_MODEL_ID, '.download.lock', 'owner.json');
    let pidNs = '';
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      pidNs = (JSON.parse(readFileSync(ownerPath, 'utf8')) as { pidNs?: string }).pidNs ?? '';
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(pidNs).toBe(readlinkSync('/proc/self/ns/pid'));
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not treat an empty owner file aged by three seconds as stale', async () => {
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const ownerPath = path.join(lock, 'owner.json');
    mkdirSync(lock, { recursive: true });
    writeFileSync(ownerPath, '');
    const wall = Date.now();
    utimesSync(ownerPath, (wall - 3_000) / 1000, (wall - 3_000) / 1000);
    utimesSync(lock, (wall - 30_000) / 1000, (wall - 30_000) / 1000);
    let now = statSync(ownerPath).mtimeMs + 3_000;
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    try {
      await expect(downloadPinnedModel(root, {
        timeoutMs: 80,
        now: () => now,
        sleep: async () => {
          now += 50;
        },
      })).rejects.toThrow(/lock timed out/);
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not publish an empty owner file while the lock heartbeat runs', async () => {
    const root = tempDir();
    const ownerPath = path.join(root, LOCAL_MODEL_ID, '.download.lock', 'owner.json');
    const reader = path.join(root, 'reader.cjs');
    writeFileSync(reader, `
      const { readFileSync } = require('fs');
      const { parentPort, workerData } = require('worker_threads');
      const started = Date.now();
      let reads = 0;
      let empty = 0;
      let torn = 0;
      while (Date.now() - started < workerData.ms) {
        let raw = '';
        try {
          raw = readFileSync(workerData.file, 'utf8');
        } catch {
          continue;
        }
        reads += 1;
        if (!raw.trim()) empty += 1;
        else {
          try {
            JSON.parse(raw);
          } catch {
            torn += 1;
          }
        }
      }
      parentPort.postMessage({ reads, empty, torn });
    `);
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      const workers = [0, 1, 2, 3].map(() => new Worker(reader, {
        workerData: { file: ownerPath, ms: 2200 },
      }));
      const results = await Promise.all(workers.map((worker) => new Promise<{ reads: number; empty: number; torn: number }>((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
      })));
      const reads = results.reduce((sum, result) => sum + result.reads, 0);
      const empty = results.reduce((sum, result) => sum + result.empty, 0);
      const torn = results.reduce((sum, result) => sum + result.torn, 0);
      expect(reads).toBeGreaterThan(1000);
      expect(empty).toBe(0);
      expect(torn).toBe(0);
      return new Response(Buffer.from('not the pinned file'), { status: 200 });
    };
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 10_000 })).rejects.toThrow(/checksum mismatch/);
    } finally {
      globalThis.fetch = original;
    }
  }, 15_000);

  it('does not park both waiters when a rename captures an unpublished lock', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const script = `
      import { appendFileSync, existsSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const root = process.argv[1];
      const logDir = process.argv[2];
      const log = path.join(logDir, String(process.pid) + '.log');
      const waitFor = async (file) => {
        const started = Date.now();
        while (!existsSync(file)) {
          if (Date.now() - started > 8000) throw new Error('gate timeout');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      appendFileSync(log, 'ready\\n');
      await waitFor(path.join(root, 'start'));
      let claimPaused = false;
      let renamePaused = false;
      let publishPaused = false;
      globalThis.fetch = async () => {
        appendFileSync(log, 'enter ' + Date.now() + '\\n');
        await new Promise((resolve) => setTimeout(resolve, 40));
        appendFileSync(log, 'leave ' + Date.now() + '\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(root, {
          timeoutMs: 8000,
          beforeClaimRename: async () => {
            if (claimPaused) return;
            claimPaused = true;
            appendFileSync(log, 'claim-wait\\n');
            await waitFor(path.join(root, 'rename-' + process.pid));
          },
          afterClaimRename: async () => {
            if (!existsSync(path.join(root, 'pause-recheck'))) return;
            if (renamePaused) return;
            renamePaused = true;
            appendFileSync(log, 'renamed\\n');
            await waitFor(path.join(root, 'recheck'));
          },
          beforeLockPublish: async () => {
            if (publishPaused) return;
            publishPaused = true;
            appendFileSync(log, 'publish-wait\\n');
            await waitFor(path.join(root, 'publish'));
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const logDir = path.join(root, 'logs');
    mkdirSync(lock, { recursive: true });
    mkdirSync(logDir);
    const staleAt = Date.now() - 30_000;
    const ownerPath = path.join(lock, 'owner.json');
    writeFileSync(ownerPath, JSON.stringify({
      pid: 2_147_483_646,
      startedAt: staleAt,
      heartbeatAt: staleAt,
    }));
    utimesSync(ownerPath, staleAt / 1000, staleAt / 1000);
    const children = [0, 1].map(() => {
      const child = spawn(process.execPath, [
        '--import',
        'tsx/esm',
        '--input-type=module',
        '-e',
        script,
        root,
        logDir,
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '' } });
      const output: Buffer[] = [];
      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 12_000);
        const finish = () => {
          clearTimeout(timer);
          resolve();
        };
        if (child.exitCode !== null || child.signalCode !== null) finish();
        else child.once('exit', finish);
      });
      return { child, output, done };
    });
    const readLogs = () => readdirSync(logDir)
      .filter((name) => name.endsWith('.log'))
      .map((name) => ({ pid: name.replace(/\.log$/, ''), text: readFileSync(path.join(logDir, name), 'utf8') }));
    const waitUntil = async (label: string, ready: () => boolean) => {
      const started = Date.now();
      while (!ready()) {
        if (Date.now() - started > 8000) {
          const detail = readLogs().map((entry) => entry.text).join('\n');
          throw new Error(`${label} not reached\n${detail}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    await waitUntil('ready', () => readLogs().filter((entry) => entry.text.includes('ready')).length === 2);
    writeFileSync(path.join(root, 'start'), 'go');
    await waitUntil('claim-wait', () => readLogs().filter((entry) => entry.text.includes('claim-wait')).length === 2);
    for (const entry of readLogs()) writeFileSync(path.join(root, `rename-${entry.pid}`), 'go');
    await waitUntil('publish-wait', () => readLogs().some((entry) => entry.text.includes('publish-wait')));
    const releasedAt = Date.now();
    writeFileSync(path.join(root, 'publish'), 'go');
    writeFileSync(path.join(root, 'recheck'), 'go');
    for (const entry of readLogs()) writeFileSync(path.join(root, `rename-${entry.pid}`), 'go');
    await Promise.all(children.map((child) => child.done));
    const lines = readLogs().flatMap((entry) => entry.text.split('\n'));
    const stderr = children.map((child) => Buffer.concat(child.output).toString('utf8')).filter(Boolean).join('\n');
    const detail = [lines.join('\n'), stderr].filter(Boolean).join('\n');
    const errors = lines.filter((line) => line.startsWith('err ') && !/checksum mismatch/.test(line));
    const events = lines.flatMap((line) => {
      const [kind, at] = line.split(' ');
      if (kind !== 'enter' && kind !== 'leave') return [];
      return [{ kind, at: Number(at) }];
    });
    events.sort((left, right) => left.at - right.at || (left.kind === 'enter' ? -1 : 1));
    let holders = 0;
    let max = 0;
    for (const event of events) {
      holders += event.kind === 'enter' ? 1 : -1;
      max = Math.max(max, holders);
    }
    const enters = events.filter((event) => event.kind === 'enter').map((event) => event.at);
    expect(errors, detail).toEqual([]);
    expect(enters, detail).toHaveLength(2);
    expect(max, detail).toBe(1);
    expect(Math.max(...enters) - releasedAt, detail).toBeLessThan(2000);
  }, 20_000);

  it('lets only one waiter at a time recover one stale lock', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const script = `
      import { appendFileSync, existsSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const root = process.argv[1];
      const logDir = process.argv[2];
      const gate = process.argv[3];
      const log = path.join(logDir, String(process.pid) + '.log');
      appendFileSync(log, 'ready ' + Date.now() + '\\n');
      const started = Date.now();
      while (!existsSync(gate)) {
        if (Date.now() - started > 5000) {
          appendFileSync(log, 'gate-timeout\\n');
          process.exit(2);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      globalThis.fetch = async () => {
        appendFileSync(log, 'enter ' + Date.now() + '\\n');
        await new Promise((resolve) => setTimeout(resolve, 80));
        appendFileSync(log, 'leave ' + Date.now() + '\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(root, { timeoutMs: 8000 });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const trials = 12;
    for (let trial = 0; trial < trials; trial += 1) {
      const root = tempDir();
      const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
      const logDir = path.join(root, 'logs');
      const gate = path.join(root, 'gate');
      mkdirSync(lock, { recursive: true });
      mkdirSync(logDir);
      const staleAt = Date.now() - 30_000;
      const ownerPath = path.join(lock, 'owner.json');
      writeFileSync(ownerPath, JSON.stringify({
        pid: 2_147_483_646,
        startedAt: staleAt,
        heartbeatAt: staleAt,
      }));
      utimesSync(ownerPath, staleAt / 1000, staleAt / 1000);
      const children = [0, 1].map(() => {
        const child = spawn(process.execPath, [
          '--import',
          'tsx/esm',
          '--input-type=module',
          '-e',
          script,
          root,
          logDir,
          gate,
        ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '' } });
        const output: Buffer[] = [];
        child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
        child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
        const done = new Promise<void>((resolve) => {
          const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
          const finish = () => {
            clearTimeout(timer);
            resolve();
          };
          if (child.exitCode !== null || child.signalCode !== null) finish();
          else child.once('exit', finish);
        });
        return { output, done };
      });
      const readyAt = Date.now();
      while (Date.now() - readyAt < 5000) {
        const ready = readdirSync(logDir)
          .filter((name) => name.endsWith('.log'))
          .reduce((count, name) => count + (readFileSync(path.join(logDir, name), 'utf8').includes('ready ') ? 1 : 0), 0);
        if (ready >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const releasedAt = Date.now();
      writeFileSync(gate, 'go');
      await Promise.all(children.map((child) => child.done));
      const lines = readdirSync(logDir)
        .filter((name) => name.endsWith('.log'))
        .flatMap((name) => readFileSync(path.join(logDir, name), 'utf8').split('\n'));
      const stderr = children.map((child) => Buffer.concat(child.output).toString('utf8')).filter(Boolean).join('\n');
      const detail = [lines.join('\n'), stderr].filter(Boolean).join('\n');
      const errors = lines.filter((line) => line.startsWith('err ') && !/checksum mismatch/.test(line));
      const events = lines.flatMap((line) => {
        const [kind, at] = line.split(' ');
        if (kind !== 'enter' && kind !== 'leave') return [];
        return [{ kind, at: Number(at) }];
      });
      events.sort((left, right) => left.at - right.at || (left.kind === 'enter' ? -1 : 1));
      let holders = 0;
      let max = 0;
      for (const event of events) {
        holders += event.kind === 'enter' ? 1 : -1;
        max = Math.max(max, holders);
      }
      const enterTimes = events.filter((event) => event.kind === 'enter').map((event) => event.at);
      expect(errors, detail).toEqual([]);
      expect(enterTimes, detail).toHaveLength(2);
      expect(max, detail).toBe(1);
      expect(Math.max(...enterTimes) - releasedAt, detail).toBeLessThan(2000);
    }
  }, 60_000);

  it('does not let a stalled publisher overlap the process that replaced its lock', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const script = `
      import { appendFileSync, existsSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const root = process.argv[1];
      const logDir = process.argv[2];
      const role = process.argv[3];
      const log = path.join(logDir, String(process.pid) + '.log');
      const waitFor = async (file) => {
        const started = Date.now();
        while (!existsSync(file)) {
          if (Date.now() - started > 8000) throw new Error('gate timeout');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      appendFileSync(log, 'ready\\n');
      await waitFor(path.join(root, 'start'));
      let claimPaused = false;
      let publishPaused = false;
      globalThis.fetch = async () => {
        appendFileSync(log, 'enter ' + Date.now() + '\\n');
        await waitFor(path.join(root, 'release-body'));
        appendFileSync(log, 'leave ' + Date.now() + '\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(root, {
          timeoutMs: 8000,
          beforeClaimRename: async () => {
            if (role !== 'waiter' || claimPaused) return;
            claimPaused = true;
            appendFileSync(log, 'claim-wait\\n');
            await waitFor(path.join(root, 'rename'));
          },
          beforeLockPublish: async () => {
            if (role !== 'publisher' || publishPaused) return;
            publishPaused = true;
            appendFileSync(log, 'publish-wait\\n');
            await waitFor(path.join(root, 'publish'));
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const logDir = path.join(root, 'logs');
    mkdirSync(lock, { recursive: true });
    mkdirSync(logDir);
    const staleAt = Date.now() - 30_000;
    const ownerPath = path.join(lock, 'owner.json');
    writeFileSync(ownerPath, JSON.stringify({
      pid: 2_147_483_646,
      startedAt: staleAt,
      heartbeatAt: staleAt,
    }));
    utimesSync(ownerPath, staleAt / 1000, staleAt / 1000);
    const spawnRole = (role: string) => {
      const child = spawn(process.execPath, [
        '--import',
        'tsx/esm',
        '--input-type=module',
        '-e',
        script,
        root,
        logDir,
        role,
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '' } });
      const output: Buffer[] = [];
      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 12_000);
        const finish = () => {
          clearTimeout(timer);
          resolve();
        };
        if (child.exitCode !== null || child.signalCode !== null) finish();
        else child.once('exit', finish);
      });
      return { output, done };
    };
    const readLogs = () => readdirSync(logDir)
      .filter((name) => name.endsWith('.log'))
      .map((name) => readFileSync(path.join(logDir, name), 'utf8'));
    const waitUntil = async (label: string, ready: () => boolean) => {
      const started = Date.now();
      while (!ready()) {
        if (Date.now() - started > 8000) throw new Error(`${label} not reached\n${readLogs().join('\n')}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const waiter = spawnRole('waiter');
    await waitUntil('waiter ready', () => readLogs().some((text) => text.includes('ready')));
    writeFileSync(path.join(root, 'start'), 'go');
    await waitUntil('claim-wait', () => readLogs().some((text) => text.includes('claim-wait')));
    const publisher = spawnRole('publisher');
    await waitUntil('publish-wait', () => readLogs().some((text) => text.includes('publish-wait')));
    writeFileSync(path.join(root, 'rename'), 'go');
    await waitUntil('waiter enter', () => readLogs().some((text) => text.includes('enter ')));
    writeFileSync(path.join(root, 'publish'), 'go');
    await new Promise((resolve) => setTimeout(resolve, 200));
    writeFileSync(path.join(root, 'release-body'), 'go');
    await Promise.all([waiter.done, publisher.done]);
    const lines = readLogs().flatMap((text) => text.split('\n'));
    const stderr = [waiter, publisher].map((child) => Buffer.concat(child.output).toString('utf8')).filter(Boolean).join('\n');
    const detail = [lines.join('\n'), stderr].filter(Boolean).join('\n');
    const errors = lines.filter((line) => line.startsWith('err ') && !/checksum mismatch/.test(line));
    const enters = lines.filter((line) => line.startsWith('enter '));
    expect(errors, detail).toEqual([]);
    expect(enters, detail).toHaveLength(2);
    const events = lines.flatMap((line) => {
      const [kind, at] = line.split(' ');
      if (kind !== 'enter' && kind !== 'leave') return [];
      return [{ kind, at: Number(at) }];
    });
    events.sort((left, right) => left.at - right.at || (left.kind === 'enter' ? -1 : 1));
    let holders = 0;
    let max = 0;
    for (const event of events) {
      holders += event.kind === 'enter' ? 1 : -1;
      max = Math.max(max, holders);
    }
    expect(max, detail).toBe(1);
  }, 20_000);

  it('does not let a third process enter while a live lock is being restored', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const script = `
      import { appendFileSync, existsSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const root = process.argv[1];
      const logDir = process.argv[2];
      const role = process.argv[3];
      const log = path.join(logDir, String(process.pid) + '.log');
      const waitFor = async (file) => {
        const started = Date.now();
        while (!existsSync(file)) {
          if (Date.now() - started > 8000) throw new Error('gate timeout');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      appendFileSync(log, 'ready\\n');
      await waitFor(path.join(root, 'start-' + role));
      let claimPaused = false;
      let renamePaused = false;
      globalThis.fetch = async () => {
        appendFileSync(log, 'enter ' + Date.now() + '\\n');
        if (role === 'holder' || role === 'third') await waitFor(path.join(root, 'release-body'));
        else await new Promise((resolve) => setTimeout(resolve, 40));
        appendFileSync(log, 'leave ' + Date.now() + '\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(root, {
          timeoutMs: 8000,
          beforeClaimRename: async () => {
            if (role !== 'waiter' || claimPaused) return;
            claimPaused = true;
            appendFileSync(log, 'claim-wait\\n');
            await waitFor(path.join(root, 'rename'));
          },
          afterClaimRename: async () => {
            if (role !== 'waiter' || renamePaused) return;
            renamePaused = true;
            appendFileSync(log, 'renamed\\n');
            await waitFor(path.join(root, 'recheck'));
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const logDir = path.join(root, 'logs');
    mkdirSync(lock, { recursive: true });
    mkdirSync(logDir);
    const staleAt = Date.now() - 30_000;
    const ownerPath = path.join(lock, 'owner.json');
    writeFileSync(ownerPath, JSON.stringify({
      pid: 2_147_483_646,
      startedAt: staleAt,
      heartbeatAt: staleAt,
    }));
    utimesSync(ownerPath, staleAt / 1000, staleAt / 1000);
    const spawnRole = (role: string) => {
      const child = spawn(process.execPath, [
        '--import',
        'tsx/esm',
        '--input-type=module',
        '-e',
        script,
        root,
        logDir,
        role,
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '' } });
      const output: Buffer[] = [];
      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 12_000);
        const finish = () => {
          clearTimeout(timer);
          resolve();
        };
        if (child.exitCode !== null || child.signalCode !== null) finish();
        else child.once('exit', finish);
      });
      return { output, done };
    };
    const readLogs = () => readdirSync(logDir)
      .filter((name) => name.endsWith('.log'))
      .map((name) => readFileSync(path.join(logDir, name), 'utf8'));
    const waitUntil = async (label: string, ready: () => boolean) => {
      const started = Date.now();
      while (!ready()) {
        if (Date.now() - started > 8000) throw new Error(`${label} not reached\n${readLogs().join('\n')}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const waiter = spawnRole('waiter');
    await waitUntil('waiter ready', () => readLogs().some((text) => text.includes('ready')));
    writeFileSync(path.join(root, 'start-waiter'), 'go');
    await waitUntil('claim-wait', () => readLogs().some((text) => text.includes('claim-wait')));
    const holder = spawnRole('holder');
    writeFileSync(path.join(root, 'start-holder'), 'go');
    await waitUntil('holder enter', () => readLogs().some((text) => text.includes('enter ')));
    writeFileSync(path.join(root, 'rename'), 'go');
    const renamedAt = Date.now();
    while (existsSync(lock) && Date.now() - renamedAt < 2000) {
      if (readLogs().some((text) => text.includes('waiting for lock'))) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const third = spawnRole('third');
    writeFileSync(path.join(root, 'start-third'), 'go');
    const thirdAt = Date.now();
    while (Date.now() - thirdAt < 1500) {
      const enters = readLogs().reduce((count, text) => count + text.split('\n').filter((line) => line.startsWith('enter ')).length, 0);
      if (enters >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    writeFileSync(path.join(root, 'recheck'), 'go');
    writeFileSync(path.join(root, 'release-body'), 'go');
    await Promise.all([waiter.done, holder.done, third.done]);
    const lines = readLogs().flatMap((text) => text.split('\n'));
    const stderr = [waiter, holder, third].map((child) => Buffer.concat(child.output).toString('utf8')).filter(Boolean).join('\n');
    const detail = [lines.join('\n'), stderr].filter(Boolean).join('\n');
    const errors = lines.filter((line) => line.startsWith('err ') && !/checksum mismatch/.test(line));
    const events = lines.flatMap((line) => {
      const [kind, at] = line.split(' ');
      if (kind !== 'enter' && kind !== 'leave') return [];
      return [{ kind, at: Number(at) }];
    });
    events.sort((left, right) => left.at - right.at || (left.kind === 'enter' ? -1 : 1));
    let holders = 0;
    let max = 0;
    for (const event of events) {
      holders += event.kind === 'enter' ? 1 : -1;
      max = Math.max(max, holders);
    }
    expect(errors, detail).toEqual([]);
    expect(events.filter((event) => event.kind === 'enter'), detail).toHaveLength(3);
    expect(max, detail).toBe(1);
  }, 20_000);

  it('lets only one of four processes recover one stale lock', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const script = `
      import { appendFileSync, existsSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const root = process.argv[1];
      const logDir = process.argv[2];
      const gate = process.argv[3];
      const log = path.join(logDir, String(process.pid) + '.log');
      appendFileSync(log, 'ready\\n');
      const started = Date.now();
      while (!existsSync(gate)) {
        if (Date.now() - started > 5000) {
          appendFileSync(log, 'gate-timeout\\n');
          process.exit(2);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      globalThis.fetch = async () => {
        appendFileSync(log, 'enter ' + Date.now() + '\\n');
        await new Promise((resolve) => setTimeout(resolve, 30));
        appendFileSync(log, 'leave ' + Date.now() + '\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(root, { timeoutMs: 8000 });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const trials = 100;
    let overlaps = 0;
    for (let trial = 0; trial < trials; trial += 1) {
      const root = tempDir();
      const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
      const logDir = path.join(root, 'logs');
      const gate = path.join(root, 'gate');
      mkdirSync(lock, { recursive: true });
      mkdirSync(logDir);
      const staleAt = Date.now() - 30_000;
      const ownerPath = path.join(lock, 'owner.json');
      writeFileSync(ownerPath, JSON.stringify({
        pid: 2_147_483_646,
        startedAt: staleAt,
        heartbeatAt: staleAt,
      }));
      utimesSync(ownerPath, staleAt / 1000, staleAt / 1000);
      const children = [0, 1, 2, 3].map(() => {
        const child = spawn(process.execPath, [
          '--import',
          'tsx/esm',
          '--input-type=module',
          '-e',
          script,
          root,
          logDir,
          gate,
        ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '' } });
        const output: Buffer[] = [];
        child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
        child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
        const done = new Promise<void>((resolve) => {
          const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
          const finish = () => {
            clearTimeout(timer);
            resolve();
          };
          if (child.exitCode !== null || child.signalCode !== null) finish();
          else child.once('exit', finish);
        });
        return { output, done };
      });
      const readyAt = Date.now();
      while (Date.now() - readyAt < 5000) {
        const ready = readdirSync(logDir)
          .filter((name) => name.endsWith('.log'))
          .reduce((count, name) => count + (readFileSync(path.join(logDir, name), 'utf8').includes('ready') ? 1 : 0), 0);
        if (ready >= 4) break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      writeFileSync(gate, 'go');
      await Promise.all(children.map((child) => child.done));
      const lines = readdirSync(logDir)
        .filter((name) => name.endsWith('.log'))
        .flatMap((name) => readFileSync(path.join(logDir, name), 'utf8').split('\n'));
      const stderr = children.map((child) => Buffer.concat(child.output).toString('utf8')).filter(Boolean).join('\n');
      const detail = [lines.join('\n'), stderr].filter(Boolean).join('\n');
      const errors = lines.filter((line) => line.startsWith('err ') && !/checksum mismatch/.test(line));
      const events = lines.flatMap((line) => {
        const [kind, at] = line.split(' ');
        if (kind !== 'enter' && kind !== 'leave') return [];
        return [{ kind, at: Number(at) }];
      });
      events.sort((left, right) => left.at - right.at || (left.kind === 'enter' ? -1 : 1));
      let holders = 0;
      let max = 0;
      for (const event of events) {
        holders += event.kind === 'enter' ? 1 : -1;
        max = Math.max(max, holders);
      }
      const enters = events.filter((event) => event.kind === 'enter').length;
      expect(errors, detail).toEqual([]);
      expect(enters, detail).toBe(4);
      if (max > 1) overlaps += 1;
    }
    expect(overlaps).toBe(0);
  }, 180_000);

  it('times out when the model directory disappears during the lock wait', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      startedAt: Date.now(),
      heartbeatAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    }));
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error('network must not be reached');
    };
    try {
      const pending = downloadPinnedModel(root, { timeoutMs: 300 });
      await new Promise((resolve) => setTimeout(resolve, 40));
      rmSync(modelDir, { recursive: true, force: true });
      const raced = Promise.race([
        pending.then(() => 'finished', (error: unknown) => error),
        new Promise((resolve) => setTimeout(() => resolve('still waiting'), 1500)),
      ]);
      const result = await raced;
      expect(result).not.toBe('still waiting');
      expect(result).not.toBe('finished');
    } finally {
      globalThis.fetch = original;
    }
  }, 5_000);

  it('does not take a lock that another owner published after the stale judgement', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const script = `
      import { appendFileSync, existsSync, readFileSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const root = process.argv[1];
      const logDir = process.argv[2];
      const role = process.argv[3];
      const log = path.join(logDir, String(process.pid) + '.log');
      const ownerPath = path.join(root, ${JSON.stringify(LOCAL_MODEL_ID)}, '.download.lock', 'owner.json');
      const waitFor = async (file) => {
        const started = Date.now();
        while (!existsSync(file)) {
          if (Date.now() - started > 8000) throw new Error('gate timeout');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      appendFileSync(log, 'ready\\n');
      await waitFor(path.join(root, 'start-' + role));
      let claimPaused = false;
      globalThis.fetch = async () => {
        appendFileSync(log, 'enter ' + Date.now() + '\\n');
        if (role === 'holder') await waitFor(path.join(root, 'release-holder'));
        appendFileSync(log, 'leave ' + Date.now() + '\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(root, {
          timeoutMs: 4000,
          beforeClaimRename: async () => {
            if (role !== 'waiter' || claimPaused) return;
            claimPaused = true;
            appendFileSync(log, 'claim-wait\\n');
            await waitFor(path.join(root, 'rename'));
          },
        });
        if (role === 'holder') {
          const owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
          appendFileSync(log, 'token ' + owner.token + '\\n');
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const logDir = path.join(root, 'logs');
    mkdirSync(lock, { recursive: true });
    mkdirSync(logDir);
    const staleAt = Date.now() - 30_000;
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: 2_147_483_646,
      startedAt: staleAt,
      heartbeatAt: staleAt,
    }));
    utimesSync(path.join(lock, 'owner.json'), staleAt / 1000, staleAt / 1000);
    const spawnRole = (role: string) => {
      const child = spawn(process.execPath, [
        '--import',
        'tsx/esm',
        '--input-type=module',
        '-e',
        script,
        root,
        logDir,
        role,
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '' } });
      const output: Buffer[] = [];
      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
        const finish = () => {
          clearTimeout(timer);
          resolve();
        };
        if (child.exitCode !== null || child.signalCode !== null) finish();
        else child.once('exit', finish);
      });
      return { output, done };
    };
    const readLogs = () => readdirSync(logDir)
      .filter((name) => name.endsWith('.log'))
      .map((name) => readFileSync(path.join(logDir, name), 'utf8'));
    const waitUntil = async (label: string, ready: () => boolean) => {
      const started = Date.now();
      while (!ready()) {
        if (Date.now() - started > 8000) throw new Error(`${label} not reached\n${readLogs().join('\n')}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const waiter = spawnRole('waiter');
    writeFileSync(path.join(root, 'start-waiter'), 'go');
    await waitUntil('claim-wait', () => readLogs().some((text) => text.includes('claim-wait')));
    const holder = spawnRole('holder');
    writeFileSync(path.join(root, 'start-holder'), 'go');
    await waitUntil('holder enter', () => readLogs().some((text) => text.includes('enter ')));
    const held = JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')) as { token?: string };
    writeFileSync(path.join(root, 'rename'), 'go');
    await new Promise((resolve) => setTimeout(resolve, 150));
    const after = existsSync(path.join(lock, 'owner.json'))
      ? JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')) as { token?: string }
      : null;
    const heldLines = readLogs().flatMap((text) => text.split('\n'));
    const entersWhileHeld = heldLines.filter((line) => line.startsWith('enter ')).length;
    writeFileSync(path.join(root, 'release-holder'), 'go');
    await Promise.all([waiter.done, holder.done]);
    const lines = readLogs().flatMap((text) => text.split('\n'));
    const detail = lines.join('\n');
    const enters = lines.filter((line) => line.startsWith('enter ')).length;
    expect(after?.token, detail).toBe(held.token);
    expect(entersWhileHeld, detail).toBe(1);
    expect(enters, detail).toBe(2);
  }, 20_000);

  it('keeps a fresh partial whose pid is dead here when the pid namespace differs', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const bootId = await thisBootId();
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    const partial = path.join(modelDir, `config.json.b${bootId}.n999999.${dead.pid}.abcd1234.partial`);
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    writeFileSync(partial, 'other-namespace-dead-here');
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(partial)).toBe(true);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('keeps a fresh partial written by another live process on this boot', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').replace(/-/g, '').slice(0, 16);
    const live = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const partial = path.join(
      modelDir,
      `config.json.h${hostKey(hostname())}.b${bootId}.n${(readlinkSync('/proc/self/ns/pid').match(/(\d+)/) ?? ['', '0'])[1]}.${live.pid}.abcd1234.partial`,
    );
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    mkdirSync(modelDir, { recursive: true });
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      startedAt: Date.now(),
    }));
    writeFileSync(partial, 'other-process');
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(partial)).toBe(true);
    } finally {
      globalThis.fetch = original;
      live.kill('SIGKILL');
    }
  });

  it('does not rename a live lock after an outdated missing judgement', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const logDir = path.join(root, 'logs');
    mkdirSync(modelDir, { recursive: true });
    mkdirSync(logDir);
    const preload = path.join(root, 'preload.mjs');
    writeFileSync(preload, `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const root = process.env.LOCK_ROOT;
      const role = process.env.LOCK_ROLE;
      const log = process.env.LOCK_LOG;
      const orig = fs.promises.rename.bind(fs.promises);
      const waitFor = async (file) => {
        const started = Date.now();
        while (!fs.existsSync(file)) {
          if (Date.now() - started > 8000) throw new Error('gate timeout');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      const origRead = fs.promises.readFile.bind(fs.promises);
      let ownerPaused = false;
      fs.promises.readFile = async (file, options) => {
        if (role === 'waiter' && !ownerPaused && String(file).endsWith('/.download.lock/owner.json')) {
          ownerPaused = true;
          fs.appendFileSync(log, 'owner-read-wait\\n');
          await waitFor(root + '/released');
        }
        return origRead(file, options);
      };
      fs.promises.rename = async (from, to) => {
        const dest = String(to);
        const src = String(from);
        const movingLock = role === 'waiter' && src.endsWith('/.download.lock') && dest.includes('.download.lock.') && dest.endsWith('.tomb');
        let movedToken = '';
        if (movingLock) {
          try { movedToken = JSON.parse(fs.readFileSync(src + '/owner.json', 'utf8')).token || ''; } catch {}
          if (!fs.existsSync(root + '/waiter-entered')) {
            fs.appendFileSync(log, 'rename-armed ' + Date.now() + '\\n');
            await waitFor(root + '/rename-go');
          }
        }
        const result = await orig(from, to);
        if (movingLock) fs.appendFileSync(log, 'renamed ' + movedToken + ' ' + Date.now() + '\\n');
        return result;
      };
      syncBuiltinESMExports();
    `);
    const script = `
      import { appendFileSync, existsSync, readFileSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const root = process.argv[1];
      const logDir = process.argv[2];
      const role = process.argv[3];
      const log = path.join(logDir, String(process.pid) + '.log');
      const waitFor = async (file) => {
        const started = Date.now();
        while (!existsSync(file)) {
          if (Date.now() - started > 8000) throw new Error('gate timeout');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      appendFileSync(log, 'ready\\n');
      await waitFor(path.join(root, 'start-' + role));
      globalThis.fetch = async () => {
        let token = '';
        try { token = JSON.parse(readFileSync(path.join(root, ${JSON.stringify(LOCAL_MODEL_ID)}, '.download.lock', 'owner.json'), 'utf8')).token; } catch {}
        appendFileSync(log, 'enter ' + role + ' ' + Date.now() + ' ' + token + '\\n');
        if (role === 'waiter') appendFileSync(path.join(root, 'waiter-entered'), 'yes');
        if (role !== 'waiter') await waitFor(path.join(root, 'release-' + role));
        appendFileSync(log, 'leave ' + Date.now() + '\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(root, {
          timeoutMs: 8000,
          log: (line) => appendFileSync(log, 'log ' + line + '\\n'),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const spawnRole = (role: string) => {
      const child = spawn(process.execPath, [
        '--import',
        preload,
        '--import',
        'tsx/esm',
        '--input-type=module',
        '-e',
        script,
        root,
        logDir,
        role,
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          NODE_OPTIONS: '',
          LOCK_ROOT: root,
          LOCK_ROLE: role,
          LOCK_LOG: path.join(logDir, `${role}.trace`),
        },
      });
      const output: Buffer[] = [];
      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 12_000);
        const finish = () => {
          clearTimeout(timer);
          resolve();
        };
        if (child.exitCode !== null || child.signalCode !== null) finish();
        else child.once('exit', finish);
      });
      return { output, done };
    };
    const readLogs = () => readdirSync(logDir)
      .filter((name) => name.endsWith('.log') || name.endsWith('.trace'))
      .map((name) => readFileSync(path.join(logDir, name), 'utf8'));
    const waitUntil = async (label: string, ready: () => boolean, ms = 8000) => {
      const started = Date.now();
      while (!ready()) {
        if (Date.now() - started > ms) throw new Error(`${label} not reached\n${readLogs().join('\n')}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const holder = spawnRole('holder');
    writeFileSync(path.join(root, 'start-holder'), 'go');
    await waitUntil('holder enter', () => readLogs().some((text) => text.includes('enter holder ')));
    const waiter = spawnRole('waiter');
    writeFileSync(path.join(root, 'start-waiter'), 'go');
    await waitUntil('owner read wait', () => readLogs().some((text) => text.includes('owner-read-wait')));
    writeFileSync(path.join(root, 'release-holder'), 'go');
    await holder.done;
    writeFileSync(path.join(root, 'released'), 'go');
    const armedAt = Date.now();
    while (Date.now() - armedAt < 400) {
      if (readLogs().some((text) => text.includes('rename-armed'))) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const publisher = spawnRole('publisher');
    writeFileSync(path.join(root, 'start-publisher'), 'go');
    await waitUntil('publisher enter', () => readLogs().some((text) => text.includes('enter publisher ')));
    const held = existsSync(path.join(lock, 'owner.json'))
      ? JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')) as { token?: string }
      : null;
    let presentWhileLive = existsSync(lock);
    const sampleUntil = Date.now() + 150;
    while (Date.now() < sampleUntil) {
      if (!existsSync(lock)) presentWhileLive = false;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    writeFileSync(path.join(root, 'rename-go'), 'go');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const after = existsSync(path.join(lock, 'owner.json'))
      ? JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')) as { token?: string }
      : null;
    if (!existsSync(lock)) presentWhileLive = false;
    const releasedAt = Date.now();
    writeFileSync(path.join(root, 'release-publisher'), 'go');
    await publisher.done;
    await waiter.done;
    const lines = readLogs().flatMap((text) => text.split('\n'));
    const detail = lines.join('\n');
    const waiterEnter = lines.filter((line) => line.startsWith('enter waiter ')).map((line) => Number(line.split(' ')[2]));
    const waiterToken = lines.find((line) => line.startsWith('enter waiter '))?.split(' ')[3] ?? '';
    const renamedForeign = lines.some((line) => line.startsWith('renamed ') && line.split(' ')[1] !== waiterToken);
    expect(presentWhileLive, detail).toBe(true);
    expect(held?.token, detail).toBeTruthy();
    expect(after?.token, detail).toBe(held?.token);
    expect(renamedForeign, detail).toBe(false);
    expect(waiterEnter.length, detail).toBe(1);
    expect(waiterEnter[0]! - releasedAt, detail).toBeLessThan(2000);
  }, 20_000);

  it('removes a fresh partial that belongs to the recovered stale owner', async () => {
    const root = tempDir();
    const modelDir = path.join(root, LOCAL_MODEL_ID);
    const lock = path.join(modelDir, '.download.lock');
    const bootId = await thisBootId();
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    const partial = path.join(modelDir, `config.json.h${hostKey(hostname())}.b${bootId}.n999999.${dead.pid}.abcd1234.partial`);
    mkdirSync(lock, { recursive: true });
    const staleAt = Date.now() - 30_000;
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: dead.pid,
      bootId,
      hostId: hostname(),
      pidNs: 'pid:[999999]',
      startedAt: staleAt,
      heartbeatAt: staleAt,
    }));
    writeFileSync(partial, 'restart-partial');
    const original = globalThis.fetch;
    globalThis.fetch = async () => new Response(Buffer.from('not the pinned file'), { status: 200 });
    try {
      await expect(downloadPinnedModel(root, { timeoutMs: 1000 })).rejects.toThrow(/checksum mismatch/);
      expect(existsSync(partial)).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not let a second waiter retire a stale lock while the first still holds the takeover', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const logDir = path.join(root, 'logs');
    mkdirSync(lock, { recursive: true });
    mkdirSync(logDir);
    const staleAt = Date.now() - 30_000;
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: 2_147_483_646,
      startedAt: staleAt,
      heartbeatAt: staleAt,
    }));
    utimesSync(path.join(lock, 'owner.json'), staleAt / 1000, staleAt / 1000);
    const preload = path.join(root, 'preload.mjs');
    writeFileSync(preload, `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const role = process.env.LOCK_ROLE;
      const log = process.env.LOCK_LOG;
      const root = process.env.LOCK_ROOT;
      const orig = fs.promises.rename.bind(fs.promises);
      fs.promises.rename = async (from, to) => {
        const retiring = String(from).endsWith('/.download.lock') && String(to).endsWith('.tomb')
          && !fs.existsSync(root + '/entered-' + role);
        let hold = false;
        if (retiring) {
          try {
            fs.writeFileSync(root + '/retire-paused', role, { flag: 'wx' });
            hold = true;
          } catch {}
        }
        if (hold) {
          fs.appendFileSync(log, 'retire-wait\\n');
          const started = Date.now();
          while (!fs.existsSync(root + '/retire-go')) {
            if (Date.now() - started > 8000) throw new Error('gate timeout');
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
        }
        return orig(from, to);
      };
      syncBuiltinESMExports();
    `);
    const script = `
      import { appendFileSync, existsSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const root = process.argv[1];
      const logDir = process.argv[2];
      const role = process.argv[3];
      const log = path.join(logDir, String(process.pid) + '.log');
      const started = Date.now();
      while (!existsSync(path.join(root, 'start'))) {
        if (Date.now() - started > 8000) throw new Error('gate timeout');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      globalThis.fetch = async () => {
        appendFileSync(path.join(root, 'entered-' + role), 'yes');
        appendFileSync(log, 'enter ' + Date.now() + '\\n');
        await new Promise((resolve) => setTimeout(resolve, 40));
        appendFileSync(log, 'leave ' + Date.now() + '\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(root, { timeoutMs: 8000 });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const spawnRole = (role: string) => {
      const child = spawn(process.execPath, [
        '--import', preload, '--import', 'tsx/esm', '--input-type=module', '-e', script, root, logDir, role,
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NODE_OPTIONS: '', LOCK_ROOT: root, LOCK_ROLE: role, LOCK_LOG: path.join(logDir, `${role}.trace`) },
      });
      const output: Buffer[] = [];
      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 12_000);
        const finish = () => {
          clearTimeout(timer);
          resolve();
        };
        if (child.exitCode !== null || child.signalCode !== null) finish();
        else child.once('exit', finish);
      });
      return { output, done };
    };
    const readLogs = () => readdirSync(logDir).map((name) => readFileSync(path.join(logDir, name), 'utf8'));
    const first = spawnRole('first');
    const second = spawnRole('second');
    writeFileSync(path.join(root, 'start'), 'go');
    const waitAt = Date.now();
    while (!readLogs().some((text) => text.includes('retire-wait'))) {
      if (Date.now() - waitAt > 8000) throw new Error(`retire-wait not reached\n${readLogs().join('\n')}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    const enteredWhileHeld = readLogs().flatMap((text) => text.split('\n')).filter((line) => line.startsWith('enter ')).length;
    writeFileSync(path.join(root, 'retire-go'), 'go');
    await Promise.all([first.done, second.done]);
    const lines = readLogs().flatMap((text) => text.split('\n'));
    const detail = lines.join('\n');
    expect(enteredWhileHeld, detail).toBe(0);
    expect(lines.filter((line) => line.startsWith('enter ')), detail).toHaveLength(2);
  }, 20_000);

  it('restores a lock that changed after the stale judgement and before the rename', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const logDir = path.join(root, 'logs');
    mkdirSync(lock, { recursive: true });
    mkdirSync(logDir);
    const staleAt = Date.now() - 30_000;
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: 2_147_483_646,
      startedAt: staleAt,
      heartbeatAt: staleAt,
    }));
    utimesSync(path.join(lock, 'owner.json'), staleAt / 1000, staleAt / 1000);
    const preload = path.join(root, 'preload.mjs');
    writeFileSync(preload, `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const log = process.env.LOCK_LOG;
      const root = process.env.LOCK_ROOT;
      const orig = fs.promises.rename.bind(fs.promises);
      let paused = false;
      fs.promises.rename = async (from, to) => {
        if (!paused && String(from).endsWith('/.download.lock') && String(to).endsWith('.tomb')) {
          paused = true;
          fs.appendFileSync(log, 'rename-wait\\n');
          const started = Date.now();
          while (!fs.existsSync(root + '/rename-go')) {
            if (Date.now() - started > 8000) throw new Error('gate timeout');
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
        }
        return orig(from, to);
      };
      syncBuiltinESMExports();
    `);
    const script = `
      import { appendFileSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const log = path.join(process.argv[2], 'waiter.log');
      globalThis.fetch = async () => {
        appendFileSync(log, 'enter\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(process.argv[1], { timeoutMs: 1500 });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const child = spawn(process.execPath, [
      '--import', preload, '--import', 'tsx/esm', '--input-type=module', '-e', script, root, logDir,
    ], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_OPTIONS: '', LOCK_ROOT: root, LOCK_LOG: path.join(logDir, 'waiter.trace') },
    });
    const output: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
      const finish = () => {
        clearTimeout(timer);
        resolve();
      };
      if (child.exitCode !== null || child.signalCode !== null) finish();
      else child.once('exit', finish);
    });
    const started = Date.now();
    while (!existsSync(path.join(logDir, 'waiter.trace')) || !readFileSync(path.join(logDir, 'waiter.trace'), 'utf8').includes('rename-wait')) {
      if (Date.now() - started > 8000) throw new Error(`rename-wait not reached\n${Buffer.concat(output).toString('utf8')}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    rmSync(lock, { recursive: true, force: true });
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      token: 'live-replacement',
      startedAt: Date.now(),
      heartbeatAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    }));
    writeFileSync(path.join(root, 'rename-go'), 'go');
    await done;
    const detail = [readFileSync(path.join(logDir, 'waiter.log'), 'utf8'), Buffer.concat(output).toString('utf8')].join('\n');
    const owner = existsSync(path.join(lock, 'owner.json'))
      ? JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')) as { token?: string }
      : null;
    expect(owner?.token, detail).toBe('live-replacement');
    expect(readFileSync(path.join(logDir, 'waiter.log'), 'utf8'), detail).not.toContain('enter');
  }, 15_000);

  it('does not enter when the published lock no longer carries its token', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const logDir = path.join(root, 'logs');
    mkdirSync(path.join(root, LOCAL_MODEL_ID), { recursive: true });
    mkdirSync(logDir);
    const preload = path.join(root, 'preload.mjs');
    writeFileSync(preload, `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const log = process.env.LOCK_LOG;
      const root = process.env.LOCK_ROOT;
      const orig = fs.promises.rename.bind(fs.promises);
      let paused = false;
      fs.promises.rename = async (from, to) => {
        const result = await orig(from, to);
        if (!paused && String(to).endsWith('/.download.lock') && String(from).includes('.download.lock.stage.')) {
          paused = true;
          fs.appendFileSync(log, 'published\\n');
          const started = Date.now();
          while (!fs.existsSync(root + '/published-go')) {
            if (Date.now() - started > 8000) throw new Error('gate timeout');
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
        }
        return result;
      };
      syncBuiltinESMExports();
    `);
    const script = `
      import { appendFileSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const log = path.join(process.argv[2], 'owner.log');
      globalThis.fetch = async () => {
        appendFileSync(log, 'enter\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(process.argv[1], { timeoutMs: 800 });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const child = spawn(process.execPath, [
      '--import', preload, '--import', 'tsx/esm', '--input-type=module', '-e', script, root, logDir,
    ], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_OPTIONS: '', LOCK_ROOT: root, LOCK_LOG: path.join(logDir, 'owner.trace') },
    });
    const output: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
      const finish = () => {
        clearTimeout(timer);
        resolve();
      };
      if (child.exitCode !== null || child.signalCode !== null) finish();
      else child.once('exit', finish);
    });
    const started = Date.now();
    while (!existsSync(path.join(logDir, 'owner.trace')) || !readFileSync(path.join(logDir, 'owner.trace'), 'utf8').includes('published')) {
      if (Date.now() - started > 8000) throw new Error(`published not reached\n${Buffer.concat(output).toString('utf8')}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: process.pid,
      token: 'foreign-token',
      startedAt: Date.now(),
      heartbeatAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    }));
    writeFileSync(path.join(root, 'published-go'), 'go');
    await done;
    const log = existsSync(path.join(logDir, 'owner.log')) ? readFileSync(path.join(logDir, 'owner.log'), 'utf8') : '';
    const detail = [log, Buffer.concat(output).toString('utf8')].join('\n');
    expect(log, detail).not.toContain('enter');
    const owner = JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')) as { token?: string };
    expect(owner.token, detail).toBe('foreign-token');
  }, 15_000);

  it('does not rename a lock that was published while a waiter held the stale judgement', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const root = tempDir();
    const lock = path.join(root, LOCAL_MODEL_ID, '.download.lock');
    const logDir = path.join(root, 'logs');
    mkdirSync(lock, { recursive: true });
    mkdirSync(logDir);
    const staleAt = Date.now() - 30_000;
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({
      pid: 2_147_483_646,
      startedAt: staleAt,
      heartbeatAt: staleAt,
    }));
    utimesSync(path.join(lock, 'owner.json'), staleAt / 1000, staleAt / 1000);
    const preload = path.join(root, 'preload.mjs');
    writeFileSync(preload, `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const role = process.env.LOCK_ROLE;
      const log = process.env.LOCK_LOG;
      const orig = fs.promises.rename.bind(fs.promises);
      fs.promises.rename = async (from, to) => {
        const src = String(from);
        const dest = String(to);
        let token = '';
        if (role === 'waiter' && src.endsWith('/.download.lock') && dest.endsWith('.tomb')) {
          try { token = JSON.parse(fs.readFileSync(src + '/owner.json', 'utf8')).token || ''; } catch {}
        }
        const result = await orig(from, to);
        if (role === 'waiter' && src.endsWith('/.download.lock') && dest.endsWith('.tomb')) {
          fs.appendFileSync(log, 'renamed ' + token + '\\n');
        }
        return result;
      };
      syncBuiltinESMExports();
    `);
    const script = `
      import { appendFileSync, existsSync, readFileSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const root = process.argv[1];
      const logDir = process.argv[2];
      const role = process.argv[3];
      const log = path.join(logDir, String(process.pid) + '.log');
      const waitFor = async (file) => {
        const started = Date.now();
        while (!existsSync(file)) {
          if (Date.now() - started > 8000) throw new Error('gate timeout');
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      appendFileSync(log, 'ready\\n');
      await waitFor(path.join(root, 'start-' + role));
      let paused = false;
      globalThis.fetch = async () => {
        let token = '';
        try { token = JSON.parse(readFileSync(path.join(root, ${JSON.stringify(LOCAL_MODEL_ID)}, '.download.lock', 'owner.json'), 'utf8')).token; } catch {}
        appendFileSync(log, 'enter ' + role + ' ' + Date.now() + ' ' + token + '\\n');
        if (role === 'publisher') await waitFor(path.join(root, 'release-publisher'));
        appendFileSync(log, 'leave ' + Date.now() + '\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(root, {
          timeoutMs: 8000,
          beforeClaimRename: async () => {
            if (role !== 'waiter' || paused) return;
            paused = true;
            appendFileSync(log, 'claim-wait\\n');
            await waitFor(path.join(root, 'claim-go'));
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const spawnRole = (role: string) => {
      const child = spawn(process.execPath, [
        '--import', preload, '--import', 'tsx/esm', '--input-type=module', '-e', script, root, logDir, role,
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NODE_OPTIONS: '', LOCK_ROOT: root, LOCK_ROLE: role, LOCK_LOG: path.join(logDir, `${role}.trace`) },
      });
      const output: Buffer[] = [];
      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 12_000);
        const finish = () => {
          clearTimeout(timer);
          resolve();
        };
        if (child.exitCode !== null || child.signalCode !== null) finish();
        else child.once('exit', finish);
      });
      return { output, done };
    };
    const readLogs = () => readdirSync(logDir)
      .filter((name) => name.endsWith('.log') || name.endsWith('.trace'))
      .map((name) => readFileSync(path.join(logDir, name), 'utf8'));
    const waitUntil = async (label: string, ready: () => boolean) => {
      const started = Date.now();
      while (!ready()) {
        if (Date.now() - started > 8000) throw new Error(`${label} not reached\n${readLogs().join('\n')}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const waiter = spawnRole('waiter');
    writeFileSync(path.join(root, 'start-waiter'), 'go');
    await waitUntil('claim-wait', () => readLogs().some((text) => text.includes('claim-wait')));
    rmSync(lock, { recursive: true, force: true });
    const publisher = spawnRole('publisher');
    writeFileSync(path.join(root, 'start-publisher'), 'go');
    await waitUntil('publisher enter', () => readLogs().some((text) => text.includes('enter publisher ')));
    const held = JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')) as { token?: string };
    writeFileSync(path.join(root, 'claim-go'), 'go');
    let presentWhileLive = true;
    const sampleUntil = Date.now() + 200;
    while (Date.now() < sampleUntil) {
      const token = existsSync(path.join(lock, 'owner.json'))
        ? (JSON.parse(readFileSync(path.join(lock, 'owner.json'), 'utf8')) as { token?: string }).token
        : undefined;
      if (!existsSync(lock) || token !== held.token) presentWhileLive = false;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const linesBeforeRelease = readLogs().flatMap((text) => text.split('\n'));
    writeFileSync(path.join(root, 'release-publisher'), 'go');
    await publisher.done;
    await waiter.done;
    const lines = readLogs().flatMap((text) => text.split('\n'));
    const detail = lines.join('\n');
    expect(held.token, detail).toBeTruthy();
    expect(presentWhileLive, detail).toBe(true);
    expect(linesBeforeRelease.some((line) => line.startsWith('renamed ') && line.split(' ')[1] === held.token), detail).toBe(false);
    expect(lines.filter((line) => line.startsWith('enter waiter ')), detail).toHaveLength(1);
  }, 20_000);

  it('hands the lock to the next process without a stale-lock recovery', async () => {
    const source = fileURLToPath(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url));
    const script = `
      import { appendFileSync, existsSync } from 'node:fs';
      import path from 'node:path';
      import { downloadPinnedModel } from ${JSON.stringify(source)};
      const root = process.argv[1];
      const logDir = process.argv[2];
      const log = path.join(logDir, String(process.pid) + '.log');
      appendFileSync(log, 'ready\\n');
      const started = Date.now();
      while (!existsSync(path.join(root, 'gate'))) {
        if (Date.now() - started > 5000) process.exit(2);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      globalThis.fetch = async () => {
        appendFileSync(log, 'enter ' + Date.now() + '\\n');
        await new Promise((resolve) => setTimeout(resolve, 20));
        appendFileSync(log, 'leave ' + Date.now() + '\\n');
        return new Response(Buffer.from('x'), { status: 200 });
      };
      try {
        await downloadPinnedModel(root, {
          timeoutMs: 4000,
          log: (line) => appendFileSync(log, 'log ' + line + '\\n'),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        appendFileSync(log, 'err ' + message.replace(/\\n/g, ' ') + '\\n');
      }
    `;
    const root = tempDir();
    const logDir = path.join(root, 'logs');
    mkdirSync(path.join(root, LOCAL_MODEL_ID), { recursive: true });
    mkdirSync(logDir);
    const children = [0, 1, 2, 3].map(() => {
      const child = spawn(process.execPath, [
        '--import', 'tsx/esm', '--input-type=module', '-e', script, root, logDir,
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '' } });
      const output: Buffer[] = [];
      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
        const finish = () => {
          clearTimeout(timer);
          resolve();
        };
        if (child.exitCode !== null || child.signalCode !== null) finish();
        else child.once('exit', finish);
      });
      return { output, done };
    });
    const readyAt = Date.now();
    while (Date.now() - readyAt < 5000) {
      const ready = readdirSync(logDir).filter((name) => name.endsWith('.log'))
        .reduce((count, name) => count + (readFileSync(path.join(logDir, name), 'utf8').includes('ready') ? 1 : 0), 0);
      if (ready >= 4) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const releasedAt = Date.now();
    writeFileSync(path.join(root, 'gate'), 'go');
    await Promise.all(children.map((child) => child.done));
    const lines = readdirSync(logDir).filter((name) => name.endsWith('.log'))
      .flatMap((name) => readFileSync(path.join(logDir, name), 'utf8').split('\n'));
    const detail = lines.join('\n');
    const events = lines.flatMap((line) => {
      const [kind, at] = line.split(' ');
      if (kind !== 'enter' && kind !== 'leave') return [];
      return [{ kind, at: Number(at) }];
    });
    events.sort((left, right) => left.at - right.at || (left.kind === 'enter' ? -1 : 1));
    let holders = 0;
    let max = 0;
    for (const event of events) {
      holders += event.kind === 'enter' ? 1 : -1;
      max = Math.max(max, holders);
    }
    const enters = events.filter((event) => event.kind === 'enter');
    expect(lines.filter((line) => line.startsWith('err ') && !/checksum mismatch/.test(line)), detail).toEqual([]);
    expect(enters, detail).toHaveLength(4);
    expect(max, detail).toBe(1);
    expect(Date.now() - releasedAt, detail).toBeLessThan(2000);
    expect(lines.filter((line) => line.includes('recovering a stale lock')), detail).toEqual([]);
  }, 15_000);

  it('stops a download that grows past the pinned file size', async () => {
    const config = LOCAL_MODEL_FILES.find((file) => file.relativePath === 'config.json');
    expect(config?.bytes).toBe(658);
    const limit = config?.bytes ?? 0;
    let sent = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent > limit + 4000) {
            controller.close();
            return;
          }
          sent += 1000;
          controller.enqueue(new Uint8Array(1000));
        },
      });
      return new Response(stream, { status: 200 });
    };
    try {
      await expect(downloadPinnedModel(tempDir(), { timeoutMs: 1000 })).rejects.toThrow(/pinned size/);
      expect(sent).toBeLessThanOrEqual(limit + 2000);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('downloads again when a cached pinned file has the wrong checksum', async () => {
    const dataDir = tempDir();
    const modelDir = path.join(dataDir, 'models', LOCAL_MODEL_ID);
    mkdirSync(path.join(modelDir, 'onnx'), { recursive: true });
    for (const relative of ['config.json', 'tokenizer_config.json', 'special_tokens_map.json', 'tokenizer.json']) {
      writeFileSync(path.join(modelDir, relative), 'corrupt');
    }
    writeFileSync(path.join(modelDir, 'onnx', 'model_quantized.onnx'), 'corrupt');
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('still wrong'), { status: 200 });
    };
    try {
      const probed = await probeLocal({
        dataDir,
        modelId: LOCAL_MODEL_ID,
        downloadIfMissing: true,
        downloadTimeoutMs: 1000,
      });
      expect(probed.status).toBe('unreachable');
      expect(calls).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not download the pinned model for a different model id', async () => {
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('no'), { status: 200 });
    };
    try {
      const probed = await probeLocal({
        dataDir: tempDir(),
        modelId: 'other/model',
        downloadIfMissing: true,
        downloadTimeoutMs: 1000,
      });
      expect(probed.status).toBe('unreachable');
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('does not repair a different model id by downloading the pinned model', async () => {
    const dataDir = tempDir();
    const modelDir = path.join(dataDir, 'models', 'other', 'model');
    mkdirSync(path.join(modelDir, 'onnx'), { recursive: true });
    for (const relative of ['config.json', 'tokenizer_config.json', 'special_tokens_map.json', 'tokenizer.json']) {
      writeFileSync(path.join(modelDir, relative), 'present');
    }
    writeFileSync(path.join(modelDir, 'onnx', 'model_quantized.onnx'), 'present');
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(Buffer.from('no'), { status: 200 });
    };
    try {
      const probed = await probeLocal({
        dataDir,
        modelId: 'other/model',
        downloadIfMissing: true,
        downloadTimeoutMs: 1000,
      });
      expect(probed.status).toBe('unreachable');
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('rejects the pending call when the worker exits and the next call can run', async () => {
    const file = path.join(tempDir(), 'exit-worker.mjs');
    writeFileSync(file, [
      "import { parentPort } from 'node:worker_threads';",
      "parentPort.on('message', () => { process.exit(0); });",
      '',
    ].join('\n'));
    await expect(embedLocal(['hallo'], 'passage', { ...FIXTURE_OPTIONS, workerModule: file }))
      .rejects.toThrow(/embedding worker failed/);
    const [vector] = await embedLocal(['hallo'], 'passage', FIXTURE_OPTIONS);
    expect(vector?.length).toBeGreaterThan(0);
  });

  it('does not time out a call that is only waiting behind other calls', async () => {
    const file = path.join(tempDir(), 'slow-worker.mjs');
    writeFileSync(file, [
      "import { parentPort } from 'node:worker_threads';",
      'parentPort.on(\'message\', (msg) => {',
      '  setTimeout(() => parentPort.postMessage({ id: msg.id, vector: [0.2, 0.3, 0.4] }), 300);',
      '});',
      '',
    ].join('\n'));
    const vectors = await Promise.all(Array.from({ length: 6 }, (_, index) => embedLocal(
      [`Satz ${index}`],
      'passage',
      { ...FIXTURE_OPTIONS, workerModule: file, inferenceTimeoutMs: 1000 },
    )));
    expect(vectors).toHaveLength(6);
    for (const row of vectors) expect(row[0]?.length).toBeGreaterThan(0);
  }, 15_000);

  it('rejects a call when the worker does not answer in time', async () => {
    const file = path.join(tempDir(), 'silent-worker.mjs');
    writeFileSync(file, [
      "import { parentPort } from 'node:worker_threads';",
      "parentPort.on('message', () => {});",
      '',
    ].join('\n'));
    await expect(embedLocal(['hallo'], 'passage', {
      ...FIXTURE_OPTIONS,
      workerModule: file,
      inferenceTimeoutMs: 50,
    })).rejects.toThrow(/timed out/);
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

describe('secret redaction', () => {
  const password = 'pw-paren-7k';
  const querySecret = 'qv-secret-7k';
  const fragmentSecret = 'frag-secret-7k';
  const semicolonSecret = 'semi-secret-7k';

  it('removes userinfo, every query value and the fragment', () => {
    const names = [
      'client_secret',
      'x-api-key',
      'access_key',
      'auth_token',
      'code',
      'subscription-key',
      'X-Amz-Signature',
      'id_token',
      'jwt',
      'pass',
      'api_key',
      'token',
      'password',
    ];
    for (const name of names) {
      const redacted = redactSecrets(`http://host/v1?${name}=${querySecret}`);
      expect(redacted, name).not.toContain(querySecret);
    }
    expect(redactSecrets(`http://user:ab)${password}@host/v1`)).not.toContain(password);
    expect(redactSecrets(`http://user:ab'${password}@host/v1`)).not.toContain(password);
    expect(redactSecrets(`http://host/v1?q=1;token=${semicolonSecret}`)).not.toContain(semicolonSecret);
    expect(redactSecrets(`see http://host/v1#token=${fragmentSecret} done`)).not.toContain(fragmentSecret);
    const started = Date.now();
    const letters = 'a'.repeat(40_000);
    expect(redactSecrets(letters)).toBe(letters);
    expect(Date.now() - started).toBeLessThan(250);
  });

  it('does not return or print a remote key or a password in the URL', async () => {
    const lineA = 'dummy-key-line-a';
    const lineB = 'dummy-key-line-b';
    const logs: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logs.push(args.map((part) => String(part)).join(' '));
    };
    try {
      const keyed = new EmbeddingService({
        apiKey: `${lineA}\n${lineB}`,
        baseUrl: 'http://127.0.0.1:9/v1',
        useEnvFallback: false,
      });
      const probed = await keyed.probe();
      expect(probed.status).toBe('unreachable');
      if (probed.status === 'unreachable') {
        expect(probed.error).not.toContain(lineA);
        expect(probed.error).not.toContain(lineB);
      }
      await keyed.embed('hallo');
      const hidden = new EmbeddingService({
        apiKey: 'sk-explicit-value',
        baseUrl: `http://user:ab)${password}@127.0.0.1:9/v1`,
        useEnvFallback: false,
      });
      const hiddenProbe = await hidden.probe();
      expect(hiddenProbe.status).toBe('unreachable');
      if (hiddenProbe.status === 'unreachable') expect(hiddenProbe.error).not.toContain(password);
      await hidden.embed(['hallo']);
      const text = logs.join('\n');
      expect(text).not.toContain(lineA);
      expect(text).not.toContain(lineB);
      expect(text).not.toContain(password);
      expect(text).not.toContain('sk-explicit-value');
    } finally {
      console.error = original;
    }
  });
});

describe('recorded embedding decisions', () => {
  it('states the short and long throughput floors and the runtime decision', async () => {
    const local = await import('../../packages/core/src/services/embedding-local.js') as {
      LOCAL_SHORT_CHUNKS_PER_SEC?: number;
      LOCAL_LONG_CHUNKS_PER_SEC?: number;
    };
    expect(local.LOCAL_SHORT_CHUNKS_PER_SEC).toBe(20);
    expect(local.LOCAL_LONG_CHUNKS_PER_SEC).toBe(1);
    const brief = readFileSync(new URL('../../docs/loop/tickets/K.4.md', import.meta.url), 'utf8');
    const spec = readFileSync(new URL('../../docs/loop/ENGINEERING-SPEC.md', import.meta.url), 'utf8');
    const source = readFileSync(new URL('../../packages/core/src/services/embedding-local.ts', import.meta.url), 'utf8');
    for (const text of [brief, spec, source]) {
      expect(text).toContain('20 chunks per second');
      expect(text).toContain('1 chunk per second');
      expect(text).toContain('512-token');
    }
    expect(brief).toContain('ERR_DLOPEN_FAILED');
    expect(source).toContain('ERR_DLOPEN_FAILED');
    expect(brief).toContain('Xenova/multilingual-e5-small');
    const corePkg = JSON.parse(readFileSync(new URL('../../packages/core/package.json', import.meta.url), 'utf8')) as {
      engines?: { node?: string };
    };
    const shellPkg = JSON.parse(readFileSync(new URL('../../packages/shell/package.json', import.meta.url), 'utf8')) as {
      engines?: { node?: string };
    };
    const docker = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
    expect(corePkg.engines?.node).toBe('>=20');
    expect(shellPkg.engines?.node).toBe('>=20');
    expect(docker).toContain('node:20.20.2-bookworm-slim@sha256:2cf067cfed83d5ea958367df9f966191a942351a2df77d6f0193e162b5febfc0');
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

  it('rechecks the pinned bytes when the model file changes after the first embed', async () => {
    const modelFile = path.join(modelDir, 'onnx', 'model_quantized.onnx');
    const bytes = readFileSync(modelFile);
    const flipped = Buffer.from(bytes);
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 0xff;
    await embedLocal(['Der Hund läuft.'], 'passage', { modelDir });
    writeFileSync(modelFile, flipped);
    try {
      await expect(embedLocal(['Der Hund läuft.'], 'passage', { modelDir })).rejects.toThrow(/checksum mismatch/);
    } finally {
      writeFileSync(modelFile, bytes);
    }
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
