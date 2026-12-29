/**
 * In-process embeddings.
 *
 * The runtime is onnxruntime-web (WASM). transformers.js is not used: it loads
 * onnxruntime-node, which fails on the Alpine image with ERR_DLOPEN_FAILED
 * because ld-linux-x86-64.so.2 is missing after `npm ci --ignore-scripts`.
 * Measuring onnxruntime-node is a follow-up.
 *
 * The default model is Xenova/multilingual-e5-small. Texts use the prefixes
 * `query: ` and `passage: `.
 *
 * Throughput: 20 chunks per second applies to short inputs of about 27 tokens.
 * The floor for a 512-token chunk is 1 chunk per second. On 4 vCPU with one
 * WASM thread a 512-token chunk measured 1.25 to 1.28 chunks per second.
 * Raising throughput is a follow-up.
 *
 * Each text is one inference in a worker thread. The worker is a file next to
 * this module, so its imports resolve from the package rather than from the
 * process working directory. The vector does not depend on the other texts in
 * the batch, and the main event loop is not inside the WASM call. The fixture
 * format loads only when `allowFixture` is set. A production caller leaves
 * that unset and loads the pinned files after a SHA-256 check. The core does
 * not read NODE_ENV. The shell passes `downloadIfMissing`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { access, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

export const LOCAL_MODEL_ID = 'Xenova/multilingual-e5-small';
export const LOCAL_MODEL_REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
export const LOCAL_MAX_BATCH = 32;
export const LOCAL_MAX_INPUT_CHARS = 8000;
/** Short inputs of about 27 tokens. */
export const LOCAL_SHORT_CHUNKS_PER_SEC = 20;
/** Floor for a 512-token chunk, under the measured 1.25 to 1.28. */
export const LOCAL_LONG_CHUNKS_PER_SEC = 1;
const DEFAULT_INFERENCE_TIMEOUT_MS = 60_000;
const HEARTBEAT_STALE_MS = 5_000;
const BOOT_ID = machineBootId();
const HOST_ID = hostname();

const DEFAULT_DOWNLOAD_TIMEOUT_MS = 300_000;

/** One file of a pinned model: its path below the model directory, its SHA-256 and its size. */
export interface PinnedFile {
  relativePath: string;
  sha256: string;
  bytes: number;
}

/** A model as published: its id, the pinned revision and the files to load. */
export interface PinnedFileList {
  id: string;
  revision: string;
  files: readonly PinnedFile[];
}

export const LOCAL_MODEL_FILES: readonly PinnedFile[] = [
  { relativePath: 'config.json', sha256: 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1', bytes: 658 },
  { relativePath: 'tokenizer_config.json', sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b', bytes: 443 },
  { relativePath: 'special_tokens_map.json', sha256: 'd05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7', bytes: 167 },
  { relativePath: 'tokenizer.json', sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39', bytes: 17082730 },
  { relativePath: 'onnx/model_quantized.onnx', sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193', bytes: 118308185 },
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
  /** Per-inference limit. The worker is replaced when it is exceeded. */
  inferenceTimeoutMs?: number;
  /** Test hook. Production uses the module shipped next to this file. */
  workerModule?: string;
  log?: (line: string) => void;
}

/** Remove URL userinfo, every query value and the fragment before anything is logged. */
export function redactSecrets(text: string): string {
  let out = '';
  let cursor = 0;
  while (cursor < text.length) {
    const start = findUrlStart(text, cursor);
    if (start < 0) {
      out += text.slice(cursor);
      break;
    }
    out += text.slice(cursor, start);
    const end = findUrlEnd(text, start);
    out += scrubUrl(text.slice(start, end));
    cursor = end;
  }
  return out;
}

function findUrlStart(text: string, from: number): number {
  let index = from;
  while (index < text.length) {
    const marker = text.indexOf('://', index);
    if (marker < 0) return -1;
    let scheme = marker;
    while (scheme > from && /[A-Za-z0-9+.-]/.test(text[scheme - 1] ?? '')) scheme -= 1;
    if (scheme < marker && /[A-Za-z]/.test(text[scheme] ?? '')) return scheme;
    index = marker + 3;
  }
  return -1;
}

function findUrlEnd(text: string, start: number): number {
  let index = start;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    const char = text[index];
    if (code <= 32 || char === '"' || char === '<' || char === '>') break;
    index += 1;
  }
  return index;
}

function scrubUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = '';
    url.password = '';
    if (url.search) {
      const params = new URLSearchParams(url.search);
      for (const key of [...params.keys()]) params.set(key, 'redacted');
      url.search = params.toString();
    }
    if (url.hash) url.hash = '#redacted';
    return url.toString();
  } catch {
    const scheme = raw.indexOf('://');
    const at = raw.lastIndexOf('@');
    if (scheme >= 0 && at > scheme) return `${raw.slice(0, scheme + 3)}${raw.slice(at + 1)}`;
    return 'http://redacted';
  }
}

export interface DownloadOptions {
  timeoutMs?: number;
  log?: (line: string) => void;
  /** Test clock. Production uses the wall clock. */
  now?: () => number;
  /** Test wait. Production sleeps on the real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Test hook. Runs after a stale lock is judged and before the takeover. */
  beforeClaimRename?: () => Promise<void>;
  /** Test hook. Runs after the stale directory has been retired. */
  afterClaimRename?: () => Promise<void>;
  /** Test hook. Runs after owner.json is staged and before the lock directory is published. */
  beforeLockPublish?: () => Promise<void>;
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
    const vectors: number[][] = [];
    for (let index = 0; index < texts.length; index += LOCAL_MAX_BATCH) {
      const slice = texts.slice(index, index + LOCAL_MAX_BATCH);
      vectors.push(...await embedLocal(slice, kind, options));
    }
    return vectors;
  }
  const dir = await resolveModelDir(options);
  const format = await readFormat(dir, options.allowFixture === true);
  const limit = options.maxInputChars ?? LOCAL_MAX_INPUT_CHARS;
  const clipped = texts.map((text) => text.slice(0, limit));
  if (format === 'tiny-trigram') return embedTiny(dir, clipped, kind, options);
  if (format === 'e5') {
    await ensureVerified(dir, options);
    return embedE5(dir, clipped, kind, options);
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
    if (options.workerModule) await pingWorker(options);
    const vectors = await embedLocal(['dimension probe'], 'query', options);
    const dimension = vectors[0]?.length ?? 0;
    if (dimension <= 0) return { status: 'unreachable', error: 'probe embedding was empty' };
    return { status: 'ok', dimension };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: 'unreachable', error: redactSecrets(message) };
  }
}

/** Download the pinned model into `root/<model id>` and reject a bad checksum. */
export async function downloadPinnedModel(root: string, options: DownloadOptions = {}): Promise<void> {
  await downloadPinnedFiles(
    root,
    { id: LOCAL_MODEL_ID, revision: LOCAL_MODEL_REVISION, files: LOCAL_MODEL_FILES },
    options,
  );
}

/**
 * Download the files of a pinned model into `root/<model id>` and reject a
 * bad checksum. A file that is there and matches is not requested. `what`
 * names the model in log lines and errors.
 */
export async function downloadPinnedFiles(
  root: string,
  list: PinnedFileList,
  options: DownloadOptions = {},
  what = 'embedding model',
): Promise<void> {
  assertSafeModelId(list.id);
  const dir = path.join(root, list.id);
  const base = `https://huggingface.co/${list.id}/resolve/${list.revision}`;
  await mkdir(dir, { recursive: true });
  const log = options.log ?? ((line: string) => {
    console.log(line);
  });
  const timeoutMs = options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => {
    setTimeout(resolve, ms);
  }));
  await withDownloadLock(dir, async () => {
    for (const file of list.files) {
      const dest = path.join(dir, file.relativePath);
      if (await fileMatches(dest, file.sha256)) continue;
      log(`${what} download ${file.relativePath}`);
      await downloadVerifiedFile(
        `${base}/${file.relativePath}`,
        dest,
        file.relativePath,
        file.sha256,
        file.bytes,
        timeoutMs,
        what,
      );
    }
  }, timeoutMs, log, now, sleep, {
    beforeClaimRename: options.beforeClaimRename,
    afterClaimRename: options.afterClaimRename,
    beforeLockPublish: options.beforeLockPublish,
  });
}

/** Token ids for one text, including the CLS and SEP ids. Used by the golden tests. */
export async function encodeE5Text(tokenizerPath: string, text: string): Promise<number[]> {
  const encoder = await encoderFor(tokenizerPath);
  return encoder.encode(text);
}

/** The model input of one pair of texts: token ids and, per token, the segment it belongs to. */
export interface PairEncoding {
  ids: number[];
  typeIds: number[];
}

/** Tokens a candidate keeps when the query alone would fill the pair. */
const PAIR_TEXT_FLOOR = 32;

/**
 * How many tokens of the query and of the candidate fit into a pair of at
 * most `maxTokens` with `specials` special tokens. The query is kept and the
 * candidate is cut. Only a query that would leave the candidate fewer than
 * PAIR_TEXT_FLOOR tokens is cut as well.
 */
export function fitPair(
  queryTokens: number,
  textTokens: number,
  maxTokens: number,
  specials: number,
): { query: number; text: number } {
  const room = Math.max(maxTokens - specials, 0);
  const reserved = Math.min(textTokens, PAIR_TEXT_FLOOR, room);
  const query = Math.min(queryTokens, room - reserved);
  return { query, text: Math.min(textTokens, room - query) };
}

/**
 * Encoder for pairs of texts with a Unigram vocabulary of the XLM-R family:
 * `<s> query </s></s> candidate </s>`, segment 0 throughout. The names of the
 * special tokens are plain text when they occur in a query or a candidate: a
 * stored text cannot add a separator to the model input. The reference
 * tokenizer maps such a name to the special token; this is the one place
 * where the ids differ from it on purpose.
 */
export interface UnigramPairEncoder {
  /** Token ids of one text, without special tokens. */
  tokens(text: string): number[];
  pair(query: readonly number[], text: readonly number[], maxTokens: number): PairEncoding;
}

/** Builds the pair encoder from the content of a `tokenizer.json`. */
export function unigramPairEncoder(tokenizerJson: string): UnigramPairEncoder {
  const encoder = parseUnigramEncoder(tokenizerJson, 'tokenizer.json', true);
  return {
    tokens: (text) => encoder.words(text),
    pair: (query, text, maxTokens) => {
      const fit = fitPair(query.length, text.length, maxTokens, 4);
      const ids = [CLS_ID, ...query.slice(0, fit.query), SEP_ID, SEP_ID, ...text.slice(0, fit.text), SEP_ID];
      return { ids, typeIds: new Array<number>(ids.length).fill(0) };
    },
  };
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
  if (options.downloadIfMissing && id === LOCAL_MODEL_ID) {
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

const verifiedKeys = new Set<string>();

async function modelKey(dir: string): Promise<string> {
  const modelPath = path.join(dir, 'onnx', 'model_quantized.onnx');
  const info = await stat(modelPath);
  return `${modelPath}:${info.mtimeMs}:${info.size}`;
}

async function verifyModelChecksums(dir: string): Promise<string> {
  const key = await modelKey(dir);
  if (verifiedKeys.has(key)) return key;
  const modelPath = path.join(dir, 'onnx', 'model_quantized.onnx');
  const bytes = await readFile(modelPath);
  for (const file of LOCAL_MODEL_FILES) {
    if (file.relativePath === 'onnx/model_quantized.onnx') {
      const got = createHash('sha256').update(bytes).digest('hex');
      if (got !== file.sha256) throw new Error(`checksum mismatch for ${file.relativePath}`);
      continue;
    }
    if (!(await fileMatches(path.join(dir, file.relativePath), file.sha256))) {
      throw new Error(`checksum mismatch for ${file.relativePath}`);
    }
  }
  const after = await modelKey(dir);
  if (after !== key) return verifyModelChecksums(dir);
  verifiedKeys.add(after);
  return after;
}

async function loadVerifiedModel(dir: string): Promise<{ key: string; bytes?: Uint8Array }> {
  const key = await verifyModelChecksums(dir);
  if (loadedKeys.has(key)) return { key };
  const bytes = await readFile(path.join(dir, 'onnx', 'model_quantized.onnx'));
  const expected = LOCAL_MODEL_FILES.find((file) => file.relativePath === 'onnx/model_quantized.onnx')?.sha256;
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== expected) throw new Error('checksum mismatch for onnx/model_quantized.onnx');
  return { key, bytes: new Uint8Array(bytes) };
}

function canRepair(dir: string, options: LocalEmbedOptions): boolean {
  if (!options.downloadIfMissing || !options.dataDir) return false;
  if (resolveLocalModelId(options.modelId) !== LOCAL_MODEL_ID) return false;
  const root = path.join(options.dataDir, 'models');
  const relative = path.relative(root, dir);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function ensureVerified(dir: string, options: LocalEmbedOptions): Promise<void> {
  try {
    await verifyModelChecksums(dir);
  } catch (error) {
    if (!canRepair(dir, options) || !options.dataDir) throw error;
    options.log?.('embedding model checksum mismatch; downloading again');
    await downloadPinnedModel(path.join(options.dataDir, 'models'), {
      timeoutMs: options.downloadTimeoutMs,
      log: options.log,
    });
    await verifyModelChecksums(dir);
  }
}

/** True when the file is there and has this SHA-256. */
export async function fileMatches(file: string, sha256: string): Promise<boolean> {
  try {
    const bytes = await readFile(file);
    return createHash('sha256').update(bytes).digest('hex') === sha256;
  } catch {
    return false;
  }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface LockOwner {
  pid?: number;
  bootId?: string;
  hostId?: string;
  pidNs?: string;
  token?: string;
  startedAt?: number;
  heartbeatAt?: number;
  expiresAt?: number;
}

interface PartialWriter {
  hostKey: string | null;
  bootId: string;
  pidNs: string | null;
  pid: number;
}

let cachedPidNs: string | undefined;

function pidNamespace(): string {
  if (cachedPidNs !== undefined) return cachedPidNs;
  try {
    cachedPidNs = readlinkSync('/proc/self/ns/pid');
  } catch {
    cachedPidNs = '';
  }
  return cachedPidNs;
}

function pidNsDigits(ns: string): string {
  const match = ns.match(/(\d+)/);
  return match?.[1] ?? '0';
}

function hostKey(host: string): string {
  return createHash('sha256').update(host).digest('hex').slice(0, 16);
}

function machineBootId(): string {
  try {
    const raw = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').replace(/-/g, '').slice(0, 16).toLowerCase();
    if (/^[0-9a-f]{16}$/.test(raw)) return raw;
  } catch {
    // Fall back to a process id only when the kernel boot id is unreadable.
  }
  return randomBytes(8).toString('hex');
}

function sameMachine(parsed: LockOwner): boolean {
  return typeof parsed.hostId !== 'string' || parsed.hostId.length === 0 || parsed.hostId === HOST_ID;
}

function samePidNamespace(parsed: LockOwner): boolean {
  const local = pidNamespace();
  if (!local) return true;
  if (typeof parsed.pidNs !== 'string' || parsed.pidNs.length === 0) return true;
  return parsed.pidNs === local;
}

function lockGeneration(parsed: LockOwner | null): string {
  if (!parsed) return 'missing';
  if (typeof parsed.token === 'string' && parsed.token.length > 0) return `token:${parsed.token}`;
  return [
    'legacy',
    parsed.pid ?? '',
    parsed.bootId ?? '',
    parsed.hostId ?? '',
    parsed.pidNs ?? '',
    parsed.heartbeatAt ?? '',
    parsed.startedAt ?? '',
  ].join(':');
}

function retryableLockError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTEMPTY';
}

async function readOwner(lockDir: string): Promise<LockOwner | null> {
  try {
    return JSON.parse(await readFile(path.join(lockDir, 'owner.json'), 'utf8')) as LockOwner;
  } catch {
    return null;
  }
}

async function lockIsStale(lock: string, now: number): Promise<boolean> {
  const ownerPath = path.join(lock, 'owner.json');
  try {
    const parsed = JSON.parse(await readFile(ownerPath, 'utf8')) as LockOwner;
    const local = sameMachine(parsed) && samePidNamespace(parsed);
    if (local && typeof parsed.pid === 'number' && !pidAlive(parsed.pid)) return true;
    if (local && parsed.pid === process.pid && parsed.bootId && parsed.bootId !== BOOT_ID) return true;
    const heartbeat = typeof parsed.heartbeatAt === 'number'
      ? parsed.heartbeatAt
      : (typeof parsed.startedAt === 'number' ? parsed.startedAt : 0);
    if (now - heartbeat > HEARTBEAT_STALE_MS) return true;
    if (typeof parsed.expiresAt === 'number' && now > parsed.expiresAt) return true;
    return false;
  } catch {
    try {
      const info = await stat(ownerPath);
      return now - info.mtimeMs > HEARTBEAT_STALE_MS;
    } catch {
      try {
        const info = await stat(lock);
        return now - info.mtimeMs > HEARTBEAT_STALE_MS;
      } catch {
        return false;
      }
    }
  }
}

function partialBelongsTo(writer: PartialWriter, owner: LockOwner): boolean {
  if (typeof owner.pid !== 'number' || writer.pid !== owner.pid) return false;
  if (typeof owner.bootId !== 'string' || owner.bootId.length === 0 || writer.bootId !== owner.bootId.toLowerCase()) return false;
  if (typeof owner.hostId !== 'string' || owner.hostId.length === 0 || writer.hostKey !== hostKey(owner.hostId)) return false;
  if (typeof owner.pidNs !== 'string' || owner.pidNs.length === 0 || writer.pidNs !== pidNsDigits(owner.pidNs)) return false;
  return true;
}

function parsePartial(name: string): PartialWriter | null {
  const match = path.basename(String(name)).match(
    /(?:\.h([0-9a-f]{16}))?\.b([0-9a-f]{16})(?:\.n(\d+))?\.(\d+)\.[0-9a-f]+\.partial$/i,
  );
  if (!match) return null;
  const pid = Number(match[4]);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return {
    hostKey: match[1] ?? null,
    bootId: (match[2] ?? '').toLowerCase(),
    pidNs: match[3] ?? null,
    pid,
  };
}

async function removePartialFiles(dir: string, now: number, retired?: LockOwner | null): Promise<void> {
  let names: string[] = [];
  try {
    names = await readdir(dir, { recursive: true });
  } catch {
    return;
  }
  const ownHost = hostKey(HOST_ID);
  const ownNs = pidNsDigits(pidNamespace());
  await Promise.all(names.map(async (name) => {
    if (!String(name).endsWith('.partial')) return;
    const file = path.join(dir, String(name));
    const writer = parsePartial(name);
    if (!writer) {
      await rm(file, { force: true });
      return;
    }
    let mtime = 0;
    try {
      mtime = (await stat(file)).mtimeMs;
    } catch {
      return;
    }
    const fresh = now - mtime <= HEARTBEAT_STALE_MS;
    if (retired && partialBelongsTo(writer, retired)) {
      await rm(file, { force: true });
      return;
    }
    if (writer.hostKey !== null && writer.hostKey !== ownHost) {
      if (!fresh) await rm(file, { force: true });
      return;
    }
    if (writer.bootId !== BOOT_ID) {
      await rm(file, { force: true });
      return;
    }
    if (writer.pidNs !== null && writer.pidNs !== ownNs) {
      if (!fresh) await rm(file, { force: true });
      return;
    }
    if (!pidAlive(writer.pid) || !fresh) await rm(file, { force: true });
  }));
}

interface LockHooks {
  beforeClaimRename?: () => Promise<void>;
  afterClaimRename?: () => Promise<void>;
  beforeLockPublish?: () => Promise<void>;
}

function lockHeld(current: LockOwner | null, token: string): boolean {
  return current !== null && current.token === token;
}

async function publishDirectory(dir: string, dest: string, payload: LockOwner, beforePublish?: () => Promise<void>): Promise<boolean> {
  try {
    await stat(dest);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const stage = path.join(dir, `${path.basename(dest)}.stage.${randomBytes(6).toString('hex')}`);
  await mkdir(stage);
  try {
    await writeFile(path.join(stage, 'owner.json'), JSON.stringify(payload));
    if (beforePublish) await beforePublish();
    try {
      await rename(stage, dest);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'ENOTEMPTY' || code === 'EISDIR') return false;
      throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function retireStaleDirectory(target: string, judged: string, nowMs: number): Promise<boolean> {
  const current = lockGeneration(await readOwner(target));
  if (current !== judged || !(await lockIsStale(target, nowMs))) return false;
  if (judged === 'missing') {
    try {
      await stat(target);
    } catch {
      return false;
    }
  }
  const again = lockGeneration(await readOwner(target));
  if (again !== judged || !(await lockIsStale(target, nowMs))) return false;
  const tomb = `${target}.${randomBytes(6).toString('hex')}.tomb`;
  try {
    await rename(target, tomb);
  } catch (error) {
    if (retryableLockError(error)) return false;
    throw error;
  }
  const moved = lockGeneration(await readOwner(tomb));
  if (moved !== judged || !(await lockIsStale(tomb, nowMs))) {
    try {
      await rename(tomb, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'ENOENT') throw error;
    }
    return false;
  }
  await rm(tomb, { recursive: true, force: true });
  return true;
}

async function acquireTakeover(
  dir: string,
  payload: LockOwner,
  nowMs: number,
): Promise<boolean> {
  const takeover = path.join(dir, '.download.takeover');
  if (await publishDirectory(dir, takeover, payload)) return true;
  const judged = lockGeneration(await readOwner(takeover));
  if (!(await lockIsStale(takeover, nowMs))) return false;
  if (!(await retireStaleDirectory(takeover, judged, nowMs))) return false;
  return publishDirectory(dir, takeover, payload);
}

async function releaseIfHeld(target: string, token: string): Promise<void> {
  try {
    const current = await readOwner(target);
    if (!lockHeld(current, token)) return;
    const tomb = `${target}.${randomBytes(6).toString('hex')}.tomb`;
    try {
      await rename(target, tomb);
    } catch (error) {
      if (retryableLockError(error)) return;
      throw error;
    }
    const moved = await readOwner(tomb);
    if (!lockHeld(moved, token)) {
      try {
        await rename(tomb, target);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'ENOENT') throw error;
      }
      return;
    }
    await rm(tomb, { recursive: true, force: true });
  } catch {
    // The directory was already removed or taken over.
  }
}

async function claimStaleLock(
  lock: string,
  dir: string,
  judged: string,
  now: () => number,
  hooks: LockHooks,
  takeoverOwner: LockOwner,
): Promise<boolean> {
  if (hooks.beforeClaimRename) await hooks.beforeClaimRename();
  const takeover = path.join(dir, '.download.takeover');
  if (!(await acquireTakeover(dir, takeoverOwner, now()))) return false;
  let stopped = false;
  const beat = setInterval(() => {
    void (async () => {
      if (stopped) return;
      try {
        const current = await readOwner(takeover);
        if (!lockHeld(current, takeoverOwner.token ?? '')) {
          stopped = true;
          clearInterval(beat);
          return;
        }
        await writeOwnerFile(path.join(takeover, 'owner.json'), { ...takeoverOwner, heartbeatAt: now() }, takeoverOwner.token);
      } catch {
        // Leave an unreadable takeover owner in place.
      }
    })();
  }, 1000);
  beat.unref();
  try {
    const current = lockGeneration(await readOwner(lock));
    if (current !== judged || !(await lockIsStale(lock, now()))) return false;
    if (!(await retireStaleDirectory(lock, judged, now()))) return false;
    if (hooks.afterClaimRename) await hooks.afterClaimRename();
    return true;
  } finally {
    stopped = true;
    clearInterval(beat);
    await releaseIfHeld(takeover, takeoverOwner.token ?? '');
  }
}

async function removeStaleLockDebris(dir: string, nowMs: number): Promise<void> {
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(names.map(async (name) => {
    if (!/^\.download\.(?:lock|takeover)\.stage\.[0-9a-f]+$/.test(String(name))
      && !/^\.download\.(?:lock|takeover)\.[0-9a-f]+\.tomb$/.test(String(name))
      && !/^\.download\.lock\.(?:[0-9a-f]+\.tomb|park\.[0-9a-f]+)$/.test(String(name))) return;
    const debris = path.join(dir, String(name));
    try {
      if (!(await lockIsStale(debris, nowMs))) return;
      await rm(debris, { recursive: true, force: true });
    } catch {
      // A racer removed the debris, or it is back in use.
    }
  }));
}

async function writeOwnerFile(ownerPath: string, payload: LockOwner, heldToken?: string): Promise<boolean> {
  const tmp = path.join(path.dirname(ownerPath), `.owner.${randomBytes(4).toString('hex')}.tmp`);
  try {
    await writeFile(tmp, JSON.stringify(payload));
    if (heldToken !== undefined) {
      const current = JSON.parse(await readFile(ownerPath, 'utf8')) as LockOwner;
      if (current.token !== heldToken) {
        await rm(tmp, { force: true });
        return false;
      }
    }
    await rename(tmp, ownerPath);
    return true;
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

async function withDownloadLock(
  dir: string,
  body: () => Promise<void>,
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  log: (line: string) => void = () => {},
  now: () => number = () => Date.now(),
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => {
    setTimeout(resolve, ms);
  }),
  hooks: LockHooks = {},
): Promise<void> {
  const lock = path.join(dir, '.download.lock');
  const deadline = now() + timeoutMs;
  const token = randomBytes(8).toString('hex');
  const startedAt = now();
  const expiresAt = startedAt + timeoutMs * LOCAL_MODEL_FILES.length;
  const ownerPath = path.join(lock, 'owner.json');
  const owner = (heartbeatAt: number): LockOwner => ({
    pid: process.pid,
    bootId: BOOT_ID,
    hostId: HOST_ID,
    pidNs: pidNamespace(),
    token,
    startedAt,
    heartbeatAt,
    expiresAt,
  });
  let announced = false;
  let publishedOnce = false;
  let retiredOwner: LockOwner | null = null;
  let recovered = false;
  for (;;) {
    if (now() > deadline) throw new Error('embedding model download lock timed out');
    if (publishedOnce && lockHeld(await readOwner(lock), token)) break;
    let published = false;
    try {
      published = await publishDirectory(dir, lock, owner(now()), hooks.beforeLockPublish);
    } catch (error) {
      if (!retryableLockError(error)) throw error;
      await sleep(25);
      continue;
    }
    if (published) {
      publishedOnce = true;
      const current = await readOwner(lock);
      if (lockHeld(current, token)) break;
      await sleep(25);
      continue;
    }
    try {
      await stat(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        await sleep(25);
        continue;
      }
      throw error;
    }
    const judgedAt = now();
    const judgedOwner = await readOwner(lock);
    const judged = lockGeneration(judgedOwner);
    if (!(await lockIsStale(lock, judgedAt))) {
      if (!announced) {
        log('embedding model download waiting for lock');
        announced = true;
      }
      await sleep(25);
      continue;
    }
    const takeoverToken = randomBytes(8).toString('hex');
    const takeoverOwner: LockOwner = { ...owner(judgedAt), token: takeoverToken };
    let claimed = false;
    try {
      claimed = await claimStaleLock(lock, dir, judged, now, hooks, takeoverOwner);
    } catch (claimError) {
      if (!retryableLockError(claimError)) throw claimError;
    }
    if (claimed) {
      retiredOwner = judgedOwner;
      if (!recovered) {
        log('embedding model download recovering a stale lock');
        recovered = true;
      }
    } else await sleep(25);
  }
  let stopped = false;
  const beat = setInterval(() => {
    void (async () => {
      if (stopped) return;
      try {
        const current = JSON.parse(await readFile(ownerPath, 'utf8')) as LockOwner;
        if (current.token !== token) {
          stopped = true;
          clearInterval(beat);
          return;
        }
        if (stopped) return;
        const held = await writeOwnerFile(ownerPath, owner(now()), token);
        if (!held) {
          stopped = true;
          clearInterval(beat);
        }
      } catch {
        // Leave an unreadable owner file in place. Rewriting it would replace another holder.
      }
    })();
  }, 1000);
  beat.unref();
  try {
    await removeStaleLockDebris(dir, now());
    await removePartialFiles(dir, now(), retiredOwner);
    await body();
  } finally {
    stopped = true;
    clearInterval(beat);
    await releaseIfHeld(lock, token);
  }
}

async function downloadVerifiedFile(
  url: string,
  dest: string,
  label: string,
  sha256: string,
  maxBytes: number,
  timeoutMs: number,
  what = 'embedding model',
): Promise<void> {
  const response = await fetchBounded(url, timeoutMs, what);
  if (!response.ok || !response.body) {
    throw new Error(`model download failed for ${label} (${response.status})`);
  }
  await mkdir(path.dirname(dest), { recursive: true });
  const partial = [
    dest,
    `h${hostKey(HOST_ID)}`,
    `b${BOOT_ID}`,
    `n${pidNsDigits(pidNamespace())}`,
    String(process.pid),
    `${randomBytes(4).toString('hex')}.partial`,
  ].join('.');
  const hash = createHash('sha256');
  const handle = await open(partial, 'w');
  let written = 0;
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      written += value.byteLength;
      if (written > maxBytes) {
        await reader.cancel();
        throw new Error(`${what} download exceeded the pinned size for ${label}`);
      }
      hash.update(value);
      await handle.write(value);
    }
  } catch (error) {
    await handle.close();
    await rm(partial, { force: true });
    throw error;
  }
  await handle.close();
  if (hash.digest('hex') !== sha256) {
    await rm(partial, { force: true });
    throw new Error(`checksum mismatch for ${label}`);
  }
  await rename(partial, dest);
}

async function fetchBounded(url: string, timeoutMs: number, what: string): Promise<Response> {
  const signal = AbortSignal.timeout(timeoutMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${what} download timeout after ${timeoutMs}ms`));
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

const loadedKeys = new Set<string>();
const waiters = new Map<number, {
  resolve: (value: InferenceResult) => void;
  reject: (error: Error) => void;
}>();
let nextInferenceId = 0;
let workerPromise: Promise<Worker> | undefined;
let workerModuleInUse: string | undefined;
let activeWorker: Worker | undefined;
let inferenceQueue: Promise<void> = Promise.resolve();

function defaultWorkerModule(): string {
  const here = fileURLToPath(import.meta.url);
  const sibling = path.join(path.dirname(here), 'embedding-worker.js');
  if (existsSync(sibling)) return sibling;
  const dist = path.resolve(path.dirname(here), '../../dist/services/embedding-worker.js');
  if (existsSync(dist)) return dist;
  throw new Error('embedding worker failed: module is missing');
}

function workerMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.startsWith('embedding worker failed') ? message : `embedding worker failed: ${message}`;
}

function failWaiters(error: Error, idleExit = false): void {
  const pending = [...waiters.values()];
  waiters.clear();
  workerPromise = undefined;
  workerModuleInUse = undefined;
  activeWorker = undefined;
  loadedKeys.clear();
  if (idleExit && pending.length === 0) return;
  for (const waiter of pending) waiter.reject(error);
}

function refreshIdle(worker: Worker): void {
  if (waiters.size === 0) worker.unref();
  else worker.ref();
}

async function dropWorker(): Promise<void> {
  const current = workerPromise;
  const worker = activeWorker;
  workerPromise = undefined;
  workerModuleInUse = undefined;
  activeWorker = undefined;
  loadedKeys.clear();
  try {
    if (worker) await worker.terminate();
    else if (current) await (await current).terminate();
  } catch {
    // The worker has already stopped.
  }
}

export async function disposeLocalEmbeddings(): Promise<void> {
  failWaiters(new Error('embedding worker failed: disposed'), true);
  await dropWorker();
}

function ensureWorker(modulePath: string, currentId?: number): Promise<Worker> {
  if (workerPromise && workerModuleInUse !== modulePath) {
    const previous = activeWorker;
    for (const [id, waiter] of [...waiters.entries()]) {
      if (id === currentId) continue;
      waiters.delete(id);
      waiter.reject(new Error('embedding worker failed: replaced'));
    }
    workerPromise = undefined;
    workerModuleInUse = undefined;
    activeWorker = undefined;
    loadedKeys.clear();
    if (previous) void previous.terminate();
  }
  if (!workerPromise) {
    workerModuleInUse = modulePath;
    const created = Promise.resolve().then(() => {
      let worker: Worker;
      try {
        worker = new Worker(modulePath, { execArgv: [] });
      } catch (error) {
        throw new Error(workerMessage(error));
      }
      activeWorker = worker;
      worker.on('message', (message: InferenceResult) => {
        const waiter = waiters.get(message.id);
        if (waiter) {
          waiters.delete(message.id);
          if (message.error) waiter.reject(new Error(workerMessage(message.error)));
          else waiter.resolve(message);
        }
        refreshIdle(worker);
      });
      worker.on('error', (error) => {
        if (activeWorker !== worker) return;
        failWaiters(new Error(workerMessage(error)));
      });
      worker.on('exit', (code) => {
        if (activeWorker !== worker) return;
        failWaiters(new Error(`embedding worker failed: exit ${code}`), code === 0);
      });
      refreshIdle(worker);
      return worker;
    });
    workerPromise = created.catch((error: unknown) => {
      workerPromise = undefined;
      workerModuleInUse = undefined;
      activeWorker = undefined;
      throw error instanceof Error ? error : new Error(workerMessage(error));
    });
  }
  return workerPromise;
}

interface InferRequest {
  task: 'tiny' | 'e5' | 'ping';
  modelPath: string;
  modelKey?: string;
  modelBytes?: Uint8Array;
  ids: number[];
  workerModule?: string;
  timeoutMs?: number;
}

function infer(message: InferRequest): Promise<InferenceResult> {
  const modulePath = message.workerModule ?? defaultWorkerModule();
  const timeoutMs = message.timeoutMs ?? DEFAULT_INFERENCE_TIMEOUT_MS;
  const id = nextInferenceId;
  nextInferenceId += 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<InferenceResult>((resolve, reject) => {
    waiters.set(id, {
      resolve: (value) => {
        if (timer) clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        if (timer) clearTimeout(timer);
        reject(error);
      },
    });
  });
  const bytes = message.modelBytes;
  const run = async () => {
    try {
      const worker = await ensureWorker(modulePath, id);
      worker.ref();
      timer = setTimeout(() => {
        const waiter = waiters.get(id);
        if (!waiter) return;
        waiters.delete(id);
        waiter.reject(new Error(`embedding inference timed out after ${timeoutMs}ms`));
        void dropWorker();
      }, timeoutMs);
      timer.unref();
      const transfer = bytes ? [bytes.buffer as ArrayBuffer] : [];
      worker.postMessage({
        id,
        task: message.task,
        modelPath: message.modelPath,
        modelKey: message.modelKey,
        modelBytes: bytes,
        ids: message.ids,
      }, transfer);
    } catch (error) {
      const waiter = waiters.get(id);
      if (waiter) {
        waiters.delete(id);
        waiter.reject(error instanceof Error ? error : new Error(workerMessage(error)));
      }
    }
    const result = await pending;
    if (message.modelKey && bytes) loadedKeys.add(message.modelKey);
    return result;
  };
  const job = inferenceQueue.then(run, run);
  inferenceQueue = job.then(() => undefined, () => undefined);
  return job;
}

async function pingWorker(options: LocalEmbedOptions): Promise<void> {
  await infer({
    task: 'ping',
    modelPath: '',
    ids: [],
    workerModule: options.workerModule,
    timeoutMs: options.inferenceTimeoutMs,
  });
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
  options: LocalEmbedOptions,
): Promise<number[][]> {
  const vectors: number[][] = [];
  for (const text of texts) {
    const tokens = tinyTokenIds(text, kind);
    const result = await infer({
      task: 'tiny',
      modelPath: path.join(dir, 'model.onnx'),
      ids: tokens,
      workerModule: options.workerModule,
      timeoutMs: options.inferenceTimeoutMs,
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

/**
 * The vocabulary of a Unigram model as a trie in three flat arrays. The
 * children of a node lie next to each other, ordered by code point. It
 * finds the same tokens as the trie of maps and needs about a tenth of its
 * memory; the pair encoder uses it so that a second vocabulary in the
 * process stays small.
 */
class CompactTrie {
  /** Code point on the edge into a node. */
  private readonly label: Int32Array;
  /** Token id of a node, or -1. */
  private readonly ids: Int32Array;
  /** The children of node n are the nodes first[n] to first[n + 1] - 1. */
  private readonly first: Int32Array;

  /** `skip` holds ids that no text can produce. */
  constructor(vocab: readonly (readonly [string, number])[], skip: ReadonlySet<number> = new Set()) {
    const entries: { points: number[]; id: number }[] = [];
    for (let index = 0; index < vocab.length; index += 1) {
      const piece = vocab[index];
      if (!piece || skip.has(index)) continue;
      entries.push({ points: Array.from(piece[0], (ch) => ch.codePointAt(0) ?? 0), id: index });
    }
    entries.sort((left, right) => {
      const shared = Math.min(left.points.length, right.points.length);
      for (let at = 0; at < shared; at += 1) {
        const diff = (left.points[at] ?? 0) - (right.points[at] ?? 0);
        if (diff !== 0) return diff;
      }
      return left.points.length - right.points.length || left.id - right.id;
    });
    // First pass: nodes in the order of the sorted tokens, every node linked
    // to its first child and its next sibling. Sorted input appends siblings
    // in the order of their code points.
    let capacity = 1024;
    let label: Int32Array = new Int32Array(capacity);
    let ids: Int32Array = new Int32Array(capacity).fill(-1);
    let firstChild: Int32Array = new Int32Array(capacity).fill(-1);
    let lastChild: Int32Array = new Int32Array(capacity).fill(-1);
    let sibling: Int32Array = new Int32Array(capacity).fill(-1);
    let count = 1;
    const grow = (): void => {
      const widen = (from: Int32Array, fill: number): Int32Array => {
        const to = new Int32Array(capacity * 2).fill(fill);
        to.set(from);
        return to;
      };
      label = widen(label, 0);
      ids = widen(ids, -1);
      firstChild = widen(firstChild, -1);
      lastChild = widen(lastChild, -1);
      sibling = widen(sibling, -1);
      capacity *= 2;
    };
    for (const { points, id } of entries) {
      let node = 0;
      for (const point of points) {
        const last = lastChild[node] ?? -1;
        if (last >= 0 && label[last] === point) {
          node = last;
          continue;
        }
        if (count === capacity) grow();
        const created = count;
        count += 1;
        label[created] = point;
        if (last >= 0) sibling[last] = created;
        else firstChild[node] = created;
        lastChild[node] = created;
        node = created;
      }
      // A token that occurs twice keeps its last id, as in the trie of maps.
      ids[node] = id;
    }
    // Second pass: number the nodes level by level, so that siblings are neighbours.
    const order = new Int32Array(count);
    this.label = new Int32Array(count);
    this.ids = new Int32Array(count).fill(-1);
    this.first = new Int32Array(count + 1);
    let next = 1;
    for (let at = 0; at < count; at += 1) {
      const old = order[at] ?? 0;
      this.label[at] = label[old] ?? 0;
      this.ids[at] = ids[old] ?? -1;
      this.first[at] = next;
      for (let child = firstChild[old] ?? -1; child >= 0; child = sibling[child] ?? -1) {
        order[next] = child;
        next += 1;
      }
    }
    this.first[count] = next;
  }

  /** The child of a node for a code point, or -1. */
  child(node: number, point: number): number {
    let low = this.first[node] ?? 0;
    let high = (this.first[node + 1] ?? 0) - 1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const value = this.label[middle] ?? 0;
      if (value === point) return middle;
      if (value < point) low = middle + 1;
      else high = middle - 1;
    }
    return -1;
  }

  id(node: number): number {
    return this.ids[node] ?? -1;
  }
}

class UnigramEncoder {
  private readonly root: TrieNode = { children: new Map(), id: -1 };
  private readonly compact: CompactTrie | undefined;
  private readonly scores: Float64Array;
  private readonly unkScore: number;
  private maxTokenLength = 1;
  /** Replaced when the tokenizer file has a precompiled normalizer. */
  prepare: (text: string) => string = (text) => text;

  /**
   * `pairSpecials` selects the compact trie of the pair encoder and names
   * the ids of the special tokens, which it leaves out of the trie.
   */
  constructor(vocab: readonly (readonly [string, number])[], pairSpecials?: ReadonlySet<number>) {
    this.scores = new Float64Array(vocab.length);
    this.compact = pairSpecials ? new CompactTrie(vocab, pairSpecials) : undefined;
    let min = Infinity;
    for (let index = 0; index < vocab.length; index += 1) {
      const piece = vocab[index];
      if (!piece) continue;
      const [token, score] = piece;
      this.scores[index] = score;
      if (index !== UNK_ID && score < min) min = score;
      const chars = Array.from(token);
      if (chars.length > this.maxTokenLength) this.maxTokenLength = chars.length;
      if (this.compact) continue;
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
    const fused = this.segment(Array.from(metaspace(this.prepare(text))));
    const room = MAX_TOKENS - 2;
    const trimmed = fused.length > room ? fused.slice(0, room) : fused;
    return [CLS_ID, ...trimmed, SEP_ID];
  }

  /**
   * Token ids of a text, word by word and without special tokens: the text
   * is split at whitespace and every word starts with the word marker.
   */
  words(text: string): number[] {
    const ids: number[] = [];
    for (const word of this.prepare(text).split(UNICODE_WHITESPACE)) {
      if (word === '') continue;
      for (const id of this.segment(Array.from(metaspace(word)))) ids.push(id);
    }
    return ids;
  }

  /** Best segmentation of the characters; unknown pieces next to each other count once. */
  private segment(chars: string[]): number[] {
    const length = chars.length;
    const bestScore = new Float64Array(length + 1);
    const bestId = new Int32Array(length + 1);
    const bestLen = new Int32Array(length + 1);
    bestScore.fill(Number.NEGATIVE_INFINITY);
    bestScore[0] = 0;
    for (let pos = 0; pos < length; pos += 1) {
      if (bestScore[pos] === Number.NEGATIVE_INFINITY) continue;
      let node = this.root;
      let compactNode = 0;
      let hasSingle = false;
      const limit = Math.min(this.maxTokenLength, length - pos);
      for (let size = 1; size <= limit; size += 1) {
        const ch = chars[pos + size - 1];
        if (ch === undefined) break;
        let id: number;
        if (this.compact) {
          compactNode = this.compact.child(compactNode, ch.codePointAt(0) ?? 0);
          if (compactNode < 0) break;
          id = this.compact.id(compactNode);
        } else {
          const next = node.children.get(ch);
          if (!next) break;
          node = next;
          id = node.id;
        }
        if (id < 0) continue;
        const score = (bestScore[pos] ?? 0) + (this.scores[id] ?? this.unkScore);
        const end = pos + size;
        if (score > (bestScore[end] ?? Number.NEGATIVE_INFINITY)) {
          bestScore[end] = score;
          bestId[end] = id;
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
    const fused: number[] = [];
    for (const id of content) {
      if (id === UNK_ID && fused[fused.length - 1] === UNK_ID) continue;
      fused.push(id);
    }
    return fused;
  }
}

/** The characters with the Unicode property White_Space. */
const UNICODE_WHITESPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/;

/**
 * SentencePiece precompiled charsmap. Graphemes shorter than 6 bytes are
 * rewritten as a whole; longer graphemes are rewritten one code point at a
 * time. That is what keeps conjoining Hangul jamo apart.
 */
class PrecompiledNormalizer {
  private readonly trie: Uint32Array;
  private readonly normalized: Buffer;

  constructor(base64: string) {
    const bytes = Buffer.from(base64, 'base64');
    const trieBytes = bytes.readUInt32LE(0);
    const units = trieBytes / 4;
    this.trie = new Uint32Array(units);
    let offset = 4;
    for (let index = 0; index < units; index += 1) {
      this.trie[index] = bytes.readUInt32LE(offset);
      offset += 4;
    }
    this.normalized = bytes.subarray(offset);
  }

  normalize(original: string): string {
    let out = '';
    for (const { segment } of GRAPHEMES.segment(original)) {
      if (Buffer.byteLength(segment) < 6) {
        const mapped = this.transform(segment);
        if (mapped !== undefined) {
          out += mapped;
          continue;
        }
      }
      for (const ch of Array.from(segment)) {
        const mapped = this.transform(ch);
        out += mapped === undefined ? ch : mapped;
      }
    }
    return out.replace(/ {2,}/g, ' ');
  }

  private transform(chunk: string): string | undefined {
    const key = Buffer.from(chunk);
    let nodePos = 0;
    let unit = this.trie[nodePos] ?? 0;
    nodePos = xor(nodePos, unitOffset(unit));
    const values: number[] = [];
    for (const byte of key) {
      if (byte === 0) break;
      nodePos = xor(nodePos, byte);
      unit = this.trie[nodePos] ?? 0;
      if (unitLabel(unit) !== byte) break;
      nodePos = xor(nodePos, unitOffset(unit));
      if (hasLeaf(unit)) values.push(unitValue(this.trie[nodePos] ?? 0));
    }
    const index = values[0];
    if (index === undefined) return undefined;
    let end = index;
    while (end < this.normalized.length && this.normalized[end] !== 0) end += 1;
    return this.normalized.subarray(index, end).toString('utf8');
  }
}

const GRAPHEMES = new Intl.Segmenter('und', { granularity: 'grapheme' });

function xor(left: number, right: number): number {
  return (left ^ right) >>> 0;
}

function hasLeaf(unit: number): boolean {
  return ((unit >>> 8) & 1) === 1;
}

function unitValue(unit: number): number {
  return unit & 0x7fffffff;
}

function unitLabel(unit: number): number {
  return (unit & 0x800000ff) >>> 0;
}

function unitOffset(unit: number): number {
  const shift = (unit & 512) >>> 6;
  return ((unit >>> 10) << shift) >>> 0;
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
  const created = readFile(tokenizerPath, 'utf8').then((raw) => parseUnigramEncoder(raw, tokenizerPath));
  encoders.set(tokenizerPath, created);
  return created;
}

function parseUnigramEncoder(raw: string, source: string, pair = false): UnigramEncoder {
  const parsed = JSON.parse(raw) as {
    model?: { vocab?: [string, number][] };
    added_tokens?: { id?: number; special?: boolean }[];
    normalizer?: {
      type?: string;
      precompiled_charsmap?: string;
      normalizers?: { type?: string; precompiled_charsmap?: string }[];
    };
  };
  const vocab = parsed.model?.vocab;
  if (!vocab || vocab.length === 0) throw new Error(`tokenizer vocab is missing at ${source}`);
  const steps = parsed.normalizer?.normalizers ?? (parsed.normalizer ? [parsed.normalizer] : []);
  const blob = steps.find((step) => step.type === 'Precompiled')?.precompiled_charsmap;
  let specials: Set<number> | undefined;
  if (pair) {
    specials = new Set([CLS_ID, 1, SEP_ID, UNK_ID]);
    for (const token of parsed.added_tokens ?? []) {
      if (token.special !== false && typeof token.id === 'number') specials.add(token.id);
    }
  }
  const encoder = new UnigramEncoder(vocab, specials);
  if (blob) {
    const normalizer = new PrecompiledNormalizer(blob);
    encoder.prepare = (text) => normalizer.normalize(text);
  }
  return encoder;
}

async function embedE5(
  dir: string,
  texts: string[],
  kind: 'query' | 'passage',
  options: LocalEmbedOptions,
): Promise<number[][]> {
  const encoder = await encoderFor(path.join(dir, 'tokenizer.json'));
  const modelPath = path.join(dir, 'onnx', 'model_quantized.onnx');
  const loaded = await loadVerifiedModel(dir);
  const vectors: number[][] = [];
  for (const text of texts) {
    const ids = encoder.encode(`${kind}: ${text}`);
    const result = await infer({
      task: 'e5',
      modelPath,
      modelKey: loaded.key,
      modelBytes: vectors.length === 0 ? loaded.bytes : undefined,
      ids,
      workerModule: options.workerModule,
      timeoutMs: options.inferenceTimeoutMs,
    });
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
