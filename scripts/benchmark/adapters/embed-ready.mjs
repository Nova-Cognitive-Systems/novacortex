function stripTrailingSlash(url) {
  return url.replace(/\/+$/, '');
}

function joinPath(baseUrl, suffix) {
  const root = stripTrailingSlash(baseUrl);
  const seg = suffix.startsWith('/') ? suffix.slice(1) : suffix;
  return `${root}/${seg}`;
}

const TEXT_MODES = new Set(['substring', 'text', 'unknown']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {string} baseUrl
 */
export async function fetchEmbeddingFromHealth(baseUrl) {
  const root = stripTrailingSlash(baseUrl);
  try {
    const res = await fetch(`${root}/health`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { model: null, dim: null };
    const body = await res.json();
    const emb = body.search?.embeddings;
    if (!emb) return { model: null, dim: null };
    return {
      model: emb.model ?? null,
      dim: typeof emb.dimension === 'number' ? emb.dimension : null,
    };
  } catch {
    return { model: null, dim: null };
  }
}

/**
 * @param {string} baseUrl
 * @param {string} token
 */
export async function requestEmbeddingBackfill(baseUrl, token) {
  const url = joinPath(baseUrl, 'memories/embeddings/generate');
  try {
    await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Connection: 'close',
      },
      body: '{}',
    });
  } catch {
    // optional endpoint
  }
}

/**
 * @param {string} baseUrl
 * @param {string} token
 * @param {string} namespace
 * @param {string} memoryId
 */
async function fetchMemoryJson(baseUrl, token, namespace, memoryId) {
  const url = joinPath(baseUrl, `memories/${encodeURIComponent(namespace)}/${encodeURIComponent(memoryId)}`);
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Connection: 'close' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  return res.json();
}

export async function fetchMemoryHasVector(baseUrl, token, namespace, memoryId) {
  try {
    const mem = await fetchMemoryJson(baseUrl, token, namespace, memoryId);
    return Array.isArray(mem?.embedding) && mem.embedding.length > 0;
  } catch {
    return false;
  }
}

export async function fetchMemoryEmbedding(baseUrl, token, namespace, memoryId) {
  try {
    const mem = await fetchMemoryJson(baseUrl, token, namespace, memoryId);
    return Array.isArray(mem?.embedding) && mem.embedding.length ? mem.embedding : null;
  } catch {
    return null;
  }
}

/**
 * @typedef {{ noteId: string, chunkIndex: number, memoryId: string, vectorOnIngest: boolean }} IngestedChunk
 */

/**
 * Wait until every ingested memory that did not ship with a vector has one stored.
 * @param {string} baseUrl
 * @param {string} token
 * @param {string} namespace
 * @param {IngestedChunk[]} ingested
 * @param {(query: string, opts: object) => Promise<{ mode: string }>} probeSearch
 */
export async function waitForIngestedVectorsReady(baseUrl, token, namespace, ingested, probeSearch) {
  const needsPoll = ingested.filter((i) => !i.vectorOnIngest);
  if (needsPoll.length === 0) {
    const { mode } = await probeSearch('readiness', { namespace, limit: 1 });
    if (TEXT_MODES.has(mode)) {
      throw new Error(`ingest had vectors but search mode is still text-like: ${mode}`);
    }
    return mode;
  }

  await requestEmbeddingBackfill(baseUrl, token);

  for (let attempt = 0; attempt < 120; attempt++) {
    let ready = 0;
    for (const item of needsPoll) {
      const has = await fetchMemoryHasVector(baseUrl, token, namespace, item.memoryId);
      if (has) ready += 1;
    }
    if (ready === needsPoll.length) {
      const { mode } = await probeSearch('readiness', { namespace, limit: 1 });
      if (TEXT_MODES.has(mode)) {
        await sleep(250);
        continue;
      }
      return mode;
    }
    await sleep(250);
  }
  throw new Error('ingested memories still lack stored vectors after ingest/backfill wait');
}

/** @deprecated use waitForIngestedVectorsReady */
export async function waitForEmbeddingsReady(baseUrl, token, namespace, probeSearch) {
  return waitForIngestedVectorsReady(baseUrl, token, namespace, [], probeSearch);
}