/**
 * New shell API adapter. Base URL is taken from the caller and may already
 * include the `/api/v1` prefix (C-02).
 */
import { chunkCacheKey, readEmbedCache, mergeEmbedCache } from '../vault/embed-cache.mjs';
import { formatSearchBody, parseMemoryIdFromBody } from './legacy.mjs';
import { waitForIngestedVectorsReady } from './embed-ready.mjs';

function stripTrailingSlash(url) {
  return url.replace(/\/+$/, '');
}

function joinPath(baseUrl, suffix) {
  const root = stripTrailingSlash(baseUrl);
  const seg = suffix.startsWith('/') ? suffix.slice(1) : suffix;
  return `${root}/${seg}`;
}

const searchPath = (baseUrl) => joinPath(baseUrl, 'search');
const memoriesPath = (baseUrl) => joinPath(baseUrl, 'memories');

/**
 * @param {string} baseUrl
 * @param {string} token
 * @param {{ noteId: string, chunkIndex: number, text: string }[]} chunks
 * @param {{ namespace: string, enriched?: boolean, embedCacheDir?: string }} opts
 * @returns {Promise<import('./embed-ready.mjs').IngestedChunk[]>}
 */
export async function shellIngestChunks(baseUrl, token, chunks, opts) {
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Connection: 'close',
  };
  const url = memoriesPath(baseUrl);
  /** @type {import('./embed-ready.mjs').IngestedChunk[]} */
  const ingested = [];
  for (const chunk of chunks) {
    const key = chunkCacheKey(chunk);
    const cached = readEmbedCache(opts.embedCacheDir, key);
    const payload = {
      content: chunk.text,
      memoryType: 'semantic',
      namespace: opts.namespace,
      tags: [`note:${chunk.noteId}`, `chunk:${chunk.chunkIndex}`, ...(opts.enriched ? ['ingestion:enriched'] : ['ingestion:substrate'])],
      metadata: { chunkIndex: chunk.chunkIndex, noteId: chunk.noteId, ingestionMode: opts.enriched ? 'enriched' : 'substrate' },
    };
    const vectorOnIngest = Boolean(cached?.vector?.length);
    if (vectorOnIngest) {
      payload.embedding = cached.vector;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`shell ingest failed ${res.status}: ${await res.text()}`);
    }
    const body = await res.json();
    const memoryId = parseMemoryIdFromBody(body);
    if (!memoryId) throw new Error('shell ingest response missing memory id');
    ingested.push({ noteId: chunk.noteId, chunkIndex: chunk.chunkIndex, memoryId, vectorOnIngest });
    if (opts.embedCacheDir && vectorOnIngest) {
      mergeEmbedCache(opts.embedCacheDir, key, { vector: cached.vector, ready: true });
    }
  }
  return ingested;
}

/**
 * @param {string} baseUrl
 * @param {string} token
 * @param {string} namespace
 * @param {import('./embed-ready.mjs').IngestedChunk[]} ingested
 */
export async function shellWaitForEmbeddings(baseUrl, token, namespace, ingested) {
  return waitForIngestedVectorsReady(baseUrl, token, namespace, ingested, (q, o) =>
    shellSearch(baseUrl, token, q, o).then((r) => ({ mode: r.mode }))
  );
}

/**
 * @param {string} baseUrl
 * @param {string} token
 * @param {string} query
 * @param {{ namespace: string, limit?: number }} opts
 */
export async function shellSearch(baseUrl, token, query, opts) {
  const t0 = Date.now();
  const res = await fetch(searchPath(baseUrl), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Connection: 'close',
    },
    body: JSON.stringify({
      query,
      namespace: opts.namespace,
      limit: opts.limit ?? 10,
    }),
  });
  const latencyMs = Date.now() - t0;
  if (!res.ok) {
    throw new Error(`shell search failed ${res.status}: ${await res.text()}`);
  }
  const body = await res.json();
  return formatSearchBody(body, latencyMs);
}