#!/usr/bin/env node
/**
 * LongMemEval_S harness for NovaCortex.
 *
 * Runs the engine as a library (packages/core dist) against the cleaned
 * LongMemEval_S dataset (xiaowu0162/longmemeval-cleaned, MIT) in two DISCLOSED
 * configurations:
 *
 *   --mode substrate     verbatim session-decomposed ingestion (turn-level,
 *                        date-prefixed) + hybrid retrieval. No LLM at write
 *                        time — the "zero-LLM-tax" configuration.
 *   --mode intelligence  ingestion through the intelligence layer (LLM fact
 *                        extraction + append-only resolution with typed
 *                        supersedes/contradicts edges).
 *   --mode enriched      same verbatim substrate write, through the entry
 *                        point later tickets use for enrichment. No extra
 *                        model calls in this mode.
 *
 * `--subset` draws a stratified sample. `--seed` (default 7) makes that sample
 * repeatable. The result records reader, judge and token counters. A snapshot
 * date is recorded only when `--model-snapshot` is passed. 2026-07-06 is the
 * date of the committed run whose reader is gpt-5-mini and whose judge is
 * gpt-4o; it is not applied on its own. Script defaults for reader and judge
 * are unchanged.
 *
 * Credibility rules implemented here (see README): fixed reader + judge
 * models, per-category metrics incl. abstention, retrieval session-recall@k,
 * tokens/query, search latency p50/p95, raw outputs persisted.
 *
 * Usage:
 *   OPENAI_API_KEY=... node scripts/benchmark/longmemeval/run.mjs \
 *     --data <LME_DATA> --mode substrate --subset 10 --seed 7 \
 *     --model-snapshot 2026-07-06
 *
 * Retrieval coverage (see coverage.mjs and the README): every record and the
 * summary carry, per set of search options, how much of the evidence of a
 * question the search returned. `--retrieval-only` ingests and searches and
 * calls no reader and no judge. `--embedding local` uses the built-in local
 * model of the core, `--embed-cache <dir>` keeps the vector of every ingested
 * turn, `--search-opts '<json>'` and `--variants <file>` change the search
 * options. A run without these flags calls the same models with the same
 * search options as before.
 *
 * Event time and context order (see context.mjs and the README):
 * `--event-time on` stores a turn with the date of its session as its source
 * time, `--context-order chronological` hands the reader the returned turns
 * as a timeline. Without the two flags the harness sends no source time, so
 * the store writes the time of the create, and the context is in the order of
 * the search, as before.
 *
 * Reader protocol and judge prompts (see protocol.mjs and the README):
 * `--protocol v2` answers a question that asks for a suggestion from what the
 * user has stated instead of refusing it, `--judge-prompts official` grades
 * with the prompts of the official evaluation script. Without the two flags
 * the reader and the judge get the same requests as before, `v1` and
 * `equivalence`, which are those of the published v1.3.1 runs. A result
 * records both values and the hashes of the prompt templates.
 *
 * Reader output limit: `--reader-max-tokens` is the `max_tokens` of the
 * reader call. Without the flag it is 700, the limit of the K.24 lane. The
 * official 500-question lane uses 8000. The judge stays at 4.
 *
 * Provider routing: `--provider-zdr on` adds `provider: { zdr: true }` to
 * the reader request and to the judge request. Without the flag, and with
 * `off`, the requests stay as they were, so a K.24 reproduce is unchanged.
 *
 * Reranker: `--rerank off|http|local` selects the rerank provider of the
 * run (default `off`). `http` uses RERANK_URL, RERANK_MODEL and
 * RERANK_API_KEY of the environment. `local` is the cross-encoder of the
 * core; its files are read from `--model-dir`, or downloaded once into it,
 * and RERANK_MODEL of the environment selects another model of its table.
 * The summary counts the rerank calls and the calls that came back without
 * scores (`unanswered`); such a search keeps its fused order. It also holds
 * the p50 and p95 time of one rerank call.
 *
 * Store: memories and vectors live in one SurrealDB database
 * ("benchmark"/"longmemeval"), hybrid dense+BM25 active. With
 * `--data-dir <dir>` the embedded engine stores everything under <dir>/db and
 * no server is needed; without it SURREALDB_URL is used. The vector dimension
 * is taken from the first embedding, not from a flag. `--store surreal` is
 * accepted; it names the only store.
 */
import { createHash, randomBytes } from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { CONTEXT_ORDERS, buildContext, parseSessionDate } from './context.mjs';
import { TURN_CAP, questionCoverage, storedTurnTexts, summarizeCoverage } from './coverage.mjs';
import {
  JUDGE_PROMPT_SETS,
  PROTOCOLS,
  finalAnswer,
  judgePrompt,
  officialJudgeTemplate,
  readerPrompt,
  templateHashes,
} from './protocol.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let MemoryType;
/** Time limit of the rerank stage for a provider without one of its own. */
let rerankTimeoutMs = 10_000;
let IntelligenceService;
let LLMService;
let activeStore = null;
let embedCache = null;
let searchVariants = null;

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, all) =>
    a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? 'true' : all[i + 1]] : []
  ).filter((p) => p.length)
);

export function modelSnapshotForRun(snapshot) {
  return typeof snapshot === 'string' && snapshot.length > 0 && snapshot !== 'true' ? snapshot : null;
}

/** The value of a flag that needs one: undefined when absent, `true` when the value is missing. */
function flagValue(name) {
  if (args[name] === undefined) return undefined;
  return args[name] === 'true' ? true : args[name];
}

const CONFIG = {
  data: args.data,
  mode: args.mode ?? 'substrate', // substrate | intelligence | enriched
  subset: args.subset ? parseInt(args.subset, 10) : undefined,
  questionSet: flagValue('question-set'),
  seed: args.seed ?? '7',
  modelSnapshot: modelSnapshotForRun(args['model-snapshot']),
  categories: args.categories ? args.categories.split(',') : undefined,
  topk: parseInt(args.topk ?? '10', 10),
  expand: parseInt(args.expand ?? '2', 10), // neighbor turns per hit (0 = off)
  concurrency: parseInt(args.concurrency ?? '4', 10),
  reader: args.reader ?? 'gpt-4o-mini',
  judge: args.judge ?? 'gpt-4o',
  llmModel: args.llm ?? process.env.LLM_MODEL ?? 'gpt-4o-mini', // intelligence-mode extraction model
  out: args.out ?? path.join(__dirname, `results-${args.mode ?? 'substrate'}-${Date.now()}.json`),
  keep: args.keep === 'true',
  resolve: args.resolve !== 'false', // intelligence mode: run resolution
  store: args.store ?? 'surreal',
  dataDir: args['data-dir'] && args['data-dir'] !== 'true' ? args['data-dir'] : undefined, // embedded engine
  surrealUrl: process.env.SURREALDB_URL ?? 'ws://localhost:8000/rpc',
  surrealUser: process.env.SURREALDB_USER ?? 'root',
  surrealPass: process.env.SURREALDB_PASS ?? 'root',
  retrievalOnly: args['retrieval-only'] !== undefined && args['retrieval-only'] !== 'false',
  embedding: args.embedding ?? 'env', // env | local
  modelDir: flagValue('model-dir'),
  rerank: flagValue('rerank'),
  embedCache: flagValue('embed-cache'),
  searchOpts: flagValue('search-opts'),
  variants: flagValue('variants'),
  eventTime: args['event-time'] ?? 'off', // on | off
  contextOrder: args['context-order'] ?? 'rank', // rank | chronological
  protocol: args.protocol ?? 'v1', // v1 | v2
  judgePrompts: args['judge-prompts'] ?? 'equivalence', // equivalence | official
  readerMaxTokens: args['reader-max-tokens'] ?? 700,
  providerZdr: args['provider-zdr'] ?? 'off', // on | off
};

const PROVIDER_ZDR_MODES = ['on', 'off'];

/** OpenRouter zero-data-retention routing. Absent means off. */
export function parseProviderZdr(value) {
  if (value === undefined) return 'off';
  if (!PROVIDER_ZDR_MODES.includes(value)) {
    throw new HarnessError(`--provider-zdr needs ${PROVIDER_ZDR_MODES.join(' or ')}`);
  }
  return value;
}

/** The OpenRouter `provider` object of a run, or null when routing is unchanged. */
export function providerRouting(config) {
  return parseProviderZdr(config?.providerZdr) === 'on' ? { zdr: true } : null;
}

/** The reader `max_tokens` of a run. Absent means 700, the K.24 limit. */
export function parseReaderMaxTokens(value) {
  if (value === undefined) return 700;
  if (value === true || value === 'true' || value === '') {
    throw new HarnessError('--reader-max-tokens needs a positive integer');
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new HarnessError('--reader-max-tokens needs a positive integer');
  }
  return parsed;
}

const TEXT_PART_TYPES = new Set(['text', 'output_text']);

/**
 * Visible assistant text of a chat completion message. A string `content` is
 * returned as it is. An array `content` contributes only its text parts, so a
 * reasoning part cannot hide the answer and cannot stand in for it. Reasoning
 * fields are not the answer: an empty `content` stays empty.
 */
export function assistantText(message) {
  if (!message || typeof message !== 'object') return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const part of content) {
    if (typeof part === 'string') {
      text += part;
      continue;
    }
    if (!part || typeof part !== 'object') continue;
    const type = typeof part.type === 'string' ? part.type : '';
    if (type.startsWith('reasoning') || type === 'thinking') continue;
    if (typeof part.text === 'string' && (type === '' || TEXT_PART_TYPES.has(type))) text += part.text;
  }
  return text;
}

/** A wrong flag value, an unreadable file or malformed JSON: exit 20. */
export class HarnessError extends Error {}

const EMBEDDING_MODES = ['env', 'local'];
const EVENT_TIME_MODES = ['on', 'off'];
const RERANK_PROVIDERS = ['off', 'http', 'local'];
const REPO_ROOT = path.resolve(__dirname, '../../..');

function searchOptionsObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HarnessError(`${label} is not a JSON object`);
  }
  // The namespace is the isolation of one question. It is never taken from a flag.
  const { namespace: _namespace, ...rest } = value;
  return rest;
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new HarnessError(`${label} is not valid JSON`);
  }
}

/** The search options the harness sends when no flag changes them. */
export function baseSearchOptions(config) {
  return {
    limit: config.topk,
    // Neighbor-turn expansion: the evidence session is almost always hit
    // (99.2% recall) — pull the surrounding turns so the answer-bearing
    // sentence lands in the reader window.
    expandTurns: config.expand,
    // Resolve "last Saturday" / "two months ago" against the question date
    // and boost turns from that window. The product default is the same.
    temporalBoost: true,
    // Intelligence mode: superseded facts resolve to their chain tip
    // (deterministic, uses the typed supersedes edges).
    ...(config.mode === 'intelligence' ? { resolveToCurrent: true } : {}),
  };
}

/**
 * The named sets of search options of a run. `--search-opts` is merged over
 * the base options, a variant of `--variants` over both. Without `--variants`
 * there is one variant, `default`.
 */
export function resolveSearchVariants(config) {
  let shared = {};
  if (config.searchOpts !== undefined) {
    if (config.searchOpts === true) throw new HarnessError('--search-opts needs a JSON object');
    shared = searchOptionsObject(parseJson(config.searchOpts, '--search-opts'), '--search-opts');
  }
  const base = { ...baseSearchOptions(config), ...shared };
  if (config.variants === undefined) return [{ name: 'default', options: base }];
  if (config.variants === true) throw new HarnessError('--variants needs a file');
  if (!config.retrievalOnly) throw new HarnessError('--variants needs --retrieval-only');
  let raw;
  try {
    raw = fs.readFileSync(config.variants, 'utf-8');
  } catch {
    throw new HarnessError('the --variants file cannot be read');
  }
  const parsed = parseJson(raw, 'the --variants file');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
    throw new HarnessError('the --variants file is not a JSON object of variants');
  }
  return Object.entries(parsed).map(([name, options]) => ({
    name,
    options: { ...base, ...searchOptionsObject(options, `variant ${name}`) },
  }));
}

/** Check the flags of this ticket. Throws a HarnessError; reads no data and opens no store. */
export function validateRunConfig(config) {
  if (!EMBEDDING_MODES.includes(config.embedding)) {
    throw new HarnessError(`unknown embedding ${config.embedding} (expected ${EMBEDDING_MODES.join(' or ')})`);
  }
  if (config.modelDir === true) throw new HarnessError('--model-dir needs a directory');
  if (config.rerank !== undefined && !RERANK_PROVIDERS.includes(config.rerank)) {
    throw new HarnessError(`--rerank needs one of ${RERANK_PROVIDERS.join(', ')}`);
  }
  if (config.modelDir !== undefined && config.embedding !== 'local' && config.rerank !== 'local') {
    throw new HarnessError('--model-dir needs --embedding local or --rerank local');
  }
  if (config.rerank === 'local' && typeof config.modelDir !== 'string') {
    throw new HarnessError('--rerank local needs --model-dir <dir>');
  }
  if (config.rerank === 'http' && !process.env.RERANK_URL) {
    throw new HarnessError('--rerank http needs RERANK_URL');
  }
  if (config.embedCache === true) throw new HarnessError('--embed-cache needs a directory');
  if (config.embedCache !== undefined) {
    const relative = path.relative(REPO_ROOT, path.resolve(config.embedCache));
    if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
      throw new HarnessError('--embed-cache must be a directory outside the checkout');
    }
  }
  if (!EVENT_TIME_MODES.includes(config.eventTime)) {
    throw new HarnessError(`unknown event time ${config.eventTime} (expected ${EVENT_TIME_MODES.join(' or ')})`);
  }
  if (!CONTEXT_ORDERS.includes(config.contextOrder)) {
    throw new HarnessError(`unknown context order ${config.contextOrder} (expected ${CONTEXT_ORDERS.join(' or ')})`);
  }
  // Intelligence mode stores extracted facts through IntelligenceService.ingest,
  // which sets the source time of a fact itself.
  if (config.eventTime === 'on' && config.mode === 'intelligence') {
    throw new HarnessError('--event-time on is not available in intelligence mode');
  }
  // A timeline is ordered by the source time, which is the time of the create without --event-time on.
  if (config.contextOrder === 'chronological' && config.eventTime !== 'on') {
    throw new HarnessError('--context-order chronological needs --event-time on');
  }
  if (!PROTOCOLS.includes(config.protocol)) {
    throw new HarnessError(`unknown protocol ${config.protocol} (expected ${PROTOCOLS.join(' or ')})`);
  }
  if (!JUDGE_PROMPT_SETS.includes(config.judgePrompts)) {
    throw new HarnessError(`unknown judge prompts ${config.judgePrompts} (expected ${JUDGE_PROMPT_SETS.join(' or ')})`);
  }
  config.readerMaxTokens = parseReaderMaxTokens(config.readerMaxTokens);
  config.providerZdr = parseProviderZdr(config.providerZdr);
  return resolveSearchVariants(config);
}

/**
 * Vectors of ingested turns on disk, one file per turn: the key is the
 * embedding model id and the SHA-256 of the stored turn text, the content is
 * the vector as 64-bit floats, so a cached vector is the computed one bit for
 * bit. A file is written under a temporary name and renamed, so a reader
 * never sees a half-written vector and parallel runs can share a directory.
 */
export function createEmbedCache(dir, modelId) {
  const slug = `${String(modelId).replace(/[^A-Za-z0-9._-]+/g, '_')}-${createHash('sha256').update(String(modelId)).digest('hex').slice(0, 8)}`;
  const root = path.join(dir, slug);
  const stats = { hits: 0, misses: 0 };
  const fileOf = (text) => {
    const digest = createHash('sha256').update(text).digest('hex');
    return path.join(root, digest.slice(0, 2), `${digest}.f64`);
  };
  return {
    stats,
    read(text) {
      let bytes;
      try {
        bytes = fs.readFileSync(fileOf(text));
      } catch {
        return null;
      }
      if (bytes.length === 0 || bytes.length % 8 !== 0) return null;
      const copy = new Uint8Array(bytes);
      return Array.from(new Float64Array(copy.buffer, 0, copy.length / 8));
    },
    write(text, vector) {
      const file = fileOf(text);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const partial = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(partial, Buffer.from(new Float64Array(vector).buffer));
      fs.renameSync(partial, file);
    },
  };
}

function seededOrder(items, seed, salt) {
  return items
    .map((item, index) => {
      const id = String(item.question_id ?? item.id ?? index);
      const hash = createHash('sha256').update(`${seed}\0${salt}\0${id}`).digest('hex');
      return { item, hash };
    })
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
    .map((row) => row.item);
}

/**
 * Questions named by a question-set file. The file holds ids only.
 * A bare name resolves to `<name>.json` next to this script.
 */
export function selectQuestionSet(questions, questionSet) {
  const file = questionSet.endsWith('.json')
    ? questionSet
    : path.join(__dirname, `${questionSet}.json`);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
  const ids = Array.isArray(parsed) ? parsed : parsed.questionIds;
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
    throw new HarnessError('--question-set needs a JSON file of question ids');
  }
  const wanted = new Set(ids);
  const picked = questions.filter((question) => wanted.has(question.question_id));
  if (picked.length !== wanted.size) {
    throw new HarnessError(`--question-set ${questionSet} names ${wanted.size} ids and the data has ${picked.length}`);
  }
  return picked;
}

/** Stratified by question type. Same seed and same input always return the same rows. */
export function stratifiedSubset(questions, subset, seed) {
  const size = Number(subset);
  if (!Number.isInteger(size) || size <= 0) throw new Error('subset must be a positive integer');
  if (size >= questions.length) return questions.slice();
  const groups = new Map();
  for (const question of questions) {
    const type = String(question.question_type ?? question.type ?? 'unknown');
    if (!groups.has(type)) groups.set(type, []);
    groups.get(type).push(question);
  }
  const types = [...groups.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const alloc = new Map(types.map((type) => [type, 0]));
  let assigned = 0;
  const remainders = [];
  for (const type of types) {
    const exact = (groups.get(type).length / questions.length) * size;
    const take = Math.min(Math.floor(exact), groups.get(type).length);
    alloc.set(type, take);
    assigned += take;
    remainders.push({ type, frac: exact - Math.floor(exact) });
  }
  remainders.sort((a, b) => b.frac - a.frac || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
  let left = size - assigned;
  while (left > 0) {
    let progressed = false;
    for (const row of remainders) {
      if (left <= 0) break;
      if (alloc.get(row.type) >= groups.get(row.type).length) continue;
      alloc.set(row.type, alloc.get(row.type) + 1);
      left -= 1;
      progressed = true;
    }
    if (!progressed) break;
  }
  const order = new Map(questions.map((question, index) => [question, index]));
  const picked = [];
  for (const type of types) {
    picked.push(...seededOrder(groups.get(type), String(seed), type).slice(0, alloc.get(type)));
  }
  picked.sort((a, b) => order.get(a) - order.get(b));
  return picked;
}

export const BENCHMARK_STORES = ['surreal'];

/**
 * The rerank provider of a run. Without `--rerank` there is none, whatever
 * the environment holds.
 */
function rerankSelection(config) {
  if (config.rerank === 'http') {
    return {
      provider: 'http',
      url: process.env.RERANK_URL,
      ...(process.env.RERANK_MODEL ? { model: process.env.RERANK_MODEL } : {}),
      ...(process.env.RERANK_API_KEY ? { apiKey: process.env.RERANK_API_KEY } : {}),
    };
  }
  if (config.rerank === 'local') {
    return {
      provider: 'local',
      dataDir: config.modelDir,
      ...(process.env.RERANK_MODEL ? { model: process.env.RERANK_MODEL } : {}),
    };
  }
  return { provider: 'off' };
}

/** Scores one pair until the provider answers, so that its session exists before the first search. */
async function warmUpRerank(provider) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await provider.rerank('warm-up', ['warm-up'])) return true;
  }
  return false;
}

/**
 * Counts the calls of a rerank provider and the calls that gave the search
 * no scores: no answer, an error, or an answer after the time limit. `ms`
 * holds the time of every call.
 */
function countRerankCalls(provider, limitMs) {
  const counts = { calls: 0, unanswered: 0, ms: [] };
  const rerank = provider.rerank.bind(provider);
  provider.rerank = async (query, texts) => {
    counts.calls += 1;
    const started = Date.now();
    let scores = null;
    try {
      scores = await rerank(query, texts);
      return scores;
    } finally {
      const elapsed = Date.now() - started;
      counts.ms.push(elapsed);
      if (!scores || elapsed >= limitMs) counts.unanswered += 1;
    }
  };
  return counts;
}

function rerankCallMs(times) {
  const sorted = [...times].sort((a, b) => a - b);
  return { p50: percentile(sorted, 50), p95: percentile(sorted, 95) };
}

/** The model a rerank provider scores with, when it names one. */
function rerankModel(service) {
  if (CONFIG.rerank === 'local') return service.getRerankProvider().model.id;
  if (CONFIG.rerank === 'http') return process.env.RERANK_MODEL || undefined;
  return undefined;
}

/**
 * Store setup for one LongMemEval run. The vectors are kept in SurrealDB,
 * embedded under `config.dataDir` or at `config.surrealUrl`. `config.store`
 * names the store; `surreal` is the only one. Callers outside this process
 * use the vault adapters.
 */
export async function createBenchmarkStore(config) {
  const store = config.store ?? 'surreal';
  if (!BENCHMARK_STORES.includes(store)) throw new Error(`unknown store ${store} (expected ${BENCHMARK_STORES.join(' or ')})`);
  const core = await import(path.join(__dirname, '../../../packages/core/dist/index.js'));
  if (config.rerank === 'local' && process.env.RERANK_MODEL && !core.resolveLocalRerankModel(process.env.RERANK_MODEL)) {
    throw new HarnessError('RERANK_MODEL names no model of the local reranker');
  }
  MemoryType = core.MemoryType;
  rerankTimeoutMs = core.RERANK_TIMEOUT_MS ?? rerankTimeoutMs;
  IntelligenceService = core.IntelligenceService;
  LLMService = core.LLMService;

  const connection = {
    url: config.dataDir ? core.embeddedSurrealUrl(config.dataDir) : config.surrealUrl,
    user: config.surrealUser,
    pass: config.surrealPass,
    namespace: 'benchmark',
    database: 'longmemeval',
  };
  const service = new core.MemoryService({
    surrealdb: connection,
    vectorStore: { kind: 'surreal' },
    // `local` is the built-in model of the core and never reads the
    // environment. It is read from the image path, or downloaded once into
    // `modelDir`. The default is the OpenAI-compatible endpoint of the
    // environment, as before.
    embedding:
      config.embedding === 'local'
        ? {
            provider: 'local-onnx',
            useEnvFallback: false,
            ...(typeof config.modelDir === 'string' ? { dataDir: config.modelDir, downloadIfMissing: true } : {}),
          }
        : {},
    rerank: rerankSelection(config),
  });
  const cleanup = async (ns) => {
    // The embedded engine allows one handle per data directory, so the cleanup
    // shares the connection of the service instead of opening its own.
    const handle = await core.acquireSurrealHandle(connection);
    try {
      await handle.db.query(
        'DELETE FROM memories WHERE namespace = $ns; DELETE FROM memory_relations WHERE fromNamespace = $ns OR toNamespace = $ns; DELETE FROM vector_entries WHERE namespace = $ns;',
        { ns },
      );
    } finally {
      await handle.release();
    }
  };
  return { store, service, cleanup };
}

// ---------------------------------------------------------------------------
// OpenAI helpers (reader + judge)
// ---------------------------------------------------------------------------
const OPENAI_BASE = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
// Fully-local runs point OPENAI_BASE_URL at Ollama for embeddings/reader/
// extraction, but the JUDGE must stay a fixed frontier model for
// comparability — give it its own endpoint when provided.
const JUDGE_BASE = (process.env.JUDGE_BASE_URL || OPENAI_BASE).replace(/\/+$/, '');
const JUDGE_KEY = process.env.JUDGE_API_KEY || process.env.OPENAI_API_KEY;
let readerTokens = { in: 0, out: 0 };
let judgeTokens = { in: 0, out: 0 };

const RUN_STARTED_AT = Date.now();

/** A chat call that must not be retried: a policy rejection, a cut reply, or a spent retry budget. */
class ChatCallError extends Error {}

async function chat(model, system, user, counter, maxTokens = 512, endpoint = null, provider = null) {
  const base = endpoint?.base ?? OPENAI_BASE;
  const key = endpoint?.key ?? process.env.OPENAI_API_KEY;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        // GPT-5-family (reasoning) models reject `temperature` overrides and
        // `max_tokens` — they take `max_completion_tokens` (which also covers
        // hidden reasoning tokens, so give generous headroom) plus
        // `reasoning_effort`. Older chat models keep the classic fields.
        body: JSON.stringify({
          model,
          // A prompt of the official judge is the only message of its request.
          messages: [
            ...(system === null ? [] : [{ role: 'system', content: system }]),
            { role: 'user', content: user },
          ],
          ...(/^(gpt-5|o[0-9])/.test(model)
            ? { max_completion_tokens: Math.max(maxTokens * 4, 2000), reasoning_effort: 'low' }
            : { temperature: 0, max_tokens: maxTokens }),
          ...(provider ? { provider } : {}),
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (res.status === 429 || res.status >= 500) {
        if (attempt === 3) throw new ChatCallError(`chat request failed with status ${res.status}`);
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      const data = await res.json();
      // OpenRouter can answer HTTP 200 with an error beside partial choices.
      // Any non-null error is a failed call, whether or not choices are present.
      if (!res.ok || data?.error != null) {
        throw new ChatCallError(
          data?.error != null && res.ok
            ? 'chat response contained an error'
            : `chat request failed with status ${res.status}`,
        );
      }
      if (counter && data.usage) {
        counter.in += data.usage.prompt_tokens ?? 0;
        counter.out += data.usage.completion_tokens ?? 0;
      }
      const choice = data.choices?.[0];
      if (choice?.error != null) {
        throw new ChatCallError('chat response contained an error');
      }
      if (choice?.finish_reason === 'length') {
        throw new ChatCallError('chat reply stopped at the output limit');
      }
      if (choice?.finish_reason === 'error') {
        throw new ChatCallError('chat reply stopped with an error');
      }
      return assistantText(choice?.message);
    } catch (e) {
      if (e instanceof ChatCallError) throw e;
      if (attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
  throw new ChatCallError('chat request failed after retries');
}

/**
 * One reader call. The prompts and the rule for the final answer are those of
 * the protocol (protocol.mjs). The reader gets the question, the question
 * date and the context, never the type or the id of a question.
 */
export async function readAnswer(question, questionDate, contextBlocks, config = CONFIG) {
  const { system, user } = readerPrompt(config.protocol, { question, questionDate, context: contextBlocks });
  const full = await chat(
    config.reader,
    system,
    user,
    readerTokens,
    parseReaderMaxTokens(config.readerMaxTokens),
    null,
    providerRouting(config),
  );
  return finalAnswer(config.protocol, full);
}

/**
 * One judge call with the prompt of the set of judge prompts (protocol.mjs).
 * The question type is read by the official prompts only, as in the official
 * script; `equivalence` has one prompt for every type.
 */
export async function judgeAnswer(question, goldAnswer, hypothesis, isAbstention, questionType, config = CONFIG) {
  const { system, user } = judgePrompt(config.judgePrompts, {
    question,
    answer: goldAnswer,
    hypothesis,
    abstention: isAbstention,
    questionType,
  });
  const verdict = (await chat(config.judge, system, user, judgeTokens, 4, { base: JUDGE_BASE, key: JUDGE_KEY }, providerRouting(config))).trim().toLowerCase();
  return verdict.startsWith('yes');
}

// ---------------------------------------------------------------------------
// Engine setup
// ---------------------------------------------------------------------------
async function cleanupNamespace(ns) {
  if (CONFIG.keep) return;
  try {
    await activeStore.cleanup(ns);
  } catch (e) {
    console.error(`[cleanup] surreal ${ns}: ${e.message}`);
  }
}

// ---------------------------------------------------------------------------
// Per-question pipeline
// ---------------------------------------------------------------------------
/** Vectors for the turns of one session, from the cache where it has them. */
async function embedTurns(embedder, turns) {
  let vectors;
  if (!embedCache) {
    vectors = await embedder.embedBatch(turns);
  } else {
    vectors = turns.map((turn) => embedCache.read(turn));
    const missing = [];
    vectors.forEach((vector, index) => {
      if (!vector) missing.push(index);
    });
    embedCache.stats.hits += turns.length - missing.length;
    embedCache.stats.misses += missing.length;
    if (missing.length > 0) {
      const fresh = await embedder.embedBatch(missing.map((index) => turns[index]));
      missing.forEach((index, position) => {
        const vector = fresh[position];
        if (!vector || vector.length === 0) return;
        embedCache.write(turns[index], vector);
        vectors[index] = vector;
      });
    }
  }
  // A turn without a vector is invisible to the dense leg. A run that measures
  // retrieval must not go on with it.
  if (CONFIG.retrievalOnly && vectors.some((vector) => !vector || vector.length === 0)) {
    throw new Error('embedding failed for a turn');
  }
  return vectors;
}

/**
 * The verbatim write. With `--event-time on` a turn is stored with the date
 * of its session as its source time, as a client that replays a history
 * would; content, tags and session id are the same either way. Without the
 * flag, and for a session whose date does not parse, the harness sends no
 * source time, so the store writes the time of the create into it. Returns
 * the number of sessions that were stored with `--event-time on` and without
 * a parsed date.
 */
async function ingestSubstrate(svc, q, ns) {
  const embedder = svc.getEmbeddingService();
  let eventTimeMissing = 0;
  for (let s = 0; s < q.haystack_sessions.length; s++) {
    const date = q.haystack_dates[s] ?? '';
    const sessionId = q.haystack_session_ids[s] ?? `s${s}`;
    const turns = q.haystack_sessions[s].filter((t) => t.content && t.content.trim());
    if (turns.length === 0) continue;
    const stored = [];
    for (let turnIndex = 0; turnIndex < turns.length; turnIndex += 1) {
      const texts = storedTurnTexts(date, turns[turnIndex]);
      for (let chunkIndex = 0; chunkIndex < texts.length; chunkIndex += 1) {
        stored.push({
          content: texts[chunkIndex],
          tags: texts.length === 1 ? [sessionId] : [sessionId, `turn:${sessionId}:${turnIndex}`],
        });
      }
    }
    const timestamp = CONFIG.eventTime === 'on' ? parseSessionDate(date) : null;
    if (CONFIG.eventTime === 'on' && !timestamp) eventTimeMissing += 1;
    const vectors = await embedTurns(embedder, stored.map((row) => row.content));
    for (let i = 0; i < stored.length; i++) {
      await svc.createMemory({
        content: stored[i].content,
        memoryType: MemoryType.EPISODIC,
        namespace: ns,
        tags: stored[i].tags,
        source: { type: 'conversation', sessionId, ...(timestamp ? { timestamp } : {}) },
        ...(vectors[i] ? { embedding: vectors[i] } : {}),
      });
    }
  }
  return eventTimeMissing;
}

async function ingestEnriched(svc, q, ns) {
  // Entry point for enriched ingestion. This ticket keeps the verbatim
  // substrate write so the measured substrate path stays the same.
  return ingestSubstrate(svc, q, ns);
}

/**
 * Whether the store kept the event time: of the returned memories of
 * sessions with a parsed date (`checked`), how many carry that date as their
 * source time (`matched`). Counts only.
 */
function eventTimeCheck(q, results) {
  const dates = new Map();
  for (let s = 0; s < q.haystack_sessions.length; s++) {
    const parsed = parseSessionDate(q.haystack_dates[s] ?? '');
    if (!parsed) continue;
    const sessionId = q.haystack_session_ids[s] ?? `s${s}`;
    // A session id can be in the history twice.
    if (!dates.has(sessionId)) dates.set(sessionId, new Set());
    dates.get(sessionId).add(parsed.getTime());
  }
  let checked = 0;
  let matched = 0;
  for (const result of results) {
    const source = result.memory.metadata.source;
    const expected = dates.get(source.sessionId);
    if (!expected) continue;
    checked += 1;
    if (expected.has(new Date(source.timestamp).getTime())) matched += 1;
  }
  return { checked, matched };
}

async function ingestIntelligence(svc, intel, q, ns) {
  for (let s = 0; s < q.haystack_sessions.length; s++) {
    const date = q.haystack_dates[s] ?? '';
    const sessionId = q.haystack_session_ids[s] ?? `s${s}`;
    const messages = q.haystack_sessions[s]
      .filter((t) => t.content && t.content.trim())
      .map((t) => ({ role: t.role === 'assistant' ? 'assistant' : 'user', content: t.content.slice(0, TURN_CAP), timestamp: date }));
    if (messages.length === 0) continue;
    await intel.ingest(messages, { namespace: ns, sessionId, resolve: CONFIG.resolve });
  }
}

/**
 * One question at a time in the store, in question order, for a
 * retrieval-only run and for the embedded engine. The text index and the
 * vector index are shared by all namespaces, so what a search returns can
 * depend on the turns of other questions that are in the store at that
 * moment; a coverage number must not depend on timing. The embedded engine
 * also rejects writes of two questions that overlap. Reader and judge calls
 * are outside this section and still run `--concurrency` at a time.
 */
let storeQueue = Promise.resolve();
function enterStore() {
  if (!CONFIG.retrievalOnly && !CONFIG.dataDir) return Promise.resolve(() => {});
  let leave;
  const left = new Promise((resolve) => {
    leave = resolve;
  });
  const entered = storeQueue.then(() => leave);
  storeQueue = storeQueue.then(() => left);
  return entered;
}

function isAbstention(q) {
  return String(q.question_id).endsWith('_abs');
}

async function runQuestion(svc, intel, q, index, total) {
  const ns = `lme_${q.question_id}`.replace(/[^a-zA-Z0-9_]/g, '_');
  const record = {
    question_id: q.question_id,
    question_type: q.question_type,
    abstention: isAbstention(q),
  };
  const started = Date.now();
  let context;
  const leaveStore = await enterStore();
  const t0 = Date.now();
  try {
    let eventTimeMissing = 0;
    if (CONFIG.mode === 'intelligence') {
      await ingestIntelligence(svc, intel, q, ns);
    } else if (CONFIG.mode === 'enriched') {
      eventTimeMissing = await ingestEnriched(svc, q, ns);
    } else {
      eventTimeMissing = await ingestSubstrate(svc, q, ns);
    }
    record.ingestMs = Date.now() - t0;

    // One search per variant on the same ingest. The first variant is the one
    // the reader sees; its numbers fill the fields a record had before.
    let results;
    let mode;
    record.coverage = {};
    for (const variant of searchVariants) {
      const tSearch = Date.now();
      const questionDate = parseSessionDate(q.question_date ?? '');
      const found = await svc.searchByText(q.question, {
        ...variant.options,
        namespace: ns,
        ...(questionDate ? { temporalReference: questionDate } : {}),
      });
      const searchMs = Date.now() - tSearch;
      record.coverage[variant.name] = {
        ...questionCoverage(q, found.results, { verbatim: CONFIG.mode !== 'intelligence' }),
        searchMs,
      };
      if (results === undefined) {
        results = found.results;
        mode = found.mode;
        record.searchMs = searchMs;
      }
    }
    record.retrievalMode = mode;

    // Session-level retrieval recall@k: did any retrieved memory come from an
    // evidence session? (substrate tags = session ids; intelligence memories
    // carry source.sessionId)
    const answerSessions = new Set(q.answer_session_ids ?? []);
    record.retrievalHit = results.some(
      (r) =>
        r.memory.metadata.tags.some((t) => answerSessions.has(t)) ||
        (r.memory.metadata.source.sessionId && answerSessions.has(r.memory.metadata.source.sessionId))
    );

    if (CONFIG.eventTime === 'on') {
      const { checked, matched } = eventTimeCheck(q, results);
      record.eventTimeMissing = eventTimeMissing;
      record.eventTimeChecked = checked;
      record.eventTimeMatched = matched;
    }

    // The builder gets the returned memories only (context.mjs).
    context = buildContext(results, CONFIG.contextOrder);
    record.contextTokensApprox = Math.round((context.length + q.question.length) / 4);
  } catch (e) {
    record.error = e instanceof Error ? e.message : String(e);
  } finally {
    // The reader needs the context only, so the turns leave the store first.
    await cleanupNamespace(ns);
    leaveStore();
  }

  if (!CONFIG.retrievalOnly) {
    try {
      if (!record.error) {
        const hypothesis = await readAnswer(q.question, q.question_date, context || '(nothing retrieved)');
        record.hypothesis = hypothesis;
        record.correct = await judgeAnswer(q.question, q.answer, hypothesis, record.abstention, q.question_type);
      }
    } catch (e) {
      record.error = e instanceof Error ? e.message : String(e);
    }
    if (record.error) record.correct = false;
  }
  record.totalMs = Date.now() - started;
  const flag = record.error ? 'ERR' : CONFIG.retrievalOnly ? 'ret' : record.correct ? 'ok ' : 'MISS';
  console.log(`[${index + 1}/${total}] ${flag} ${q.question_type} ${q.question_id} (search ${record.searchMs ?? '-'}ms, ingest ${Math.round((record.ingestMs ?? 0) / 1000)}s)`);
  return record;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function runMain() {
  let questions = JSON.parse(fs.readFileSync(CONFIG.data, 'utf-8'));
  if (CONFIG.categories) questions = questions.filter((q) => CONFIG.categories.includes(q.question_type));
  if (CONFIG.subset) questions = stratifiedSubset(questions, CONFIG.subset, CONFIG.seed);
  if (typeof CONFIG.questionSet === 'string') questions = selectQuestionSet(questions, CONFIG.questionSet);

  // The official script has a prompt per question type and stops at a type
  // it does not know. Stop here, before a store is opened and a reader is called.
  if (!CONFIG.retrievalOnly && CONFIG.judgePrompts === 'official') {
    const unknown = new Set(
      questions.filter((q) => officialJudgeTemplate(q.question_type, isAbstention(q)) === null).map((q) => String(q.question_type)),
    );
    if (unknown.size > 0) {
      throw new HarnessError(`--judge-prompts official has no prompt for the question type ${[...unknown].join(', ')}`);
    }
  }

  const models = CONFIG.retrievalOnly
    ? `retrieval-only embedding=${CONFIG.embedding} variants=${searchVariants.map((variant) => variant.name).join(',')}`
    : `reader=${CONFIG.reader} reader-max-tokens=${CONFIG.readerMaxTokens} judge=${CONFIG.judge} protocol=${CONFIG.protocol} judge-prompts=${CONFIG.judgePrompts}`;
  console.log(`LongMemEval_S — mode=${CONFIG.mode} questions=${questions.length} topk=${CONFIG.topk} ${models}${CONFIG.mode === 'intelligence' ? ` llm=${CONFIG.llmModel} resolve=${CONFIG.resolve}` : ''}`);

  activeStore = await createBenchmarkStore(CONFIG);
  const svc = activeStore.service;
  await svc.connect();
  if (!svc.getEmbeddingService().isEnabled()) throw new Error('embeddings not enabled — set OPENAI_API_KEY');
  if (CONFIG.embedding === 'local') {
    // Without the model every turn would be stored without a vector.
    const probe = await svc.getEmbeddingService().probe();
    if (probe.status !== 'ok') {
      await svc.disconnect();
      throw new HarnessError(`the local embedding model is not available (${probe.error ?? probe.status}); pass --model-dir <dir> to download it`);
    }
  }
  if (CONFIG.rerank === 'local') {
    // Without the model every search would keep its fused order.
    if (!(await svc.getRerankProvider().prepare())) {
      await svc.disconnect();
      throw new HarnessError('the local rerank model is not available in --model-dir and could not be downloaded');
    }
    // The session is created here, not inside the time limit of the first searches.
    if (!(await warmUpRerank(svc.getRerankProvider()))) {
      await svc.disconnect();
      throw new HarnessError('the local rerank model gave no score in the warm-up');
    }
  }
  if (CONFIG.rerank !== undefined) {
    const model = rerankModel(svc);
    console.log(`rerank: ${CONFIG.rerank}${model ? ` (${model})` : ''}`);
  }
  if (CONFIG.rerank !== 'http' && process.env.RERANK_URL) {
    console.log('note: RERANK_URL is set and not used; --rerank http selects the endpoint');
  }
  const rerankCalls =
    CONFIG.rerank === 'http' || CONFIG.rerank === 'local'
      ? countRerankCalls(svc.getRerankProvider(), svc.getRerankProvider().timeoutMs ?? rerankTimeoutMs)
      : undefined;
  if (typeof CONFIG.embedCache === 'string') {
    embedCache = createEmbedCache(CONFIG.embedCache, svc.getEmbeddingService().getModel());
  }
  console.log(`vector store: ${activeStore.store}${CONFIG.dataDir ? ' (embedded)' : ''}`);
  console.log(`hybrid retrieval: ${svc.isHybridEnabled() ? 'ACTIVE' : 'inactive (dense only)'}`);

  const intel =
    CONFIG.mode === 'intelligence'
      ? new IntelligenceService(svc, new LLMService({ apiKey: process.env.OPENAI_API_KEY, model: CONFIG.llmModel }))
      : null;
  if (CONFIG.mode === 'intelligence' && !intel.isEnabled()) throw new Error('intelligence mode needs an LLM model');

  const records = [];
  let cursor = 0;
  async function worker() {
    for (;;) {
      const i = cursor++;
      if (i >= questions.length) return;
      records[i] = await runQuestion(svc, intel, questions[i], i, questions.length);
      // Persist incrementally so long runs survive interruption.
      if (i % 10 === 0) fs.writeFileSync(CONFIG.out, JSON.stringify({ config: publicConfig(), partial: true, records: records.filter(Boolean) }, null, 2));
    }
  }
  await Promise.all(Array.from({ length: CONFIG.concurrency }, () => worker()));

  // Metrics
  const done = records.filter(Boolean);
  const valid = done.filter((r) => !r.error);
  const byType = {};
  for (const r of done) {
    byType[r.question_type] ??= { n: 0, correct: 0 };
    byType[r.question_type].n++;
    if (r.correct) byType[r.question_type].correct++;
  }
  const coverage = Object.fromEntries(searchVariants.map((variant) => [variant.name, summarizeCoverage(done, variant.name)]));
  const searchLat = valid.map((r) => r.searchMs).sort((a, b) => a - b);
  const wallMs = Date.now() - RUN_STARTED_AT;
  const summary = {
    config: publicConfig(),
    // Wall-clock of the whole run — processing time is part of the result.
    timing: {
      startedAt: new Date(RUN_STARTED_AT).toISOString(),
      finishedAt: new Date().toISOString(),
      wallClockMinutes: Math.round(wallMs / 60000),
      avgSecondsPerQuestion: done.length ? Math.round(wallMs / 1000 / done.length) : 0,
    },
    n: done.length,
    errors: done.filter((r) => r.error).length,
    ...(CONFIG.retrievalOnly
      ? { retrievalOnly: true }
      : {
          accuracy: done.length ? done.filter((r) => r.correct).length / done.length : 0,
          perCategory: Object.fromEntries(
            Object.entries(byType).map(([k, v]) => [k, { n: v.n, accuracy: v.correct / v.n }])
          ),
        }),
    retrievalRecallAtK: valid.length ? valid.filter((r) => r.retrievalHit).length / valid.length : 0,
    avgContextTokens: valid.length ? Math.round(valid.reduce((a, r) => a + (r.contextTokensApprox ?? 0), 0) / valid.length) : 0,
    searchLatencyMs: { p50: percentile(searchLat, 50), p95: percentile(searchLat, 95) },
    // Per variant: how much of the evidence the search returned (coverage.mjs).
    coverage,
    eventTime: CONFIG.eventTime,
    contextOrder: CONFIG.contextOrder,
    // Sessions stored without a parsed date; returned memories of dated
    // sessions, and how many of them carry the session date as source time.
    ...(CONFIG.eventTime === 'on'
      ? {
          eventTimeMissing: valid.reduce((sum, r) => sum + (r.eventTimeMissing ?? 0), 0),
          eventTimeChecked: valid.reduce((sum, r) => sum + (r.eventTimeChecked ?? 0), 0),
          eventTimeMatched: valid.reduce((sum, r) => sum + (r.eventTimeMatched ?? 0), 0),
        }
      : {}),
    // The reader protocol, the set of judge prompts and the SHA-256 of their
    // templates (protocol.mjs), also when no reader and no judge ran.
    protocol: CONFIG.protocol,
    judgePrompts: CONFIG.judgePrompts,
    templateHashes: templateHashes(CONFIG.protocol, CONFIG.judgePrompts),
    ...(CONFIG.retrievalOnly
      ? { embedding: { provider: CONFIG.embedding, model: svc.getEmbeddingService().getModel() } }
      : {
          tokens: { reader: readerTokens, judge: judgeTokens },
          models: {
            reader: CONFIG.reader,
            judge: CONFIG.judge,
            llm: CONFIG.llmModel,
            snapshot: CONFIG.modelSnapshot,
          },
        }),
    // `unanswered` counts the searches that kept their fused order because the
    // provider gave no scores. `callMs` is the time of one rerank call, inside the search latency.
    ...(rerankCalls
      ? {
          rerank: {
            provider: CONFIG.rerank,
            ...(rerankModel(svc) ? { model: rerankModel(svc) } : {}),
            calls: rerankCalls.calls,
            unanswered: rerankCalls.unanswered,
            callMs: rerankCallMs(rerankCalls.ms),
          },
        }
      : {}),
    ...(embedCache ? { embedCache: { ...embedCache.stats } } : {}),
  };

  fs.writeFileSync(CONFIG.out, JSON.stringify({ summary, records: done }, null, 2));
  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
  // Accuracy is over every done question. An error record is stored with
  // correct false, so it counts as a miss. The error count is printed on its own.
  if (!CONFIG.retrievalOnly) {
    console.log(`accuracy: ${summary.accuracy} over ${summary.n} questions; errors count as misses`);
  }
  console.log(`errors: ${summary.errors}`);
  console.log(`\nraw results: ${publicPath(CONFIG.out)}`);

  await svc.disconnect();
}

function publicPath(value) {
  if (typeof value !== 'string' || value.length === 0) return value;
  return path.basename(value);
}

/**
 * The configuration without secrets and without local paths. The flags of the
 * retrieval coverage appear only when they were passed. `eventTime` and
 * `contextOrder` are always there, with their defaults `off` and `rank`, and
 * so are `protocol` and `judgePrompts`, with their defaults `v1` and
 * `equivalence`, and the hashes of their prompt templates. `rerank` is
 * always there as well, with its default `off`.
 */
function publicConfig() {
  const {
    surrealPass, data, out, dataDir,
    retrievalOnly, embedding, modelDir, rerank, embedCache: cacheDir, searchOpts, variants,
    ...rest
  } = CONFIG;
  const config = { ...rest, data: publicPath(data), out: publicPath(out), dataDir: publicPath(dataDir) };
  if (retrievalOnly) {
    // No reader and no judge ran; naming them would claim otherwise.
    for (const key of ['reader', 'judge', 'modelSnapshot']) delete config[key];
    if (CONFIG.mode !== 'intelligence') for (const key of ['llmModel', 'resolve']) delete config[key];
    config.retrievalOnly = true;
  }
  if (args.embedding !== undefined) config.embedding = embedding;
  if (modelDir !== undefined) config.modelDir = publicPath(modelDir);
  config.rerank = rerank ?? 'off';
  if (cacheDir !== undefined) config.embedCache = true;
  if (searchOpts !== undefined || variants !== undefined) {
    config.searchOptions = Object.fromEntries((searchVariants ?? []).map((variant) => [variant.name, variant.options]));
  }
  config.templateHashes = templateHashes(CONFIG.protocol, CONFIG.judgePrompts);
  return config;
}

async function main() {
  const modes = new Set(['substrate', 'intelligence', 'enriched']);
  // A retrieval-only run with local embeddings calls no endpoint that takes a key.
  const needsKey = !CONFIG.retrievalOnly || CONFIG.embedding !== 'local' || CONFIG.mode === 'intelligence';
  if (!CONFIG.data || (needsKey && !process.env.OPENAI_API_KEY)) {
    console.error('Usage: OPENAI_API_KEY=... node run.mjs --data longmemeval_s.json [--mode substrate|intelligence|enriched] [--subset N] [--seed 7] [--model-snapshot YYYY-MM-DD] [--categories a,b] [--concurrency 4] [--data-dir <dir>] [--search-opts \'<json>\'] [--event-time on|off] [--context-order rank|chronological] [--protocol v1|v2] [--judge-prompts equivalence|official] [--reader-max-tokens 700] [--provider-zdr on|off]');
    console.error('       node run.mjs --data longmemeval_s.json --retrieval-only --embedding local [--model-dir <dir>] [--embed-cache <dir>] [--variants <file>] [--rerank off|http|local]   (no OPENAI_API_KEY needed)');
    process.exit(1);
  }
  if (!modes.has(CONFIG.mode)) {
    console.error(`harness error: unknown mode ${CONFIG.mode}`);
    process.exit(20);
  }
  if (!BENCHMARK_STORES.includes(CONFIG.store)) {
    console.error(`harness error: unknown store ${CONFIG.store}`);
    process.exit(20);
  }
  try {
    searchVariants = validateRunConfig(CONFIG);
  } catch (e) {
    if (!(e instanceof HarnessError)) throw e;
    console.error(`harness error: ${e.message}`);
    process.exit(20);
  }
  await runMain();
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((e) => {
    if (e instanceof HarnessError) {
      console.error(`harness error: ${e.message}`);
      process.exit(20);
    }
    console.error('HARNESS FAILED:', e);
    process.exit(1);
  });
}
