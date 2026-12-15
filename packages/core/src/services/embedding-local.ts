/**
 * In-process embeddings.
 *
 * The runtime is onnxruntime-web (WASM, MIT). It loads from the npm tarball, so
 * `npm ci --ignore-scripts` on Alpine still works. transformers.js is not a
 * dependency: it pulls sharp and onnxruntime-node, and those native addons do
 * not load in that image.
 *
 * Tests pass `modelDir` and use the tiny fixture. They do not download anything.
 * The image build calls `downloadPinnedModel`, which checks SHA-256. A production
 * process missing the image copy downloads the same pinned files into the data
 * directory and checks the same hashes.
 */
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const LOCAL_MODEL_ID = 'Xenova/multilingual-e5-small';
export const LOCAL_MODEL_REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';

const MODEL_BASE = `https://huggingface.co/${LOCAL_MODEL_ID}/resolve/${LOCAL_MODEL_REVISION}`;

export const LOCAL_MODEL_FILES: readonly { relativePath: string; sha256: string }[] = [
  { relativePath: 'config.json', sha256: 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1' },
  { relativePath: 'tokenizer_config.json', sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b' },
  { relativePath: 'special_tokens_map.json', sha256: 'd05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7' },
  { relativePath: 'tokenizer.json', sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39' },
  { relativePath: 'onnx/model_quantized.onnx', sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193' },
];

const CLS_ID = 0;
const SEP_ID = 2;
const PAD_ID = 1;
const MAX_TOKENS = 512;
const UNK_ID = 3;

export interface LocalEmbedOptions {
  modelDir?: string;
  modelId?: string;
  dataDir?: string;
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
  const dir = await resolveModelDir(options);
  const format = await readFormat(dir);
  if (format === 'tiny-trigram') return embedTiny(dir, texts, kind);
  if (format === 'e5') {
    await verifyModelChecksums(dir);
    return embedE5(dir, texts, kind);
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
export async function downloadPinnedModel(root: string): Promise<void> {
  const dir = path.join(root, LOCAL_MODEL_ID);
  await mkdir(dir, { recursive: true });
  for (const file of LOCAL_MODEL_FILES) {
    const dest = path.join(dir, file.relativePath);
    if (await fileMatches(dest, file.sha256)) continue;
    const url = `${MODEL_BASE}/${file.relativePath}`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`model download failed for ${file.relativePath} (${response.status})`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const got = createHash('sha256').update(bytes).digest('hex');
    if (got !== file.sha256) {
      throw new Error(`checksum mismatch for ${file.relativePath}`);
    }
    await mkdir(path.dirname(dest), { recursive: true });
    const partial = `${dest}.partial`;
    await writeFile(partial, bytes);
    await rename(partial, dest);
  }
}

async function resolveModelDir(options: LocalEmbedOptions): Promise<string> {
  if (options.modelDir) return options.modelDir;
  const id = resolveLocalModelId(options.modelId);
  const installed = path.join('/opt/models', id);
  if ((await readFormat(installed)) !== 'missing') return installed;
  const dataDir = options.dataDir ?? process.env['NOVACORTEX_DATA_DIR'] ?? '/data';
  const cached = path.join(dataDir, 'models', id);
  if ((await readFormat(cached)) !== 'missing') return cached;
  if (process.env['NODE_ENV'] === 'production') {
    await downloadPinnedModel(path.join(dataDir, 'models'));
    return cached;
  }
  throw new Error(`local embedding model is missing at ${installed}`);
}

async function readFormat(dir: string): Promise<'tiny-trigram' | 'e5' | 'missing'> {
  try {
    const parsed = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8')) as { format?: string };
    if (parsed.format === 'tiny-trigram') {
      await access(path.join(dir, 'model.onnx'));
      return 'tiny-trigram';
    }
  } catch {
    // Not the fixture model.
  }
  try {
    await access(path.join(dir, 'onnx', 'model_quantized.onnx'));
    await access(path.join(dir, 'tokenizer.json'));
    return 'e5';
  } catch {
    return 'missing';
  }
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

interface OrtTensor {
  dims: readonly number[];
  data: ArrayLike<number>;
}

interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>;
}

interface OrtApi {
  InferenceSession: {
    create(modelPath: string, options?: { executionProviders?: string[] }): Promise<OrtSession>;
  };
  Tensor: new (type: string, data: BigInt64Array | Float32Array, dims: number[]) => unknown;
  env?: { wasm?: { numThreads?: number } };
}

let ortPromise: Promise<OrtApi> | undefined;
const sessions = new Map<string, Promise<OrtSession>>();

async function runtime(): Promise<OrtApi> {
  // The package exports omit the types entry, so the specifier stays a variable.
  const specifier = 'onnxruntime-web';
  ortPromise ??= import(specifier).then((loaded: unknown) => {
    const record = loaded as { default?: OrtApi };
    const api = record.default ?? (loaded as OrtApi);
    if (api.env?.wasm) api.env.wasm.numThreads = 1;
    return api;
  });
  return ortPromise;
}

async function sessionFor(modelPath: string): Promise<OrtSession> {
  const cached = sessions.get(modelPath);
  if (cached) return cached;
  const created = runtime().then((api) => api.InferenceSession.create(modelPath, {
    executionProviders: ['wasm'],
  }));
  sessions.set(modelPath, created);
  return created;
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
  const sequences = texts.map((text) => tinyTokenIds(text, kind));
  const width = Math.max(...sequences.map((row) => row.length));
  const ids = new BigInt64Array(texts.length * width);
  const mask = new Float32Array(texts.length * width);
  for (let row = 0; row < sequences.length; row += 1) {
    const tokens = sequences[row] ?? [];
    for (let column = 0; column < tokens.length; column += 1) {
      ids[row * width + column] = BigInt(tokens[column] ?? 0);
      mask[row * width + column] = 1;
    }
  }
  const api = await runtime();
  const session = await sessionFor(path.join(dir, 'model.onnx'));
  const result = await session.run({
    input_ids: new api.Tensor('int64', ids, [texts.length, width]),
    attention_mask: new api.Tensor('float32', mask, [texts.length, width]),
  });
  const output = result['embedding'] ?? Object.values(result)[0];
  if (!output) throw new Error('tiny embedding model returned no tensor');
  const dimension = output.dims[1] ?? 0;
  const vectors: number[][] = [];
  for (let row = 0; row < texts.length; row += 1) {
    const vector: number[] = [];
    for (let column = 0; column < dimension; column += 1) {
      vector.push(Number(output.data[row * dimension + column] ?? 0));
    }
    vectors.push(vector);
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
      if (token.length > this.maxTokenLength) this.maxTokenLength = token.length;
      let node = this.root;
      for (const ch of token) {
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
    const normalized = metaspace(normalizeE5(text));
    const length = normalized.length;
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
        const ch = normalized[pos + size - 1];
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
  value = value.replace(/[\u0009\u000A\u000C\u000D\u1680\u200B\u200C\u200E\u200F\u2028\u2029\u2581\uFEFF\uFFFD]/g, ' ');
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
  const sequences = texts.map((text) => encoder.encode(`${kind}: ${text}`));
  const width = Math.max(...sequences.map((row) => row.length));
  const ids = new BigInt64Array(texts.length * width);
  const mask = new BigInt64Array(texts.length * width);
  const types = new BigInt64Array(texts.length * width);
  const numericMask = new Float64Array(texts.length * width);
  for (let row = 0; row < sequences.length; row += 1) {
    const tokens = sequences[row] ?? [];
    for (let column = 0; column < width; column += 1) {
      const id = column < tokens.length ? (tokens[column] ?? PAD_ID) : PAD_ID;
      ids[row * width + column] = BigInt(id);
      const active = column < tokens.length ? 1 : 0;
      mask[row * width + column] = BigInt(active);
      numericMask[row * width + column] = active;
    }
  }
  const api = await runtime();
  const session = await sessionFor(path.join(dir, 'onnx', 'model_quantized.onnx'));
  const result = await session.run({
    input_ids: new api.Tensor('int64', ids, [texts.length, width]),
    attention_mask: new api.Tensor('int64', mask, [texts.length, width]),
    token_type_ids: new api.Tensor('int64', types, [texts.length, width]),
  });
  const hidden = result['last_hidden_state'] ?? Object.values(result)[0];
  if (!hidden) throw new Error('embedding model returned no tensor');
  const dim = hidden.dims[2] ?? 0;
  return meanPool(hidden.data, texts.length, width, dim, numericMask);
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
