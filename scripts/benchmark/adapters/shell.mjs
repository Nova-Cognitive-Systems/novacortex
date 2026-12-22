/**
 * Shell adapter. Same relative memory routes as the legacy adapter.
 * A prefix belongs in the base URL the caller passes; this module does not add one.
 *
 * With `transport: 'mcp'` (or NOVACORTEX_BENCH_TRANSPORT=mcp) the store and
 * search calls of a run go through the MCP endpoint of the same server: the
 * tools memory_store and memory_search. The endpoint is `/mcp` at the root of
 * the origin of the base URL. Emptying the namespace and the readiness and
 * embedding checks stay on REST: they are not part of the tool surface.
 */
import { createRestAdapter, parseSearchHits } from './legacy.mjs';

const TRANSPORTS = ['rest', 'mcp'];
/** The largest page memory_search answers. */
const MCP_SEARCH_LIMIT = 100;

function mcpCaller(endpoint, token) {
  let nextId = 0;
  return async function callTool(name, args) {
    nextId += 1;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId, method: 'tools/call', params: { name, arguments: args } }),
    });
    if (!response.ok) throw new Error(`${name} failed ${response.status}`);
    const result = (await response.json())?.result;
    const text = result?.content?.[0]?.text;
    let data = null;
    try {
      data = typeof text === 'string' ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    // Only the error code: a message could repeat text of the corpus.
    if (!result || result.isError || !data) throw new Error(`${name} failed ${data?.code ?? 'without a result'}`);
    return data;
  };
}

export function createShellAdapter(options = {}) {
  const transport = options.transport ?? process.env.NOVACORTEX_BENCH_TRANSPORT ?? 'rest';
  if (!TRANSPORTS.includes(transport)) throw new Error('transport must be rest or mcp');
  const rest = createRestAdapter(options);
  if (transport === 'rest') return { ...rest, transport };

  const base = options.baseUrl ?? process.env.NOVACORTEX_URL;
  const callTool = mcpCaller(new URL('/mcp', base).href, options.token ?? process.env.NOVACORTEX_TOKEN);
  const { namespace } = options;
  return {
    ...rest,
    transport,
    async ingest(chunks) {
      // The REST ingest with no chunks empties the namespace and stores nothing.
      await rest.ingest([]);
      for (const chunk of chunks) {
        await callTool('memory_store', {
          content: chunk.text,
          memoryType: 'semantic',
          namespace,
          tags: [`note:${chunk.noteId}`, `chunk:${chunk.chunkId}`],
          source: { type: 'document', documentId: chunk.noteId },
        });
      }
    },
    async search(query, limit) {
      const found = await callTool('memory_search', {
        query,
        namespace,
        limit: Math.min(limit, MCP_SEARCH_LIMIT),
      });
      return parseSearchHits(found.memories ?? []);
    },
  };
}
