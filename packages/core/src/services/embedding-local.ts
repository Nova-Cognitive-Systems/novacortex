/**
 * In-process embeddings.
 *
 * The runtime is onnxruntime-web (WASM). It loads from the npm tarball, so
 * `npm ci --ignore-scripts` on Alpine still works. transformers.js is not a
 * dependency: it pulls sharp and onnxruntime-node, and those native addons do
 * not load in that image. The brief names transformers.js; keeping this runtime
 * is a maintainer decision.
 *
 * Each text is one inference in a worker thread. The vector does not depend on
 * the other texts in the batch, and the main event loop is not inside the WASM
 * call. The fixture format loads only when `allowFixture` is set. A production
 * caller leaves that unset and loads the pinned files after a SHA-256 check.
 * The core does not read NODE_ENV. The shell passes `downloadIfMissing`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

export const LOCAL_MODEL_ID = 'Xenova/multilingual-e5-small';
export const LOCAL_MODEL_REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
export const LOCAL_MAX_BATCH = 32;
export const LOCAL_MAX_INPUT_CHARS = 8000;

const MODEL_BASE = `https://huggingface.co/${LOCAL_MODEL_ID}/resolve/${LOCAL_MODEL_REVISION}`;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 300_000;

export const LOCAL_MODEL_FILES: readonly { relativePath: string; sha256: string }[] = [
  { relativePath: 'config.json', sha256: 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1' },
  { relativePath: 'tokenizer_config.json', sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b' },
  { relativePath: 'special_tokens_map.json', sha256: 'd05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7' },
  { relativePath: 'tokenizer.json', sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39' },
  { relativePath: 'onnx/model_quantized.onnx', sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193' },
];

const CLS_ID = 0;
const SEP_ID = 2;
const MAX_TOKENS = 512;
const UNK_ID = 3;

export interface LocalEmbedOptions {
  modelDir?: string;
  modelId?: string;
  dataDir?: string;
  /** Test-only. Production callers omit this. Fixture files are rejected without it. */
  allowFixture?: boolean;
  /** Shell sets this when a missing pinned model should be downloaded. */
  downloadIfMissing?: boolean;
  maxInputChars?: number;
  downloadTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface DownloadOptions {
  timeoutMs?: number;
  log?: (line: string) => void;
}

export function resolveLocalModelId(model: string | undefined): string {
  if (!model || model === 'builtin:local') return LOCAL_MODEL_ID;
  return model;
}

export async function embedLocal(
  texts: string[],
  kind: 'query' | 'passage',
  options: LocalEmbedOptions = {},
): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (texts.length > LOCAL_MAX_BATCH) {
    throw new Error(`local embedding batch exceeds ${LOCAL_MAX_BATCH}`);
  }
  const dir = await resolveModelDir(options);
  const format = await readFormat(dir, options.allowFixture === true);
  const limit = options.maxInputChars ?? LOCAL_MAX_INPUT_CHARS;
  const clipped = texts.map((text) => text.slice(0, limit));
  if (format === 'tiny-trigram') return embedTiny(dir, clipped, kind);
  if (format === 'e5') {
    await verifyModelChecksums(dir);
    return embedE5(dir, clipped, kind);
  }
  throw new Error(`local embedding model is missing at ${dir}`);
}

export async function probeLocal(
  options: LocalEmbedOptions = {},
): Promise<
  | { status: 'ok'; dimension: number }
  | { status: 'unreachable'; error: string }
  | { status: 'disabled' }
> {
  try {
    const vectors = await embedLocal(['dimension probe'], 'query', options);
    const dimension = vectors[0]?.length ?? 0;
    if (dimension <= 0) return { status: 'unreachable', error: 'probe embedding was empty' };
    return { status: 'ok', dimension };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: 'unreachable', error: message };
  }
}

/** Download the pinned model into `root/<model id>` and reject a bad checksum. */
export async function downloadPinnedModel(root: string, options: DownloadOptions = {}): Promise<void> {
  const dir = path.join(root, LOCAL_MODEL_ID);
  await mkdir(dir, { recursive: true });
  const log = options.log ?? ((line: string) => {
    console.log(line);
  });
  const timeoutMs = options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  await withDownloadLock(dir, async () => {
    for (const file of LOCAL_MODEL_FILES) {
      const dest = path.join(dir, file.relativePath);
      if (await fileMatches(dest, file.sha256)) continue;
      log(`embedding model download ${file.relativePath}`);
      const url = `${MODEL_BASE}/${file.relativePath}`;
      const response = await fetchBounded(url, timeoutMs);
      if (!response.ok) {
        throw new Error(`model download failed for ${file.relativePath} (${response.status})`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      const got = createHash('sha256').update(bytes).digest('hex');
      if (got !== file.sha256) {
        throw new Error(`checksum mismatch for ${file.relativePath}`);
      }
      await mkdir(path.dirname(dest), { recursive: true });
      const partial = `${dest}.${process.pid}.${randomBytes(4).toString('hex')}.partial`;
      try {
        await writeFile(partial, bytes);
        await rename(partial, dest);
      } catch (error) {
        await rm(partial, { force: true });
        throw error;
      }
    }
  });
}

/** Token ids for one text, including the CLS and SEP ids. Used by the golden tests. */
export async function encodeE5Text(tokenizerPath: string, text: string): Promise<number[]> {
  const encoder = await encoderFor(tokenizerPath);
  return encoder.encode(text);
}

function assertSafeModelId(id: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || id.includes('..')) {
    throw new Error(`embedding model id is not allowed: ${id}`);
  }
}

async function resolveModelDir(options: LocalEmbedOptions): Promise<string> {
  if (options.modelDir) return options.modelDir;
  const id = resolveLocalModelId(options.modelId);
  assertSafeModelId(id);
  const installed = path.join('/opt/models', id);
  if ((await readFormat(installed, options.allowFixture === true)) !== 'missing') return installed;
  if (!options.dataDir) throw new Error(`local embedding model is missing at ${installed}`);
  const cached = path.join(options.dataDir, 'models', id);
  if ((await readFormat(cached, options.allowFixture === true)) !== 'missing') return cached;
  if (options.downloadIfMissing) {
    options.log?.(`embedding model download ${id}`);
    await downloadPinnedModel(path.join(options.dataDir, 'models'), {
      timeoutMs: options.downloadTimeoutMs,
      log: options.log,
    });
    return cached;
  }
  throw new Error(`local embedding model is missing at ${installed}`);
}

async function hasE5Files(dir: string): Promise<boolean> {
  try {
    await access(path.join(dir, 'onnx', 'model_quantized.onnx'));
    await access(path.join(dir, 'tokenizer.json'));
    return true;
  } catch {
    return false;
  }
}

async function isTinyFixture(dir: string): Promise<boolean> {
  try {
    const parsed = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8')) as { format?: string };
    if (parsed.format !== 'tiny-trigram') return false;
    await access(path.join(dir, 'model.onnx'));
    return true;
  } catch {
    return false;
  }
}

async function readFormat(dir: string, allowFixture: boolean): Promise<'tiny-trigram' | 'e5' | 'missing'> {
  if (await hasE5Files(dir)) return 'e5';
  if (await isTinyFixture(dir)) {
    if (!allowFixture) throw new Error('fixture embedding model is not accepted');
    return 'tiny-trigram';
  }
  return 'missing';
}

const verifiedDirs = new Set<string>();

async function verifyModelChecksums(dir: string): Promise<void> {
  if (verifiedDirs.has(dir)) return;
  for (const file of LOCAL_MODEL_FILES) {
    const dest = path.join(dir, file.relativePath);
    if (!(await fileMatches(dest, file.sha256))) {
      throw new Error(`checksum mismatch for ${file.relativePath}`);
    }
  }
  verifiedDirs.add(dir);
}

async function fileMatches(file: string, sha256: string): Promise<boolean> {
  try {
    const bytes = await readFile(file);
    return createHash('sha256').update(bytes).digest('hex') === sha256;
  } catch {
    return false;
  }
}

async function withDownloadLock(dir: string, body: () => Promise<void>): Promise<void> {
  const lock = path.join(dir, '.download.lock');
  const deadline = Date.now() + DEFAULT_DOWNLOAD_TIMEOUT_MS;
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      if (Date.now() > deadline) throw new Error('embedding model download lock timed out');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  try {
    await body();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

async function fetchBounded(url: string, timeoutMs: number): Promise<Response> {
  const signal = AbortSignal.timeout(timeoutMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`embedding model download timeout after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([fetch(url, { signal }), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface InferenceResult {
  id: number;
  vector?: number[];
  hidden?: Float32Array;
  seq?: number;
  dim?: number;
  error?: string;
}

const WORKER_SOURCE = `
import { parentPort } from 'node:worker_threads';
if (!parentPort) throw new Error('embedding worker has no parent port');
const ortModule = await import('onnxruntime-web');
const api = ortModule.default ?? ortModule;
if (api.env && api.env.wasm) api.env.wasm.numThreads = 1;
const sessions = new Map();
parentPort.on('message', async (msg) => {
  try {
    let session = sessions.get(msg.modelPath);
    if (!session) {
      session = await api.InferenceSession.create(msg.modelPath, { executionProviders: ['wasm'] });
      sessions.set(msg.modelPath, session);
    }
    if (msg.task === 'tiny') {
      const ids = BigInt64Array.from(msg.ids, (value) => BigInt(value));
      const mask = Float32Array.from(msg.ids, () => 1);
      const result = await session.run({
        input_ids: new api.Tensor('int64', ids, [1, ids.length]),
        attention_mask: new api.Tensor('float32', mask, [1, ids.length]),
      });
      const output = result.embedding ?? Object.values(result)[0];
      if (!output) throw new Error('tiny embedding model returned no tensor');
      const vector = [];
      for (let index = 0; index < output.data.length; index += 1) vector.push(Number(output.data[index]));
      parentPort.postMessage({ id: msg.id, vector });
      return;
    }
    const ids = BigInt64Array.from(msg.ids, (value) => BigInt(value));
    const mask = BigInt64Array.from({ length: ids.length }, () => 1n);
    const types = new BigInt64Array(ids.length);
    const result = await session.run({
      input_ids: new api.Tensor('int64', ids, [1, ids.length]),
      attention_mask: new api.Tensor('int64', mask, [1, ids.length]),
      token_type_ids: new api.Tensor('int64', types, [1, ids.length]),
    });
    const hidden = result.last_hidden_state ?? Object.values(result)[0];
    if (!hidden) throw new Error('embedding model returned no tensor');
    const seq = hidden.dims[1];
    const dim = hidden.dims[2];
    const copy = new Float32Array(hidden.data.length);
    for (let index = 0; index < copy.length; index += 1) copy[index] = Number(hidden.data[index]);
    parentPort.postMessage({ id: msg.id, hidden: copy, seq, dim }, [copy.buffer]);
  } catch (error) {
    parentPort.postMessage({
      id: msg.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
`;

const waiters = new Map<number, {
  resolve: (value: InferenceResult) => void;
  reject: (error: Error) => void;
}>();
let nextInferenceId = 0;
let workerPromise: Promise<Worker> | undefined;
let inferenceQueue: Promise<void> = Promise.resolve();

function ensureWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = Promise.resolve().then(() => {
      const worker = new Worker(WORKER_SOURCE, { eval: true, execArgv: [] });
      worker.on('message', (message: InferenceResult) => {
        const waiter = waiters.get(message.id);
        if (!waiter) return;
        waiters.delete(message.id);
        if (message.error) waiter.reject(new Error(message.error));
        else waiter.resolve(message);
      });
      worker.on('error', (error) => {
        workerPromise = undefined;
        for (const waiter of waiters.values()) waiter.reject(error);
        waiters.clear();
      });
      return worker;
    });
  }
  return workerPromise;
}

function infer(message: { task: 'tiny' | 'e5'; modelPath: string; ids: number[] }): Promise<InferenceResult> {
  const id = nextInferenceId;
  nextInferenceId += 1;
  const pending = new Promise<InferenceResult>((resolve, reject) => {
    waiters.set(id, { resolve, reject });
  });
  const run = async () => {
    try {
      const worker = await ensureWorker();
      worker.postMessage({ ...message, id });
    } catch (error) {
      waiters.delete(id);
      throw error;
    }
    return pending;
  };
  const job = inferenceQueue.then(run, run);
  inferenceQueue = job.then(() => undefined, () => undefined);
  return job;
}

function stableHash(text: string): number {
  let hash = 2166136261;
  for (const byte of Buffer.from(text, 'utf8')) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function normalizeTiny(text: string): string {
  return text
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tinyTokenIds(text: string, kind: 'query' | 'passage'): number[] {
  const folded = normalizeTiny(text);
  const ids = [kind === 'query' ? 1 : 2];
  if (folded.length === 0) {
    ids.push(3);
    return ids;
  }
  const padded = ` ${folded} `;
  for (let index = 0; index < padded.length - 2; index += 1) {
    ids.push(3 + (stableHash(padded.slice(index, index + 3)) % 253));
  }
  return ids;
}

async function embedTiny(
  dir: string,
  texts: string[],
  kind: 'query' | 'passage',
): Promise<number[][]> {
  const vectors: number[][] = [];
  for (const text of texts) {
    const tokens = tinyTokenIds(text, kind);
    const result = await infer({
      task: 'tiny',
      modelPath: path.join(dir, 'model.onnx'),
      ids: tokens,
    });
    if (!result.vector || result.vector.length === 0) {
      throw new Error('tiny embedding model returned no tensor');
    }
    vectors.push(result.vector);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
  return vectors;
}

interface TrieNode {
  children: Map<string, TrieNode>;
  id: number;
}

class UnigramEncoder {
  private readonly root: TrieNode = { children: new Map(), id: -1 };
  private readonly scores: Float64Array;
  private readonly unkScore: number;
  private maxTokenLength = 1;

  constructor(vocab: readonly (readonly [string, number])[]) {
    this.scores = new Float64Array(vocab.length);
    let min = Infinity;
    for (let index = 0; index < vocab.length; index += 1) {
      const piece = vocab[index];
      if (!piece) continue;
      const [token, score] = piece;
      this.scores[index] = score;
      if (index !== UNK_ID && score < min) min = score;
      const chars = Array.from(token);
      if (chars.length > this.maxTokenLength) this.maxTokenLength = chars.length;
      let node = this.root;
      for (const ch of chars) {
        let child = node.children.get(ch);
        if (!child) {
          child = { children: new Map(), id: -1 };
          node.children.set(ch, child);
        }
        node = child;
      }
      node.id = index;
    }
    this.unkScore = (Number.isFinite(min) ? min : 0) - 10;
    this.scores[UNK_ID] = this.unkScore;
  }

  encode(text: string): number[] {
    const chars = Array.from(metaspace(normalizeE5(text)));
    const length = chars.length;
    const bestScore = new Float64Array(length + 1);
    const bestId = new Int32Array(length + 1);
    const bestLen = new Int32Array(length + 1);
    bestScore.fill(Number.NEGATIVE_INFINITY);
    bestScore[0] = 0;
    for (let pos = 0; pos < length; pos += 1) {
      if (bestScore[pos] === Number.NEGATIVE_INFINITY) continue;
      let node = this.root;
      let hasSingle = false;
      const limit = Math.min(this.maxTokenLength, length - pos);
      for (let size = 1; size <= limit; size += 1) {
        const ch = chars[pos + size - 1];
        if (ch === undefined) break;
        const next = node.children.get(ch);
        if (!next) break;
        node = next;
        if (node.id < 0) continue;
        const score = (bestScore[pos] ?? 0) + (this.scores[node.id] ?? this.unkScore);
        const end = pos + size;
        if (score > (bestScore[end] ?? Number.NEGATIVE_INFINITY)) {
          bestScore[end] = score;
          bestId[end] = node.id;
          bestLen[end] = size;
        }
        if (size === 1) hasSingle = true;
      }
      if (!hasSingle) {
        const score = (bestScore[pos] ?? 0) + this.unkScore;
        const end = pos + 1;
        if (score > (bestScore[end] ?? Number.NEGATIVE_INFINITY)) {
          bestScore[end] = score;
          bestId[end] = UNK_ID;
          bestLen[end] = 1;
        }
      }
    }
    const content: number[] = [];
    let cursor = length;
    while (cursor > 0) {
      const size = bestLen[cursor] ?? 0;
      if (size <= 0) break;
      content.push(bestId[cursor] ?? UNK_ID);
      cursor -= size;
    }
    content.reverse();
    const room = MAX_TOKENS - 2;
    const trimmed = content.length > room ? content.slice(0, room) : content;
    return [CLS_ID, ...trimmed, SEP_ID];
  }
}

function normalizeE5(text: string): string {
  let value = text.replace(/[\u0001-\u0008\u000B\u000E-\u001F\u007F\u008F\u009F]/g, '');
  // U+200D is a space in the model's precompiled normalizer. The other
  // separators match the previous whitespace fold.
  value = value.replace(/[\u0009\u000A\u000C\u000D\u1680\u200B-\u200F\u2028\u2029\u2581\uFEFF\uFFFD]/g, ' ');
  if (value.includes('\uFF5E')) {
    value = value.split('\uFF5E').map((part) => part.normalize('NFKC')).join('\uFF5E');
  } else {
    value = value.normalize('NFKC');
  }
  return value.replace(/ {2,}/g, ' ');
}

function metaspace(text: string): string {
  const replacement = '\u2581';
  const spaced = text.replaceAll(' ', replacement);
  return spaced.startsWith(replacement) ? spaced : replacement + spaced;
}

const encoders = new Map<string, Promise<UnigramEncoder>>();

async function encoderFor(tokenizerPath: string): Promise<UnigramEncoder> {
  const cached = encoders.get(tokenizerPath);
  if (cached) return cached;
  const created = readFile(tokenizerPath, 'utf8').then((raw) => {
    const parsed = JSON.parse(raw) as { model?: { vocab?: [string, number][] } };
    const vocab = parsed.model?.vocab;
    if (!vocab || vocab.length === 0) throw new Error(`tokenizer vocab is missing at ${tokenizerPath}`);
    return new UnigramEncoder(vocab);
  });
  encoders.set(tokenizerPath, created);
  return created;
}

async function embedE5(
  dir: string,
  texts: string[],
  kind: 'query' | 'passage',
): Promise<number[][]> {
  const encoder = await encoderFor(path.join(dir, 'tokenizer.json'));
  const modelPath = path.join(dir, 'onnx', 'model_quantized.onnx');
  const vectors: number[][] = [];
  for (const text of texts) {
    const ids = encoder.encode(`${kind}: ${text}`);
    const result = await infer({ task: 'e5', modelPath, ids });
    if (!result.hidden || !result.seq || !result.dim) {
      throw new Error('embedding model returned no tensor');
    }
    const mask = new Float64Array(result.seq);
    mask.fill(1);
    const [vector] = meanPool(result.hidden, 1, result.seq, result.dim, mask);
    if (!vector) throw new Error('embedding model returned no tensor');
    vectors.push(vector);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
  return vectors;
}

function meanPool(
  data: ArrayLike<number>,
  batch: number,
  seq: number,
  dim: number,
  mask: ArrayLike<number>,
): number[][] {
  const vectors: number[][] = [];
  for (let row = 0; row < batch; row += 1) {
    const acc = new Float64Array(dim);
    let count = 0;
    for (let token = 0; token < seq; token += 1) {
      if (Number(mask[row * seq + token] ?? 0) === 0) continue;
      count += 1;
      const base = (row * seq + token) * dim;
      for (let column = 0; column < dim; column += 1) {
        acc[column] = (acc[column] ?? 0) + Number(data[base + column] ?? 0);
      }
    }
    const denom = count || 1;
    let norm = 0;
    for (let column = 0; column < dim; column += 1) {
      const averaged = (acc[column] ?? 0) / denom;
      acc[column] = averaged;
      norm += averaged * averaged;
    }
    norm = Math.sqrt(norm) || 1;
    const vector = new Array<number>(dim);
    for (let column = 0; column < dim; column += 1) vector[column] = (acc[column] ?? 0) / norm;
    vectors.push(vector);
  }
  return vectors;
}
