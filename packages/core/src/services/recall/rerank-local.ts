/**
 * Local rerank provider: a cross-encoder that runs in the server process.
 *
 * The provider scores the candidates of the rerank stage with a pinned
 * cross-encoder on the CPU. The runtime is onnxruntime-node, in one worker
 * thread that is started on the first call. Nothing here touches how
 * embeddings are computed.
 *
 * Model files are not part of the image. They live in
 * `<dataDir>/models/<model id>/`, are loaded from the publisher when they
 * are missing, and are used only after every file matched its SHA-256. A
 * file that does not match is deleted. An offline host places the files by
 * hand.
 *
 * A call that cannot be answered returns `null`, and the search keeps the
 * order it had: while the files are missing, when the checksum of a file is
 * wrong, when the worker fails, and after LOCAL_RERANK_TIMEOUT_MS.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  downloadPinnedFiles,
  redactSecrets,
  unigramPairEncoder,
  type PairEncoding,
  type PinnedFile,
} from '../embedding-local.js';
import type { RerankProvider } from './rerank-stage.js';
import type { RerankWorkerReply, RerankWorkerRequest } from './rerank-worker.js';
import { WordPieceEncoder } from './wordpiece.js';

/** Tokens of one pair at most. The query is kept, the candidate is cut. */
export const LOCAL_RERANK_MAX_TOKENS = 96;
/**
 * Pairs of one inference at most. A search scores its pool in one batch.
 * 64 covers the pool maximum.
 */
export const LOCAL_RERANK_BATCH = 64;
/** A call that takes longer returns `null`. */
export const LOCAL_RERANK_TIMEOUT_MS = 3000;
/** The session is released after this time without a call. */
export const LOCAL_RERANK_IDLE_MS = 600_000;
/** Threads of the session at most; never more than the number of cores. */
export const LOCAL_RERANK_MAX_THREADS = 4;
/** The shortest time a file may take to download. */
const DOWNLOAD_MS = 300_000;
/** The slowest line a download is planned for. */
const DOWNLOAD_BYTES_PER_SECOND = 400_000;
/** After a failed download or a failed load, the next try waits this long. */
const RETRY_MS = 60_000;
/** A worker that takes longer for one request counts as failed. */
const WORKER_CALL_MS = 60_000;
/** Longest time `close()` waits for the session to be released. */
const CLOSE_MS = 5_000;
/** A log line that repeats is written again after this time. */
const RELOG_MS = 3_600_000;

export interface LocalRerankModel {
  id: string;
  revision: string;
  license: string;
  /** `en` scores English text only. */
  language: 'en' | 'multilingual';
  tokenizer: 'wordpiece' | 'unigram';
  /** Relative path of the model file among `files`. */
  modelFile: string;
  padId: number;
  files: readonly PinnedFile[];
}

/**
 * The pinned models. The first one is the default.
 *
 * Both models ship as the publisher's int8 file `onnx/model_quint8_avx2.onnx`.
 * The rerank worker refuses AMX tile permission before the runtime loads, so
 * the scores stay the same from call to call on a virtual machine that does
 * not keep AMX registers.
 *
 * The multilingual file has 471 MB. With it the reranker adds about 760 MB
 * of resident memory and the server process reaches about 1.9 GiB, above
 * the 300 MB and 1.5 GiB of the brief, and a rerank takes about twice as
 * long as with the English model. The maintainer accepted these numbers for
 * this model, which an operator selects on purpose. The limits of the brief
 * hold for the English default.
 */
export const LOCAL_RERANK_MODELS: readonly LocalRerankModel[] = [
  {
    id: 'cross-encoder/ms-marco-MiniLM-L6-v2',
    revision: '233902d25c440f23af6f7d6e94d2946bac0bee0a',
    license: 'Apache-2.0',
    language: 'en',
    tokenizer: 'wordpiece',
    modelFile: 'onnx/model_quint8_avx2.onnx',
    padId: 0,
    files: [
      { relativePath: 'tokenizer.json', sha256: 'd241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66', bytes: 711396 },
      { relativePath: 'onnx/model_quint8_avx2.onnx', sha256: 'c80a8b34256ea453093d612e3ac48d3d965a0c0a48c7906709af8b8e28461bf9', bytes: 23200716 },
    ],
  },
  {
    id: 'cross-encoder/mmarco-mMiniLMv2-L12-H384-v1',
    revision: '1427fd652930e4ba29e8149678df786c240d8825',
    license: 'Apache-2.0',
    language: 'multilingual',
    tokenizer: 'unigram',
    modelFile: 'onnx/model_quint8_avx2.onnx',
    padId: 1,
    files: [
      { relativePath: 'tokenizer.json', sha256: '62c24cdc13d4c9952d63718d6c9fa4c287974249e16b7ade6d5a85e7bbb75626', bytes: 17082660 },
      { relativePath: 'onnx/model_quint8_avx2.onnx', sha256: '6c2513767fb63d008a4377bef7a7a3555433d9436342bb53e35a3a72ffc52d4b', bytes: 118620016 },
    ],
  },
];

export const LOCAL_RERANK_DEFAULT_MODEL = 'cross-encoder/ms-marco-MiniLM-L6-v2';

/** Characters of a passage the local reranker tokenizes. The cut keeps a surrogate pair whole. */
export const LOCAL_RERANK_PASSAGE_CHARS = 600;

/** Prefix of a passage, without splitting a surrogate pair. */
export function passagePrefix(text: string, maxChars = LOCAL_RERANK_PASSAGE_CHARS): string {
  if (text.length <= maxChars) return text;
  const last = text.charCodeAt(maxChars - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splitsPair ? maxChars - 1 : maxChars);
}

/** Path of the AMX deny library. Tests load the TypeScript source; the worker loads the build. */
export function denyAmxLibraryPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, '..', '..', 'native', 'deny-amx.node'),
    path.join(here, '..', '..', '..', 'dist', 'native', 'deny-amx.node'),
  ];
  return candidates.find((file) => existsSync(file)) ?? candidates[0]!;
}

/**
 * The model of the table for a name: its id or the part of the id after the
 * slash. Without a name it is the default model. An unknown name has none.
 */
export function resolveLocalRerankModel(name?: string): LocalRerankModel | undefined {
  const wanted = name?.trim() || LOCAL_RERANK_DEFAULT_MODEL;
  return LOCAL_RERANK_MODELS.find((model) => model.id === wanted || model.id.split('/')[1] === wanted);
}

/** Scores one batch of pairs. A test passes one in place of the worker. */
export type LocalRerankScorer = (batch: PairEncoding[]) => Promise<number[]>;

export interface LocalRerankOptions {
  /** Data directory. The model files live in `<dataDir>/models/<model id>/`. */
  dataDir: string;
  /** A model of LOCAL_RERANK_MODELS, by id or short name. Default: LOCAL_RERANK_DEFAULT_MODEL. */
  model?: string;
  /** Load missing files from the publisher. Default: true. */
  download?: boolean;
  downloadTimeoutMs?: number;
  /** Default: LOCAL_RERANK_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Default: LOCAL_RERANK_IDLE_MS. */
  idleMs?: number;
  /** Test clock. Production uses the wall clock. */
  now?: () => number;
  /** Test hook. Production scores in the worker. */
  scorer?: LocalRerankScorer;
  log?: (line: string) => void;
}

export interface LocalRerankStats {
  /** The files were checked and the tokenizer is built. */
  ready: boolean;
  sessionLoaded: boolean;
  sessionsCreated: number;
  /** The AMX deny library is present, so int8 scores can stay stable. */
  amxDenied: boolean;
}

interface Activity {
  providers: number;
  fileChecks: number;
  workerStarts: number;
  sessionsCreated: number;
}

const activity: Activity = { providers: 0, fileChecks: 0, workerStarts: 0, sessionsCreated: 0 };

/**
 * What the local providers of this process have done so far: providers
 * created, checks of the model files, worker threads started and sessions
 * created. All zero in a process that never selected the local provider.
 */
export function localRerankActivity(): Readonly<Activity> {
  return { ...activity };
}

interface PairEncoder {
  tokens(text: string): number[];
  pair(query: readonly number[], text: readonly number[], maxTokens: number): PairEncoding;
}

/**
 * Token ids of one pair as the provider sends them to the model. `root` is
 * the directory that holds `<model id>/tokenizer.json`. Used by the golden tests.
 */
export async function encodeRerankPair(
  root: string,
  model: string | undefined,
  query: string,
  text: string,
): Promise<PairEncoding> {
  const entry = resolveLocalRerankModel(model);
  if (!entry) throw new Error('rerank model is not in the table');
  const encoder = buildEncoder(entry, await readFile(path.join(root, entry.id, 'tokenizer.json'), 'utf8'));
  return encoder.pair(encoder.tokens(query), encoder.tokens(text), LOCAL_RERANK_MAX_TOKENS);
}

function buildEncoder(model: LocalRerankModel, tokenizerJson: string): PairEncoder {
  return model.tokenizer === 'wordpiece' ? new WordPieceEncoder(tokenizerJson) : unigramPairEncoder(tokenizerJson);
}

/**
 * The time one file of a model may take to download: 300 seconds, and more
 * for a file that a line with DOWNLOAD_BYTES_PER_SECOND cannot load in that
 * time. The multilingual model file gets about 20 minutes.
 */
export function localRerankDownloadTimeoutMs(model: LocalRerankModel): number {
  const largest = Math.max(...model.files.map((file) => file.bytes));
  return Math.max(DOWNLOAD_MS, Math.ceil(largest / DOWNLOAD_BYTES_PER_SECOND) * 1000);
}

/** Download the pinned files of a rerank model into `root/<model id>`. */
export async function downloadRerankModel(
  root: string,
  model?: string,
  options: { timeoutMs?: number; log?: (line: string) => void } = {},
): Promise<void> {
  const entry = resolveLocalRerankModel(model);
  if (!entry) throw new Error('rerank model is not in the table');
  await downloadPinnedFiles(
    root,
    entry,
    { ...options, timeoutMs: options.timeoutMs ?? localRerankDownloadTimeoutMs(entry) },
    'rerank model',
  );
}

/**
 * The worker thread of this process. It is never terminated: the native
 * runtime can be loaded once per process, so a worker that has loaded it
 * stays for the next session. It does not keep the process alive.
 */
interface WorkerState {
  worker: Worker;
  pending: Map<
    number,
    {
      resolve: (reply: RerankWorkerReply) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >;
}
let workerState: WorkerState | undefined;
let workerFailure: Error | undefined;
let nextRequestId = 0;
let nextProviderId = 0;

function workerModule(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sibling = path.join(here, 'rerank-worker.js');
  if (existsSync(sibling)) return sibling;
  const dist = path.resolve(here, '../../../dist/services/recall/rerank-worker.js');
  if (existsSync(dist)) return dist;
  throw new Error('rerank worker failed: module is missing');
}

function failWorker(state: WorkerState, error: Error): void {
  if (workerState !== state) return;
  workerState = undefined;
  workerFailure = error;
  for (const waiter of state.pending.values()) waiter.reject(error);
  state.pending.clear();
  state.worker.unref();
}

function ensureWorker(): WorkerState {
  if (workerState) return workerState;
  // The runtime cannot be loaded a second time in this process.
  if (workerFailure) throw workerFailure;
  const worker = new Worker(workerModule(), { execArgv: [] });
  const state: WorkerState = { worker, pending: new Map() };
  activity.workerStarts += 1;
  worker.on('message', (reply: RerankWorkerReply) => {
    const waiter = state.pending.get(reply.id);
    if (!waiter) return;
    settle(state, reply.id);
    if (reply.error) waiter.reject(new Error(`rerank worker failed: ${reply.error}`));
    else waiter.resolve(reply);
  });
  worker.on('error', (error) => {
    failWorker(state, new Error(`rerank worker failed: ${error instanceof Error ? error.message : String(error)}`));
  });
  worker.on('exit', (code) => {
    failWorker(state, new Error(`rerank worker failed: exit ${code}`));
  });
  worker.unref();
  workerState = state;
  return state;
}

type WorkerCall =
  | { type: 'load'; key: string; modelPath: string; threads: number; padId: number }
  | { type: 'score'; key: string; rows: PairEncoding[] }
  | { type: 'release'; key: string };

function settle(state: WorkerState, id: number): void {
  const waiter = state.pending.get(id);
  if (!waiter) return;
  clearTimeout(waiter.timer);
  state.pending.delete(id);
  if (state.pending.size === 0) state.worker.unref();
}

/**
 * One request to the worker. A worker that does not answer within
 * WORKER_CALL_MS counts as failed: the calls that wait for it end, and the
 * process can shut down.
 */
function callWorker(call: WorkerCall): Promise<RerankWorkerReply> {
  const state = ensureWorker();
  const id = (nextRequestId += 1);
  return new Promise<RerankWorkerReply>((resolve, reject) => {
    const timer = setTimeout(() => {
      failWorker(state, new Error('rerank worker failed: no answer in time'));
    }, WORKER_CALL_MS);
    timer.unref();
    state.pending.set(id, { resolve, reject, timer });
    state.worker.ref();
    const request: RerankWorkerRequest = { ...call, id };
    state.worker.postMessage(request);
  });
}

export class LocalRerankProvider implements RerankProvider {
  readonly name = 'local';
  readonly timeoutMs: number;
  readonly model: LocalRerankModel;
  private readonly dir: string;
  private readonly root: string;
  private readonly download: boolean;
  private readonly downloadTimeoutMs: number | undefined;
  private readonly idleMs: number;
  private readonly now: () => number;
  private readonly scorer: LocalRerankScorer | undefined;
  private readonly log: (line: string) => void;
  private readonly key: string;
  private readonly logged = new Map<string, number>();
  private readonly calls = new Set<{ cancelled: boolean }>();
  private encoder: PairEncoder | undefined;
  private sessionLoaded = false;
  private sessionsCreated = 0;
  private loading: Promise<boolean> | undefined;
  private downloading: Promise<boolean> | undefined;
  private downloadFailedAt: number | undefined;
  private loadFailedAt: number | undefined;
  private tail: Promise<void> = Promise.resolve();
  private active = 0;
  private lastUsed: number;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: LocalRerankOptions) {
    const model = resolveLocalRerankModel(options.model);
    if (!model) throw new Error('rerank model is not in the table');
    this.model = model;
    this.root = path.join(options.dataDir, 'models');
    this.dir = path.join(this.root, model.id);
    this.download = options.download !== false;
    this.downloadTimeoutMs = options.downloadTimeoutMs;
    const timeoutMs = options.timeoutMs;
    this.timeoutMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : LOCAL_RERANK_TIMEOUT_MS;
    this.idleMs = options.idleMs ?? LOCAL_RERANK_IDLE_MS;
    this.now = options.now ?? (() => Date.now());
    this.scorer = options.scorer;
    this.log = options.log ?? ((line: string) => {
      console.log(line);
    });
    this.lastUsed = this.now();
    this.key = `${model.id}#${(nextProviderId += 1)}`;
    activity.providers += 1;
  }

  isEnabled(): boolean {
    return true;
  }

  stats(): LocalRerankStats {
    return {
      ready: this.encoder !== undefined,
      sessionLoaded: this.sessionLoaded,
      sessionsCreated: this.sessionsCreated,
      amxDenied: existsSync(denyAmxLibraryPath()),
    };
  }

  /**
   * Makes the model usable ahead of the first search: checks the files and
   * loads the missing ones when downloads are allowed. True when every file
   * is there and matches. Never throws.
   */
  async prepare(): Promise<boolean> {
    try {
      if (await this.filesMatch()) {
        this.loadFailedAt = undefined;
        return true;
      }
      if (!this.download) return false;
      return await this.fetchFiles();
    } catch (error) {
      this.logOnce(`rerank model check failed: ${describe(error)}`);
      return false;
    }
  }

  /** One raw model score per text, aligned by index, or `null`. Never throws. */
  async rerank(query: string, texts: string[]): Promise<number[] | null> {
    if (texts.length === 0) return null;
    const call = { cancelled: false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        call.cancelled = true;
        resolve(null);
      }, this.timeoutMs);
    });
    this.active += 1;
    this.calls.add(call);
    const work = this.score(query, texts, call)
      .catch((error: unknown) => {
        this.logOnce(`rerank failed: ${describe(error)}`);
        return null;
      })
      .finally(() => {
        this.calls.delete(call);
        this.active -= 1;
        this.lastUsed = this.now();
        this.armIdle();
      });
    try {
      return await Promise.race([work, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Releases the session when no call came for the idle time. The next call creates it again. */
  async releaseIdle(): Promise<void> {
    if (!this.sessionLoaded || this.active > 0) return;
    if (this.now() - this.lastUsed < this.idleMs) return;
    await this.enqueue(() => this.release());
  }

  /**
   * Releases the session now. Calls that are under way end without scores
   * after their current batch. The next call creates the session again.
   * Returns after CLOSE_MS at the latest, so that a shutdown never waits for
   * the model.
   */
  async close(): Promise<void> {
    clearTimeout(this.idleTimer);
    for (const call of this.calls) call.cancelled = true;
    const released = (async () => {
      // A session that is being created would outlive a release that ran before it.
      await this.loading?.catch(() => false);
      await this.enqueue(() => this.release());
      clearTimeout(this.idleTimer);
    })().catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_MS);
    });
    try {
      await Promise.race([released, limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async score(query: string, texts: string[], call: { cancelled: boolean }): Promise<number[] | null> {
    if (this.sessionLoaded && this.active === 1 && this.now() - this.lastUsed >= this.idleMs) {
      await this.enqueue(() => this.release());
    }
    this.lastUsed = this.now();
    if (!(await this.ensureSession()) || !this.encoder) return null;
    const encoder = this.encoder;
    const queryIds = encoder.tokens(query);
    // A pair keeps at most LOCAL_RERANK_MAX_TOKENS. Tokenizing a whole long
    // turn only to discard the tail is the slow part of a rerank, so the
    // passage is cut to a prefix that still fills that window.
    const pairs = texts.map((text) => encoder.pair(queryIds, encoder.tokens(passagePrefix(text)), LOCAL_RERANK_MAX_TOKENS));
    // A batch is padded to its longest pair. Pairs of similar length share a
    // batch, so that short candidates are not scored at the length of long ones.
    const order = pairs.map((_, index) => index);
    order.sort((left, right) => (pairs[left]?.ids.length ?? 0) - (pairs[right]?.ids.length ?? 0) || left - right);
    const scores = new Array<number>(pairs.length);
    for (let start = 0; start < order.length; start += LOCAL_RERANK_BATCH) {
      if (call.cancelled) return null;
      const members = order.slice(start, start + LOCAL_RERANK_BATCH);
      const batch = members.map((index) => pairs[index] as PairEncoding);
      const answer = await this.enqueue(async () => {
        if (call.cancelled) return null;
        // An idle release may have run between two calls.
        if (!(await this.ensureSession())) return null;
        return this.scoreBatch(batch);
      });
      if (!answer || call.cancelled) return null;
      if (answer.length !== batch.length || !answer.every((value) => Number.isFinite(value))) {
        throw new Error('model returned no score per pair');
      }
      members.forEach((index, at) => {
        scores[index] = answer[at] as number;
      });
    }
    return scores;
  }

  private async scoreBatch(batch: PairEncoding[]): Promise<number[]> {
    if (this.scorer) return this.scorer(batch);
    const reply = await callWorker({ type: 'score', key: this.key, rows: batch });
    return reply.scores ?? [];
  }

  /** Runs the tasks of this provider one after the other, in the order they were queued. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task);
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  private ensureSession(): Promise<boolean> {
    if (!this.scorer && workerFailure) {
      // The runtime cannot be loaded a second time: no session until a restart.
      this.sessionLoaded = false;
      this.logOnce(`rerank is off until the process restarts: ${describe(workerFailure)}`);
      return Promise.resolve(false);
    }
    if (this.sessionLoaded) return Promise.resolve(true);
    if (this.loadFailedAt !== undefined && this.now() - this.loadFailedAt < RETRY_MS) return Promise.resolve(false);
    this.loading ??= this.load()
      .then((loaded) => {
        // Files that are missing are not hashed again by every search.
        this.loadFailedAt = loaded ? undefined : this.now();
        return loaded;
      })
      .catch((error: unknown) => {
        this.loadFailedAt = this.now();
        throw error;
      })
      .finally(() => {
        this.loading = undefined;
      });
    return this.loading;
  }

  /** Checks the files, then creates the session. */
  private async load(): Promise<boolean> {
    const tokenizer = await this.verifyFiles();
    if (!tokenizer) {
      if (this.download) void this.fetchFiles();
      return false;
    }
    this.encoder ??= buildEncoder(this.model, tokenizer.toString('utf8'));
    if (!this.scorer && !existsSync(denyAmxLibraryPath())) {
      this.log('rerank AMX deny library is missing; int8 scores may differ from call to call');
    }
    if (!this.scorer) {
      await callWorker({
        type: 'load',
        key: this.key,
        modelPath: path.join(this.dir, this.model.modelFile),
        threads: Math.max(1, Math.min(LOCAL_RERANK_MAX_THREADS, availableParallelism())),
        padId: this.model.padId,
      });
    }
    this.sessionLoaded = true;
    this.sessionsCreated += 1;
    activity.sessionsCreated += 1;
    return true;
  }

  private async release(): Promise<void> {
    if (!this.sessionLoaded) return;
    this.sessionLoaded = false;
    if (!this.scorer) await callWorker({ type: 'release', key: this.key }).catch(() => {});
  }

  private armIdle(): void {
    clearTimeout(this.idleTimer);
    if (!this.sessionLoaded) return;
    this.idleTimer = setTimeout(() => {
      void this.releaseIdle().catch(() => {});
    }, this.idleMs + 1000);
    this.idleTimer.unref();
  }

  /** True when every pinned file is there and matches. */
  private async filesMatch(): Promise<boolean> {
    return (await this.verifyFiles()) !== undefined;
  }

  /**
   * Checks every pinned file against its SHA-256 and deletes a file that
   * does not match. Returns the checked bytes of the tokenizer file when
   * every file is there and matches.
   */
  private async verifyFiles(): Promise<Buffer | undefined> {
    activity.fileChecks += 1;
    let tokenizer: Buffer | undefined;
    let complete = true;
    for (const file of this.model.files) {
      const target = path.join(this.dir, file.relativePath);
      let digest: string | undefined;
      let bytes: Buffer | undefined;
      if (file.relativePath === 'tokenizer.json') {
        bytes = await readFile(target).catch(() => undefined);
        digest = bytes ? createHash('sha256').update(bytes).digest('hex') : undefined;
      } else {
        digest = await sha256OfFile(target);
      }
      if (digest === undefined) {
        complete = false;
        continue;
      }
      if (digest !== file.sha256) {
        complete = false;
        await rm(target, { force: true });
        this.logOnce(`rerank model file ${file.relativePath} does not match its checksum and was deleted`);
        continue;
      }
      if (bytes) tokenizer = bytes;
    }
    return complete ? tokenizer : undefined;
  }

  /** One download at a time. */
  private fetchFiles(): Promise<boolean> {
    if (this.downloading) return this.downloading;
    if (this.downloadFailedAt !== undefined && this.now() - this.downloadFailedAt < RETRY_MS) {
      return Promise.resolve(false);
    }
    this.downloading = downloadPinnedFiles(
      this.root,
      this.model,
      { timeoutMs: this.downloadTimeoutMs ?? localRerankDownloadTimeoutMs(this.model), log: this.log },
      'rerank model',
    )
      .then(() => {
        this.downloadFailedAt = undefined;
        this.loadFailedAt = undefined;
        return true;
      })
      .catch((error: unknown) => {
        this.downloadFailedAt = this.now();
        this.logOnce(`rerank model download failed: ${describe(error)}`);
        return false;
      })
      .finally(() => {
        this.downloading = undefined;
      });
    return this.downloading;
  }

  /** A line that repeats is logged once per RELOG_MS. */
  private logOnce(line: string): void {
    const now = this.now();
    const last = this.logged.get(line);
    if (last !== undefined && now - last < RELOG_MS) return;
    if (this.logged.size >= 64) this.logged.clear();
    this.logged.set(line, now);
    this.log(line);
  }
}

/** The SHA-256 of a file, read in pieces, or nothing when the file cannot be read. */
async function sha256OfFile(file: string): Promise<string | undefined> {
  try {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return hash.digest('hex');
  } catch {
    return undefined;
  }
}

/** An error as one log line. It holds no text of a request: queries and candidates never reach an error. */
function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactSecrets(message).slice(0, 300);
}
