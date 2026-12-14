#!/usr/bin/env node
/**
 * Vault retrieval benchmark harness (tier mini / full).
 * Does not log question text or note paths — ids and types only.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { legacyIngestChunks, legacySearch } from '../adapters/legacy.mjs';
import { shellIngestChunks, shellSearch } from '../adapters/shell.mjs';
import { loadMiniCorpus } from './corpus.mjs';
import { evaluateHit5, summarizeByType, percentile } from './score.mjs';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((a, i, all) =>
      a.startsWith('--')
        ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? 'true' : all[i + 1]]
        : []
    )
    .filter((p) => p.length)
);

function gitSha() {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim().slice(0, 12) : 'unknown';
}

function loadQuestions(path, tier) {
  const all = JSON.parse(fs.readFileSync(path, 'utf8'));
  const list = Array.isArray(all) ? all : all.questions;
  if (tier === 'mini') return list;
  return list;
}

async function main() {
  const questionsPath = args.questions;
  const vaultPath = args.vault;
  const namespace = args.namespace;
  const tier = args.tier || 'mini';
  const target = args.target || 'legacy';
  const outPath = args.out;

  if (!questionsPath || !vaultPath || !namespace || !outPath) {
    console.error(
      'Usage: node run.mjs --questions <path> --vault <path> --namespace <ns> --tier mini|full --target legacy|shell --out <json> [--manifest <path>]'
    );
    process.exit(20);
  }

  const baseUrl = process.env.NOVACORTEX_URL;
  const token = process.env.NOVACORTEX_TOKEN;
  if (!baseUrl || !token) {
    console.error('NOVACORTEX_URL and NOVACORTEX_TOKEN are required');
    process.exit(20);
  }

  const corpus = loadMiniCorpus({ vault: vaultPath, manifest: args.manifest });
  const questions = loadQuestions(questionsPath, tier);

  const ingest =
    target === 'shell'
      ? (chunks, opts) => shellIngestChunks(baseUrl, token, chunks, opts)
      : (chunks, opts) => legacyIngestChunks(baseUrl, token, chunks, opts);
  const search =
    target === 'shell'
      ? (q, opts) => shellSearch(baseUrl, token, q, opts)
      : (q, opts) => legacySearch(baseUrl, token, q, opts);

  await ingest(corpus.chunkList, { namespace });

  /** @type {{ id: string, type: string, hit5: boolean, rank: number, latencyMs: number }[]} */
  const qResults = [];
  const latencies = [];

  for (const q of questions) {
    const t0 = Date.now();
    const { rankedChunks, latencyMs } = await search(q.query, { namespace, limit: 12 });
    const { hit5, rank } = evaluateHit5(rankedChunks, q.expectedNotes);
    const ms = latencyMs ?? Date.now() - t0;
    latencies.push(ms);
    qResults.push({ id: q.id, type: q.type, hit5, rank, latencyMs: ms });
    console.log(`[bench] id=${q.id} type=${q.type} hit5=${hit5} rank=${rank}`);
  }

  const summary = summarizeByType(qResults);
  const doc = {
    schema: 1,
    tier,
    gitSha: gitSha(),
    embedding: { model: process.env.BENCH_EMBEDDING_MODEL || 'harness-default', dim: 0 },
    corpus: { notes: corpus.notes, chunks: corpus.chunks, sensitivityMax: corpus.sensitivityMax },
    questions: qResults,
    summary,
    latency: { p50: percentile(latencies, 50), p95: percentile(latencies, 95) },
  };

  fs.writeFileSync(outPath, JSON.stringify(doc, null, 2));
}

main().catch((e) => {
  console.error('HARNESS_ERROR', e instanceof Error ? e.message : String(e));
  process.exit(20);
});