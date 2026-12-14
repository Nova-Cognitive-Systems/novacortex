function stripTrailingSlash(url) {
  return url.replace(/\/+$/, '');
}

function joinPath(baseUrl, suffix) {
  const root = stripTrailingSlash(baseUrl);
  const seg = suffix.startsWith('/') ? suffix.slice(1) : suffix;
  return `${root}/${seg}`;
}

const READY_MODES = new Set(['semantic', 'hybrid', 'vector', 'fixture-lexical']);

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
 * @param {(query: string, opts: object) => Promise<{ mode: string }>} probeSearch
 */
export async function waitForEmbeddingsReady(baseUrl, token, namespace, probeSearch) {
  await requestEmbeddingBackfill(baseUrl, token);
  for (let attempt = 0; attempt < 120; attempt++) {
    const { mode } = await probeSearch('embedding readiness probe', {
      namespace,
      limit: 1,
    });
    if (READY_MODES.has(mode)) return mode;
    await sleep(250);
  }
  throw new Error(`embeddings not ready after ingest (last mode not in ${[...READY_MODES].join(', ')})`);
}