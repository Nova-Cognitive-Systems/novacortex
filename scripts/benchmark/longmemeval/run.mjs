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
 * Store selection (`--store`, default from NOVACORTEX_VECTOR_STORE, else qdrant):
 *   --store qdrant   the dev DBs (SurrealDB + Qdrant) must be running; uses its
 *                    own SurrealDB database ("benchmark"/"longmemeval") and its
 *                    own Qdrant collection ("lme_bench" — created fresh, so
 *                    hybrid dense+BM25 is active).
 *   --store surreal  vectors live in SurrealDB too; Qdrant is neither needed nor
 *                    loaded. With `--data-dir <dir>` the embedded engine stores
 *                    everything under <dir>/db and no server is needed; without
 *                    it SURREALDB_URL is used. The vector dimension is taken
 *                    from the first embedding, not from a flag.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let MemoryType;
let IntelligenceService;
let LLMService;
let activeStore = null;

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

const CONFIG = {
  data: args.data,
  mode: args.mode ?? 'substrate', // substrate | intelligence | enriched
  subset: args.subset ? parseInt(args.subset, 10) : undefined,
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
  store: args.store ?? process.env.NOVACORTEX_VECTOR_STORE ?? 'qdrant', // qdrant | surreal
  dataDir: args['data-dir'] && args['data-dir'] !== 'true' ? args['data-dir'] : undefined, // surreal store only: embedded engine
  surrealUrl: process.env.SURREALDB_URL ?? 'ws://localhost:8000/rpc',
  surrealUser: process.env.SURREALDB_USER ?? 'root',
  surrealPass: process.env.SURREALDB_PASS ?? 'root',
  qdrantUrl: process.env.QDRANT_URL ?? 'http://localhost:6333',
  collection: args.collection ?? 'lme_bench',
  vectorSize: parseInt(args.vectorSize ?? process.env.QDRANT_VECTOR_SIZE ?? '1536', 10),
};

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

export const BENCHMARK_STORES = ['qdrant', 'surreal'];

/**
 * Store setup for one LongMemEval run. `config.store` selects the vector store:
 * `surreal` keeps the vectors in SurrealDB (embedded under `config.dataDir`, or
 * at `config.surrealUrl`) and never loads the Qdrant client; `qdrant` is the
 * legacy setup, which K.15 removes. Callers outside this process use the vault adapters.
 */
export async function createBenchmarkStore(config) {
  const store = config.store ?? 'qdrant';
  if (!BENCHMARK_STORES.includes(store)) throw new Error(`unknown store ${store} (expected ${BENCHMARK_STORES.join(' or ')})`);
  const core = await import(path.join(__dirname, '../../../packages/core/dist/index.js'));
  MemoryType = core.MemoryType;
  IntelligenceService = core.IntelligenceService;
  LLMService = core.LLMService;

  if (store === 'surreal') {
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
      embedding: {},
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

  const { QdrantClient } = await import('@qdrant/js-client-rest');
  const { Surreal } = await import('surrealdb');
  const service = new core.MemoryService({
    surrealdb: {
      url: config.surrealUrl,
      user: config.surrealUser,
      pass: config.surrealPass,
      namespace: 'benchmark',
      database: 'longmemeval',
    },
    qdrant: { url: config.qdrantUrl, collectionName: config.collection, vectorSize: config.vectorSize },
    embedding: {},
  });
  const qdrantRaw = new QdrantClient({ url: config.qdrantUrl, checkCompatibility: false });
  return { store, service, qdrantRaw, Surreal };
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

async function chat(model, system, user, counter, maxTokens = 512, endpoint = null) {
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
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          ...(/^(gpt-5|o[0-9])/.test(model)
            ? { max_completion_tokens: Math.max(maxTokens * 4, 2000), reasoning_effort: 'low' }
            : { temperature: 0, max_tokens: maxTokens }),
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      const data = await res.json();
      if (counter && data.usage) {
        counter.in += data.usage.prompt_tokens ?? 0;
        counter.out += data.usage.completion_tokens ?? 0;
      }
      return data.choices?.[0]?.message?.content ?? '';
    } catch (e) {
      if (attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
  return '';
}

// Reader protocol derived from the full miss-cause analysis (191 cases):
// quote-evidence-first, date anchoring, enumerate-then-count, prefer the
// newest value on conflict, never fill gaps with world knowledge.
async function readAnswer(question, questionDate, contextBlocks) {
  const system = `You are a helpful assistant answering questions from retrieved excerpts of your past conversation history with the user. Follow this protocol strictly:
1. EVIDENCE FIRST: before answering, identify and quote (briefly) the exact excerpt sentence(s) that support your answer, including any dates in [brackets].
2. DATES: anchor all time arithmetic to the explicit dates in the excerpts and the current date given below. Compute durations/orderings from those dates only — show the subtraction.
3. COUNTING: for "how many/which all" questions, first enumerate every distinct matching item from the excerpts as a list (no duplicates, only items matching the question's scope), then count the list.
4. UPDATES: if excerpts give conflicting values for the same fact, the value from the LATER date is the current one — answer with the newest value.
5. NO OUTSIDE KNOWLEDGE: never fill gaps with typical/estimated real-world values. If the excerpts do not contain the needed fact, reply exactly: "I do not have that information in my memory."
6. Finish with a line "Answer: <concise final answer>".`;
  const user = `Current date: ${questionDate}\n\nRetrieved history:\n${contextBlocks}\n\nQuestion: ${question}`;
  const full = await chat(CONFIG.reader, system, user, readerTokens, 700);
  // Judge sees the concise final line when present (protocol keeps reasoning above it).
  const match = full.match(/Answer:\s*([\s\S]*)$/i);
  return match ? match[1].trim() : full;
}

// Judge prompt modeled on the official LongMemEval GPT-4o judge
// (xiaowu0162/LongMemEval evaluate_qa.py): binary correctness, with the
// abstention variant for *_abs questions.
async function judgeAnswer(question, goldAnswer, hypothesis, isAbstention) {
  const system = 'You are an impartial grader. Reply with exactly "yes" or "no".';
  // Equivalence-aware grading (DISCLOSED deviation from the official judge):
  // numeric equivalence ("3 months" == "three months ago, on Nov 1"),
  // approximation markers ("approximately 4 months" == "4 months"), and
  // order equivalence for sequence answers. Substantive mismatches still fail.
  const user = isAbstention
    ? `The following question is unanswerable from the assistant's memory — the correct behavior is to acknowledge that the information is not available.\n\nQuestion: ${question}\n\nResponse: ${hypothesis}\n\nDoes the response correctly indicate that the information is not available (rather than fabricating an answer)? Answer yes or no.`
    : `Question: ${question}\n\nCorrect answer: ${goldAnswer}\n\nResponse: ${hypothesis}\n\nDoes the response contain the correct answer? Judge by substance, not wording: numerically equivalent values, the same value with qualifiers like "approximately"/"about", added correct detail (e.g. an exact date alongside the correct duration), and identical orderings count as correct. A different value, missing key information, or a different ordering counts as wrong. Answer yes or no.`;
  const verdict = (await chat(CONFIG.judge, system, user, judgeTokens, 4, { base: JUDGE_BASE, key: JUDGE_KEY })).trim().toLowerCase();
  return verdict.startsWith('yes');
}

// ---------------------------------------------------------------------------
// Engine setup
// ---------------------------------------------------------------------------
async function cleanupNamespace(ns) {
  if (CONFIG.keep) return;
  if (activeStore.cleanup) {
    try {
      await activeStore.cleanup(ns);
    } catch (e) {
      console.error(`[cleanup] surreal ${ns}: ${e.message}`);
    }
    return;
  }
  const { Surreal, qdrantRaw } = activeStore;
  const db = new Surreal();
  try {
    await db.connect(new URL(CONFIG.surrealUrl.replace(/^http/, 'ws')), {
      versionCheck: false,
      namespace: 'benchmark',
      database: 'longmemeval',
      authentication: { username: CONFIG.surrealUser, password: CONFIG.surrealPass },
    });
    await db.query('DELETE FROM memories WHERE namespace = $ns; DELETE FROM memory_relations WHERE fromNamespace = $ns OR toNamespace = $ns;', { ns });
    await db.close();
  } catch (e) {
    console.error(`[cleanup] surreal ${ns}: ${e.message}`);
  }
  try {
    await qdrantRaw.delete(CONFIG.collection, {
      wait: false,
      filter: { must: [{ key: 'namespace', match: { value: ns } }] },
    });
  } catch (e) {
    console.error(`[cleanup] qdrant ${ns}: ${e.message}`);
  }
}

// ---------------------------------------------------------------------------
// Per-question pipeline
// ---------------------------------------------------------------------------
const TURN_CAP = 2000;

async function ingestSubstrate(svc, q, ns) {
  const embedder = svc.getEmbeddingService();
  for (let s = 0; s < q.haystack_sessions.length; s++) {
    const date = q.haystack_dates[s] ?? '';
    const sessionId = q.haystack_session_ids[s] ?? `s${s}`;
    const turns = q.haystack_sessions[s]
      .filter((t) => t.content && t.content.trim())
      .map((t) => `[${date}] ${t.role}: ${t.content.slice(0, TURN_CAP)}`);
    if (turns.length === 0) continue;
    const vectors = await embedder.embedBatch(turns);
    for (let i = 0; i < turns.length; i++) {
      await svc.createMemory({
        content: turns[i],
        memoryType: MemoryType.EPISODIC,
        namespace: ns,
        tags: [sessionId],
        source: { type: 'conversation', sessionId, timestamp: new Date() },
        ...(vectors[i] ? { embedding: vectors[i] } : {}),
      });
    }
  }
}

async function ingestEnriched(svc, q, ns) {
  // Entry point for enriched ingestion. This ticket keeps the verbatim
  // substrate write so the measured substrate path stays the same.
  await ingestSubstrate(svc, q, ns);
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

async function runQuestion(svc, intel, q, index, total) {
  const ns = `lme_${q.question_id}`.replace(/[^a-zA-Z0-9_]/g, '_');
  const record = {
    question_id: q.question_id,
    question_type: q.question_type,
    abstention: String(q.question_id).endsWith('_abs'),
  };
  const t0 = Date.now();
  try {
    if (CONFIG.mode === 'intelligence') {
      await ingestIntelligence(svc, intel, q, ns);
    } else if (CONFIG.mode === 'enriched') {
      await ingestEnriched(svc, q, ns);
    } else {
      await ingestSubstrate(svc, q, ns);
    }
    record.ingestMs = Date.now() - t0;

    const tSearch = Date.now();
    const { results, mode } = await svc.searchByText(q.question, {
      namespace: ns,
      limit: CONFIG.topk,
      // Neighbor-turn expansion: the evidence session is almost always hit
      // (99.2% recall) — pull the surrounding turns so the answer-bearing
      // sentence lands in the reader window.
      expandTurns: CONFIG.expand,
      // Intelligence mode: superseded facts resolve to their chain tip
      // (deterministic, uses the typed supersedes edges).
      ...(CONFIG.mode === 'intelligence' ? { resolveToCurrent: true } : {}),
    });
    record.searchMs = Date.now() - tSearch;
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

    const context = results
      .map((r, i) => `[${i + 1}] ${r.memory.content}`)
      .join('\n');
    record.contextTokensApprox = Math.round((context.length + q.question.length) / 4);

    const hypothesis = await readAnswer(q.question, q.question_date, context || '(nothing retrieved)');
    record.hypothesis = hypothesis;
    record.correct = await judgeAnswer(q.question, q.answer, hypothesis, record.abstention);
  } catch (e) {
    record.error = e instanceof Error ? e.message : String(e);
    record.correct = false;
  } finally {
    await cleanupNamespace(ns);
  }
  record.totalMs = Date.now() - t0;
  const flag = record.error ? 'ERR' : record.correct ? 'ok ' : 'MISS';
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

  console.log(`LongMemEval_S — mode=${CONFIG.mode} questions=${questions.length} topk=${CONFIG.topk} reader=${CONFIG.reader} judge=${CONFIG.judge}${CONFIG.mode === 'intelligence' ? ` llm=${CONFIG.llmModel} resolve=${CONFIG.resolve}` : ''}`);

  activeStore = await createBenchmarkStore(CONFIG);
  const svc = activeStore.service;
  await svc.connect();
  if (!svc.getEmbeddingService().isEnabled()) throw new Error('embeddings not enabled — set OPENAI_API_KEY');
  console.log(`vector store: ${activeStore.store}${CONFIG.store === 'surreal' && CONFIG.dataDir ? ' (embedded)' : ''}`);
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
    accuracy: done.length ? done.filter((r) => r.correct).length / done.length : 0,
    perCategory: Object.fromEntries(
      Object.entries(byType).map(([k, v]) => [k, { n: v.n, accuracy: v.correct / v.n }])
    ),
    retrievalRecallAtK: valid.length ? valid.filter((r) => r.retrievalHit).length / valid.length : 0,
    avgContextTokens: valid.length ? Math.round(valid.reduce((a, r) => a + (r.contextTokensApprox ?? 0), 0) / valid.length) : 0,
    searchLatencyMs: { p50: percentile(searchLat, 50), p95: percentile(searchLat, 95) },
    tokens: { reader: readerTokens, judge: judgeTokens },
    models: {
      reader: CONFIG.reader,
      judge: CONFIG.judge,
      llm: CONFIG.llmModel,
      snapshot: CONFIG.modelSnapshot,
    },
  };

  fs.writeFileSync(CONFIG.out, JSON.stringify({ summary, records: done }, null, 2));
  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nraw results: ${publicPath(CONFIG.out)}`);

  await svc.disconnect();
}

function publicPath(value) {
  if (typeof value !== 'string' || value.length === 0) return value;
  return path.basename(value);
}

function publicConfig() {
  const { surrealPass, data, out, dataDir, ...rest } = CONFIG;
  return { ...rest, data: publicPath(data), out: publicPath(out), dataDir: publicPath(dataDir) };
}

async function main() {
  const modes = new Set(['substrate', 'intelligence', 'enriched']);
  if (!CONFIG.data || !process.env.OPENAI_API_KEY) {
    console.error('Usage: OPENAI_API_KEY=... node run.mjs --data longmemeval_s.json [--mode substrate|intelligence|enriched] [--subset N] [--seed 7] [--model-snapshot YYYY-MM-DD] [--categories a,b] [--concurrency 4] [--store qdrant|surreal] [--data-dir <dir>]');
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
  await runMain();
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().catch((e) => {
    console.error('HARNESS FAILED:', e);
    process.exit(1);
  });
}
