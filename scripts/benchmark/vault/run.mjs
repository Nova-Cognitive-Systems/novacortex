#!/usr/bin/env node
/**
 * Vault retrieval benchmark harness (tier mini / full).
 * Does not log question text or note paths — ids and types only.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  legacyIngestChunks,
  legacySearch,
  legacyWaitForEmbeddings,
  fetchEmbeddingFromHealth,
} from '../adapters/legacy.mjs';
import { fetchMemoryEmbedding } from '../adapters/embed-ready.mjs';
import { shellIngestChunks, shellSearch, shellWaitForEmbeddings } from '../adapters/shell.mjs';
import { chunkCacheKey, mergeEmbedCache } from './embed-cache.mjs';
import { loadMiniCorpus } from './corpus.mjs';
import { evaluateHit5, summarizeByType, percentile } from './score.mjs';
import { searchForHit5 } from './retrieve.mjs';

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

function flagEnabled(v) {
  return v === 'true' || v === true;
}

async function persistEmbeddingsToCache(baseUrl, token, namespace, chunkList, ingested, embedCacheDir, ingestionMode) {
  if (!embedCacheDir) return;
  const byMemoryId = new Map(ingested.map((i) => [i.memoryId, i]));
  for (const chunk of chunkList) {
    const key = chunkCacheKey(chunk);
    const ing = [...byMemoryId.values()].find((i) => i.noteId === chunk.noteId && i.chunkIndex === chunk.chunkIndex);
    if (!ing) continue;
    const vector = await fetchMemoryEmbedding(baseUrl, token, namespace, ing.memoryId);
    if (vector?.length) {
      mergeEmbedCache(embedCacheDir, key, { vector, ready: true, ingestionMode });
    } else {
      mergeEmbedCache(embedCacheDir, key, { ready: true, ingestionMode });
    }
  }
}

async function main() {
  const questionsPath = args.questions;
  const vaultPath = args.vault;
  const namespace = args.namespace;
  const tier = args.tier || 'mini';
  const target = args.target || 'legacy';
  const outPath = args.out;
  const enriched = flagEnabled(args.enriched);
  const embedCacheDir = args['embed-cache'] && args['embed-cache'] !== 'true' ? args['embed-cache'] : undefined;

  if (!questionsPath || !vaultPath || !namespace || !outPath) {
    console.error(
      'Usage: node run.mjs --questions <path> --vault <path> --namespace <ns> --tier mini|full --target legacy|shell --out <json> [--manifest <path>] [--enriched] [--embed-cache <dir>]'
    );
    process.exit(20);
  }

  const baseUrl = process.env.NOVACORTEX_URL;
  const token = process.env.NOVACORTEX_TOKEN;
  if (!baseUrl || !token) {
    console.error('NOVACORTEX_URL and NOVACORTEX_TOKEN are required');
    process.exit(20);
  }

  const corpus = loadMiniCorpus({ vault: vaultPath, manifest: args.manifest, enriched });
  const questions = loadQuestions(questionsPath, tier);

  const ingestOpts = { namespace, enriched, embedCacheDir };
  const ingest =
    target === 'shell'
      ? (chunks, opts) => shellIngestChunks(baseUrl, token, chunks, opts)
      : (chunks, opts) => legacyIngestChunks(baseUrl, token, chunks, opts);
  const search =
    target === 'shell'
      ? (q, opts) => shellSearch(baseUrl, token, q, opts)
      : (q, opts) => legacySearch(baseUrl, token, q, opts);
  const waitEmbeds =
    target === 'shell'
      ? (ing) => shellWaitForEmbeddings(baseUrl, token, namespace, ing)
      : (ing) => legacyWaitForEmbeddings(baseUrl, token, namespace, ing);

  const ingested = await ingest(corpus.chunkList, ingestOpts);
  const postIngestMode = await waitEmbeds(ingested);
  await persistEmbeddingsToCache(baseUrl, token, namespace, corpus.chunkList, ingested, embedCacheDir, corpus.ingestionMode);

  const embeddingMeta = await fetchEmbeddingFromHealth(baseUrl);
  const embedding = {
    ...(embeddingMeta.model ? { model: embeddingMeta.model } : {}),
    ...(embeddingMeta.dim != null ? { dim: embeddingMeta.dim } : {}),
  };

  /** @type {{ id: string, type: string, hit5: boolean, rank: number, latencyMs: number, retrievalMode: string }[]} */
  const qResults = [];
  const latencies = [];

  for (const q of questions) {
    const { rankedChunks, mode, latencyMs } = await searchForHit5(
      (query, o) => search(query, o),
      q.query,
      { namespace }
    );
    const { hit5, rank } = evaluateHit5(rankedChunks, q.expectedNotes);
    latencies.push(latencyMs);
    qResults.push({
      id: q.id,
      type: q.type,
      hit5,
      rank,
      latencyMs,
      retrievalMode: mode,
    });
    console.log(`[bench] id=${q.id} type=${q.type} hit5=${hit5} rank=${rank} mode=${mode}`);
  }

  const summary = summarizeByType(qResults);
  const doc = {
    schema: 1,
    tier,
    gitSha: gitSha(),
    ingestionMode: corpus.ingestionMode,
  };
  if (embedCacheDir) doc.embedCacheUsed = true;
  if (postIngestMode) doc.postIngestRetrievalMode = postIngestMode;
  if (Object.keys(embedding).length > 0) doc.embedding = embedding;
  Object.assign(doc, {
    corpus: { notes: corpus.notes, chunks: corpus.chunks, sensitivityMax: corpus.sensitivityMax },
    questions: qResults,
    summary,
    latency: { p50: percentile(latencies, 50), p95: percentile(latencies, 95) },
  });

  fs.writeFileSync(outPath, JSON.stringify(doc, null, 2));
}

main().catch((e) => {
  console.error('HARNESS_ERROR', e instanceof Error ? e.message : String(e));
  process.exit(20);
});