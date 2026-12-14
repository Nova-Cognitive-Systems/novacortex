/**
 * Legacy REST API adapter (v1.3.2-style root routes).
 */

function stripTrailingSlash(url) {
  return url.replace(/\/+$/, '');
}

function extractNoteId(memory) {
  const tags = memory?.metadata?.tags || memory?.tags || [];
  for (const t of tags) {
    if (typeof t === 'string' && t.startsWith('note:')) return t.slice(5);
  }
  return null;
}

/**
 * @param {string} baseUrl
 * @param {string} token
 * @param {{ noteId: string, chunkIndex: number, text: string }[]} chunks
 * @param {{ namespace: string }} opts
 */
export async function legacyIngestChunks(baseUrl, token, chunks, opts) {
  const root = stripTrailingSlash(baseUrl);
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Connection: 'close',
  };
  for (const chunk of chunks) {
    const res = await fetch(`${root}/memories`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        content: chunk.text,
        memoryType: 'semantic',
        namespace: opts.namespace,
        tags: [`note:${chunk.noteId}`, `chunk:${chunk.chunkIndex}`],
        metadata: { chunkIndex: chunk.chunkIndex, noteId: chunk.noteId },
      }),
    });
    if (!res.ok) {
      throw new Error(`legacy ingest failed ${res.status}: ${await res.text()}`);
    }
  }
}

/**
 * @param {string} baseUrl
 * @param {string} token
 * @param {string} query
 * @param {{ namespace: string, limit?: number }} opts
 */
export async function legacySearch(baseUrl, token, query, opts) {
  const root = stripTrailingSlash(baseUrl);
  const t0 = Date.now();
  const res = await fetch(`${root}/search`, {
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
    throw new Error(`legacy search failed ${res.status}: ${await res.text()}`);
  }
  const body = await res.json();
  return formatSearchBody(body, latencyMs);
}

/**
 * @param {{ noteId: string, score: number }[]} rankedChunks
 */
export function formatSearchBody(body, latencyMs) {
  const items = body.data || body.results || [];
  const rankedChunks = [];
  for (const item of items) {
    const memory = item.memory || item;
    const noteId = extractNoteId(memory);
    if (!noteId) continue;
    rankedChunks.push({ noteId, score: item.score ?? 0 });
  }
  rankedChunks.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.noteId.localeCompare(b.noteId);
  });
  return {
    mode: body.mode || 'unknown',
    rankedNoteIds: rankedChunks.map((r) => r.noteId),
    rankedChunks,
    latencyMs,
  };
}