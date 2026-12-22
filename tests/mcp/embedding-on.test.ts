/**
 * MCP with the embedder on (C-21). A note stored through MCP is embedded by
 * the server, and a query that shares no word with it finds it. The embedder
 * is a local stand-in for an OpenAI-compatible endpoint; see tests/helpers/mcp.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShellAdapter } from '../../scripts/benchmark/adapters/shell.mjs';
import { callTool, startEmbeddingStub, type EmbeddingStub } from '../helpers/mcp.js';
import { mintToken, restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const NS = 'embed_on';
const NOTE = 'The cat sleeps on the sofa';
const QUERY = 'feline napping couch';
const OTHER = 'Ships leave the harbour at dawn';

let stub: EmbeddingStub;
let server: ShellServer;
let rest: RestClient;
let token: string;
let noteId = '';
let otherId = '';

function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
}

beforeAll(async () => {
  stub = await startEmbeddingStub();
  server = await startShellServer({
    license: 'enterprise',
    env: { EMBEDDING_URL: stub.url, EMBEDDING_API_KEY: stub.apiKey },
  });
  rest = restClient(server);
  token = await mintToken('agent', { agentId: 'embed-agent', namespaceClaim: NS });
});

afterAll(async () => {
  await server?.stop();
  await stub?.close();
});

describe('MCP with the embedder on', () => {
  it('embeds a note stored through memory_store', async () => {
    const before = stub.embedded;
    const stored = await callTool(server, { token }, 'memory_store', { content: NOTE, memoryType: 'semantic' });
    expect(stored.isError, stored.text).toBe(false);
    expect(stored.data.stored).toBe(true);
    expect(stored.data.namespace).toBe(NS);
    noteId = stored.data.id as string;
    expect(stub.embedded).toBeGreaterThan(before);

    const other = await callTool(server, { token }, 'memory_store', { content: OTHER, memoryType: 'semantic' });
    expect(other.isError, other.text).toBe(false);
    otherId = other.data.id as string;
  });

  it('finds the note with a semantic query that shares no word with it', async () => {
    expect(words(QUERY).filter((word) => words(NOTE).includes(word))).toEqual([]);
    // The substring search of the REST list finds nothing for these words.
    for (const word of words(QUERY)) {
      const lexical = await rest('GET', `/memories?namespace=${NS}&query=${word}`);
      expect(lexical.status).toBe(200);
      expect(lexical.body.count, word).toBe(0);
    }

    const found = await callTool(server, { token }, 'memory_search', { query: QUERY });
    expect(found.isError, found.text).toBe(false);
    expect(['dense', 'hybrid']).toContain(found.data.mode);
    expect(found.data.hint).toBeUndefined();
    expect(found.data.count).toBeGreaterThan(0);
    expect(found.data.memories[0].id).toBe(noteId);
    expect(found.data.memories[0].content).toBe(NOTE);
    expect(typeof found.data.memories[0].score).toBe('number');
  });

  it('embeds the new text on memory_update', async () => {
    const updated = await callTool(server, { token }, 'memory_update', {
      id: otherId,
      content: 'The invoice is due at the end of the quarter',
    });
    expect(updated.isError, updated.text).toBe(false);
    expect(updated.data.version).toBe(2);
    expect(updated.data.reEmbedded).toBe(true);

    const found = await callTool(server, { token }, 'memory_search', { query: 'billing deadline' });
    expect(found.isError, found.text).toBe(false);
    expect(['dense', 'hybrid']).toContain(found.data.mode);
    expect(found.data.memories[0].id).toBe(otherId);
  });

  it('says so when only the lexical search ran', async () => {
    stub.failing = true;
    try {
      const found = await callTool(server, { token }, 'memory_search', { query: 'sofa' });
      expect(found.isError, found.text).toBe(false);
      expect(found.data.mode).toBe('lexical');
      expect(found.data.hint).toMatch(/lexical/i);
      expect(found.data.memories.map((memory: { id: string }) => memory.id)).toEqual([noteId]);
    } finally {
      stub.failing = false;
    }
  });

  it('runs the store and search calls of the benchmark harness through MCP', async () => {
    const namespace = 'embed_bench';
    const adapter = createShellAdapter({
      baseUrl: server.restUrl,
      token: server.adminToken,
      namespace,
      transport: 'mcp',
    });
    expect(adapter.transport).toBe('mcp');
    await adapter.ingest([
      { noteId: 'n01', chunkId: 'n01#0', text: 'A kitten is dozing on the settee' },
      { noteId: 'n02', chunkId: 'n02#0', text: 'Payment is due before the deadline' },
    ]);
    const hits = await adapter.search(QUERY, 5);
    expect(hits[0]?.noteId).toBe('n01');
    expect(typeof hits[0]?.score).toBe('number');

    const stored = await rest('GET', `/memories?namespace=${namespace}`);
    expect(stored.body.count).toBe(2);
  });
});
