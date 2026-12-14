/**
 * Legacy REST adapter. Paths are relative to the base URL.
 * The base URL is the legacy origin (no prefix is added here).
 */

function joinUrl(base, suffix) {
  const root = String(base).replace(/\/+$/, '');
  return `${root}${suffix.startsWith('/') ? suffix : `/${suffix}`}`;
}

async function postJson(url, token, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`request failed ${response.status}`);
  const text = await response.text();
  if (!text) return null;
  return JSON.parse(text);
}

function noteIdFrom(row) {
  if (typeof row?.noteId === 'string' && row.noteId && !row.noteId.includes('/') && !row.noteId.includes('\\')) {
    return row.noteId;
  }
  const memory = row?.memory ?? row;
  const tags = memory?.metadata?.tags ?? memory?.tags ?? [];
  for (const tag of tags) {
    if (typeof tag !== 'string' || !tag.startsWith('note:')) continue;
    const id = tag.slice('note:'.length);
    if (id && !id.includes('/') && !id.includes('\\')) return id;
  }
  const documentId = memory?.metadata?.source?.documentId;
  if (typeof documentId === 'string' && documentId && !documentId.includes('/') && !documentId.includes('\\')) {
    return documentId;
  }
  return null;
}

export function parseSearchHits(payload) {
  const rows = Array.isArray(payload) ? payload : payload?.data ?? payload?.results ?? [];
  const hits = [];
  for (const row of rows) {
    const noteId = noteIdFrom(row);
    if (!noteId) continue;
    const score = typeof row?.score === 'number' && Number.isFinite(row.score) ? row.score : 0;
    hits.push({ noteId, score });
  }
  return hits;
}

export function createRestAdapter({ baseUrl, token, namespace } = {}) {
  const base = baseUrl ?? process.env.NOVACORTEX_URL;
  const auth = token ?? process.env.NOVACORTEX_TOKEN;
  if (!base) throw new Error('NOVACORTEX_URL is required');
  if (!auth) throw new Error('NOVACORTEX_TOKEN is required');
  if (!namespace) throw new Error('namespace is required');
  return {
    async ingest(chunks) {
      for (const chunk of chunks) {
        await postJson(joinUrl(base, '/memories'), auth, {
          content: chunk.text,
          memoryType: 'semantic',
          namespace,
          tags: [`note:${chunk.noteId}`, `chunk:${chunk.chunkId}`],
          source: { type: 'document', documentId: chunk.noteId },
        });
      }
    },
    async search(query, limit) {
      const payload = await postJson(joinUrl(base, '/search'), auth, {
        query,
        namespace,
        limit,
      });
      return parseSearchHits(payload);
    },
  };
}

export function createLegacyAdapter(options) {
  return createRestAdapter(options);
}
