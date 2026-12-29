#!/usr/bin/env node
// Model files that the tests read from the temp directory.
//
//   node scripts/ci/test-models.mjs key     key and paths for the Actions cache
//   node scripts/ci/test-models.mjs fetch   download what is missing, verify the rest
//
// The tests download the pinned models on their own when the files are not
// there. In CI the workflow restores them from a cache, runs `fetch`, and sets
// NOVACORTEX_TEST_MODEL_DOWNLOAD=off, so a test run needs no model host.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO = path.resolve(HERE, '..', '..');

/** Sources that carry `sha256: '<64 hex>'` pins. A file that a branch does not have yet is left out. */
export const PIN_SOURCES = [
  'packages/core/src/services/embedding-local.ts',
  'packages/core/src/services/recall/rerank-local.ts',
];

/** Directory names under the temp directory, as the test files use them. */
export const EMBEDDING_DIR = 'novacortex-pinned-e5';
export const RERANK_DIR = 'novacortex-pinned-rerank';

export function modelPins(repo = DEFAULT_REPO) {
  const pins = new Set();
  for (const source of PIN_SOURCES) {
    const file = path.join(repo, source);
    if (!existsSync(file)) continue;
    for (const match of readFileSync(file, 'utf8').matchAll(/sha256:\s*'([0-9a-f]{64})'/g)) pins.add(match[1]);
  }
  return [...pins].sort();
}

export function cacheKey(repo = DEFAULT_REPO) {
  const pins = modelPins(repo);
  if (pins.length === 0) throw new Error('no model pins found');
  return createHash('sha256').update(pins.join('\n')).digest('hex').slice(0, 32);
}

export function cachePaths(tmp = tmpdir()) {
  return { embedding: path.join(tmp, EMBEDDING_DIR), rerank: path.join(tmp, RERANK_DIR) };
}

async function fetchModels(repo) {
  const entry = path.join(repo, 'packages', 'core', 'dist', 'index.js');
  if (!existsSync(entry)) throw new Error(`${entry} is missing, build packages/core first`);
  const core = await import(pathToFileURL(entry).href);
  const paths = cachePaths();
  await core.downloadPinnedModel(paths.embedding);
  if (typeof core.downloadRerankModel === 'function' && Array.isArray(core.LOCAL_RERANK_MODELS)) {
    for (const model of core.LOCAL_RERANK_MODELS) {
      await core.downloadRerankModel(path.join(paths.rerank, 'models'), model.id);
    }
  }
}

async function main(argv) {
  const command = argv[0];
  const repoFlag = argv.indexOf('--repo');
  const repo = repoFlag >= 0 && argv[repoFlag + 1] ? path.resolve(argv[repoFlag + 1]) : DEFAULT_REPO;
  if (command === 'key') {
    const paths = cachePaths();
    process.stdout.write(`key=${cacheKey(repo)}\nembedding=${paths.embedding}\nrerank=${paths.rerank}\n`);
    return 0;
  }
  if (command === 'fetch') {
    await fetchModels(repo);
    return 0;
  }
  process.stderr.write('usage: test-models.mjs key|fetch [--repo <dir>]\n');
  return 2;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).then((code) => {
    process.exit(code);
  }, (error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
