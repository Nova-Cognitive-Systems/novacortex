#!/usr/bin/env node
/**
 * Vault benchmark harness.
 *
 * `local` ranks the synthetic fixture with a deterministic hash embedding and
 * does not call the network. `legacy` and `shell` replace the namespace,
 * ingest chunks, and wait until search is semantic or hybrid with scored
 * hits before scoring. A text fallback exits as a harness error. Question
 * text and note paths stay out of the result and the log.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLegacyAdapter } from '../adapters/legacy.mjs';
import { createShellAdapter } from '../adapters/shell.mjs';
import { loadCorpus } from './corpus.mjs';
import { latencyPercentiles, scoreHits, summarize } from './score.mjs';

const HASH_MODEL = 'harness-hash-v1';
const HASH_DIM = 64;
const SEARCH_LIMIT = 100;

export function hashEmbed(text, dim = HASH_DIM) {
  const vector = new Float64Array(dim);
  const tokens = String(text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const token of tokens) {
    const digest = createHash('sha256').update(token).digest();
    const index = digest.readUInt32BE(0) % dim;
    const sign = (digest[4] & 1) === 1 ? 1 : -1;
    vector[index] += sign;
  }
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (norm === 0) return Array.from(vector);
  return Array.from(vector, (value) => value / norm);
}

function cosine(left, right) {
  let sum = 0;
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i++) sum += left[i] * right[i];
  return sum;
}

function cachedEmbed(text, cacheDir) {
  if (!cacheDir) return hashEmbed(text);
  const key = createHash('sha256').update(HASH_MODEL).update('\0').update(text).digest('hex');
  const file = path.join(cacheDir, `${key}.json`);
  if (fs.existsSync(file)) {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (stored?.model === HASH_MODEL && Array.isArray(stored.vector)) return stored.vector;
  }
  const vector = hashEmbed(text);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ model: HASH_MODEL, dim: vector.length, vector }));
  return vector;
}

function localSearch(query, chunkList, cacheDir) {
  const queryVector = cachedEmbed(query, cacheDir);
  const hits = chunkList.map((chunk) => ({
    noteId: chunk.noteId,
    chunkId: chunk.chunkId,
    score: cosine(queryVector, cachedEmbed(chunk.text, cacheDir)),
  }));
  hits.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.noteId < b.noteId) return -1;
    if (a.noteId > b.noteId) return 1;
    if (a.chunkId < b.chunkId) return -1;
    if (a.chunkId > b.chunkId) return 1;
    return 0;
  });
  return hits.slice(0, SEARCH_LIMIT);
}

function loadQuestions(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.questions;
  if (!Array.isArray(list)) throw new Error('questions file has no questions');
  return list.map((question) => {
    const expect = question.expect ?? question.expected ?? question.notes;
    if (typeof question.id !== 'string' || typeof question.type !== 'string' || !Array.isArray(expect)) {
      throw new Error(`question ${question.id ?? 'unknown'} is incomplete`);
    }
    if (typeof question.text !== 'string') throw new Error(`question ${question.id} is incomplete`);
    return { id: question.id, type: question.type, text: question.text, expect: expect.map(String) };
  });
}

function gitSha() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

function safeError(error) {
  const message = error instanceof Error ? error.message : 'harness error';
  return message.replace(/(?:[A-Za-z]:)?[/\\]\S+/g, '[path]');
}

export async function runVault(options) {
  const tier = options.tier;
  if (tier !== 'mini' && tier !== 'full') throw new Error('tier must be mini or full');
  const target = options.target;
  if (target !== 'local' && target !== 'legacy' && target !== 'shell') {
    throw new Error('target must be local, legacy or shell');
  }
  if (!options.questionsPath || !options.vaultPath || !options.namespace) {
    throw new Error('questions, vault and namespace are required');
  }
  const log = options.log ?? ((line) => console.log(line));
  if (options.enriched) log('enriched=1');
  const corpus = loadCorpus({
    vaultPath: options.vaultPath,
    manifestPath: options.manifestPath,
    tier,
  });
  const questions = loadQuestions(options.questionsPath);
  let search;
  let embedding;
  if (target === 'local') {
    embedding = { model: HASH_MODEL, dim: HASH_DIM };
    search = (query) => localSearch(query, corpus.chunkList, options.embedCache);
  } else {
    const factory = target === 'legacy' ? createLegacyAdapter : createShellAdapter;
    const adapter = factory({
      baseUrl: options.baseUrl,
      token: options.token,
      namespace: options.namespace,
    });
    await adapter.ingest(corpus.chunkList);
    const ready = await adapter.waitForSemantic({
      ...options.embedWait,
      chunks: corpus.chunkList.map((chunk) => ({ noteId: chunk.noteId, chunkId: chunk.chunkId })),
    });
    const profile = await adapter.embeddingProfile();
    embedding = { model: profile.model, dim: profile.dim, mode: ready.mode };
    search = (query) => adapter.search(query, SEARCH_LIMIT);
  }

  const scored = [];
  for (const question of questions) {
    const started = Date.now();
    const hits = await search(question.text);
    const latencyMs = Date.now() - started;
    const { hit5, rank } = scoreHits(hits, question.expect);
    scored.push({ id: question.id, type: question.type, hit5, rank, latencyMs });
    log(`id=${question.id} type=${question.type} hit5=${hit5 ? 1 : 0} rank=${rank ?? '-'} latencyMs=${latencyMs}`);
  }

  const result = {
    schema: 1,
    tier,
    gitSha: gitSha(),
    enriched: Boolean(options.enriched),
    embedding,
    corpus: {
      notes: corpus.notes,
      chunks: corpus.chunks,
      sensitivityMax: corpus.sensitivityMax,
    },
    questions: scored,
    summary: summarize(scored),
    latency: latencyPercentiles(scored.map((question) => question.latencyMs)),
  };
  if (options.out) {
    fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
    fs.writeFileSync(options.out, `${JSON.stringify(result, null, 2)}\n`);
  }
  return result;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[key] = true;
    else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  try {
    await runVault({
      questionsPath: typeof args.questions === 'string' ? args.questions : undefined,
      vaultPath: typeof args.vault === 'string' ? args.vault : undefined,
      manifestPath: typeof args.manifest === 'string' ? args.manifest : undefined,
      namespace: typeof args.namespace === 'string' ? args.namespace : undefined,
      tier: args.tier,
      target: args.target,
      enriched: args.enriched === true || args.enriched === 'true',
      embedCache: typeof args['embed-cache'] === 'string' ? args['embed-cache'] : undefined,
      out: typeof args.out === 'string' ? args.out : undefined,
      baseUrl: typeof args['base-url'] === 'string' ? args['base-url'] : undefined,
      token: typeof args.token === 'string' ? args.token : undefined,
    });
  } catch (error) {
    console.error(`harness error: ${safeError(error)}`);
    process.exit(20);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main();
}
