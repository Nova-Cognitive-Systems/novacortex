/**
 * New shell API adapter. Base URL is taken from the caller and may already
 * include the `/api/v1` prefix (C-02).
 */
import { formatSearchBody } from './legacy.mjs';

function stripTrailingSlash(url) {
  return url.replace(/\/+$/, '');
}

function searchPath(baseUrl) {
  const root = stripTrailingSlash(baseUrl);
  if (root.endsWith('/api/v1')) return `${root}/search`;
  return `${root}/api/v1/search`;
}

function memoriesPath(baseUrl) {
  const root = stripTrailingSlash(baseUrl);
  if (root.endsWith('/api/v1')) return `${root}/memories`;
  return `${root}/api/v1/memories`;
}

/**
 * @param {string} baseUrl
 * @param {string} token
 * @param {{ noteId: string, chunkIndex: number, text: string }[]} chunks
 * @param {{ namespace: string }} opts
 */
export async function shellIngestChunks(baseUrl, token, chunks, opts) {
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Connection: 'close',
  };
  const url = memoriesPath(baseUrl);
  for (const chunk of chunks) {
    const res = await fetch(url, {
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
      throw new Error(`shell ingest failed ${res.status}: ${await res.text()}`);
    }
  }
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