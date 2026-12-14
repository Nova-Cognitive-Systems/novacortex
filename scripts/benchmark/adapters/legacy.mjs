/**
 * Legacy REST adapter. Paths are relative to the base URL.
 * The base URL is the legacy origin (no prefix is added here).
 */

function joinUrl(base, suffix) {
  const root = String(base).replace(/\/+$/, '');
  return `${root}${suffix.startsWith('/') ? suffix : `/${suffix}`}`;
}

const READY_MODES = new Set(['semantic', 'hybrid']);
const RESET_PAGE_CAP = 100;

async function request(url, token, method, body) {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  return { status: response.status, ok: response.ok, payload };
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
    const score = row?.score;
    if (typeof score !== 'number' || !Number.isFinite(score)) continue;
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
  async function searchReport(query, limit, tags) {
    const { ok, status, payload } = await request(joinUrl(base, '/search'), auth, 'POST', {
      query,
      namespace,
      limit,
      ...(tags ? { tags } : {}),
    });
    if (!ok) throw new Error(`search failed ${status}`);
    return {
      hits: parseSearchHits(payload),
      mode: typeof payload?.mode === 'string' ? payload.mode : null,
    };
  }

  async function chunksAreScored(chunks) {
    for (const chunk of chunks) {
      const report = await searchReport('readiness', 5, [`chunk:${chunk.chunkId}`]);
      if (!READY_MODES.has(report.mode)) return false;
      if (!report.hits.some((hit) => hit.noteId === chunk.noteId)) return false;
    }
    return true;
  }

  return {
    async ingest(chunks) {
      const resetUrl = joinUrl(base, `/namespaces/${encodeURIComponent(namespace)}`);
      for (let page = 0; page < RESET_PAGE_CAP; page += 1) {
        const reset = await request(resetUrl, auth, 'DELETE');
        if (reset.status === 404) break;
        if (!reset.ok) throw new Error(`namespace reset failed ${reset.status}`);
        const deleted = reset.payload?.memoriesDeleted;
        if (typeof deleted !== 'number' || !Number.isFinite(deleted) || deleted < 0) {
          throw new Error('namespace reset did not report memoriesDeleted');
        }
        if (deleted === 0) break;
        if (page === RESET_PAGE_CAP - 1) {
          throw new Error('namespace reset stopped before the namespace was empty');
        }
      }
      for (const chunk of chunks) {
        const created = await request(joinUrl(base, '/memories'), auth, 'POST', {
          content: chunk.text,
          memoryType: 'semantic',
          namespace,
          tags: [`note:${chunk.noteId}`, `chunk:${chunk.chunkId}`],
          source: { type: 'document', documentId: chunk.noteId },
        });
        if (!created.ok) throw new Error(`ingest failed ${created.status}`);
      }
    },
    async search(query, limit) {
      return (await searchReport(query, limit)).hits;
    },
    async waitForSemantic(wait = {}) {
      const attempts = Number.isInteger(wait.attempts) && wait.attempts > 0 ? wait.attempts : 40;
      const delayMs = Number.isFinite(wait.delayMs) && wait.delayMs >= 0 ? wait.delayMs : 3000;
      const sleep = typeof wait.sleep === 'function'
        ? wait.sleep
        : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const chunks = Array.isArray(wait.chunks) ? wait.chunks : [];
      await request(joinUrl(base, '/memories/embeddings/generate'), auth, 'POST', {});
      let lastMode = null;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        const report = await searchReport('readiness', 1);
        lastMode = report.mode;
        const modeReady = READY_MODES.has(report.mode) && report.hits.length > 0;
        if (modeReady && (chunks.length === 0 || await chunksAreScored(chunks))) return report;
        if (attempt < attempts - 1 && delayMs > 0) await sleep(delayMs);
      }
      if (lastMode === 'text' || lastMode == null) throw new Error('search stayed on text fallback');
      throw new Error(`search stayed on ${lastMode} without scored hits`);
    },
    async embeddingProfile() {
      const { ok, status, payload } = await request(`${new URL(base).origin}/health`, auth, 'GET');
      if (!ok) throw new Error(`health failed ${status}`);
      const embeddings = payload?.search?.embeddings;
      const dimension = embeddings?.dimension;
      if (
        embeddings?.status !== 'ok'
        || typeof embeddings?.model !== 'string'
        || typeof dimension !== 'number'
      ) {
        throw new Error('server did not report a ready embedding model and dimension');
      }
      return { model: embeddings.model, dim: dimension };
    },
  };
}

export function createLegacyAdapter(options) {
  return createRestAdapter(options);
}
