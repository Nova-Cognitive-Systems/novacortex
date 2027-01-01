/**
 * The option `profile` of the MCP tool `memory_search` (K.25). With it the
 * tool returns, after the ranked hits, the profile memories of the searched
 * namespace that fit the query, marked as such. The option needs one
 * namespace. It adds no tool.
 *
 * The shell runs in this process with a local stand-in for the embedding
 * endpoint (tests/helpers/mcp.ts). All fixtures are synthetic.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callTool, listTools, startEmbeddingStub, type EmbeddingStub, type ToolReply } from '../helpers/mcp.js';
import { mintToken, restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const A = 'mcp_profile_alpha';
const B = 'mcp_profile_beta';
/** Shares no word with a profile memory, so the vectors alone order the group. */
const QUERY = 'kitten dozing';

const TURN_A = 'We talked about a kitten that was dozing in a basket.';
const PROFILE_A1 = "The user of A has a cat that sleeps on the sofa.";
const PROFILE_A2 = 'The user of A pays each invoice before its deadline.';
const PROFILE_B = 'The feline of B is napping on the settee in the hall.';

let stub: EmbeddingStub;
let server: ShellServer;
let rest: RestClient;
let boundA: string;
const ids = { turnA: '', profileA1: '', profileA2: '', turnB: '', profileB: '' };

async function store(namespace: string, content: string, tags: string[] = []): Promise<string> {
  const reply = await rest('POST', '/memories', {
    body: { content, memoryType: tags.includes('profile') ? 'semantic' : 'episodic', namespace, tags },
  });
  expect(reply.status, reply.text).toBe(201);
  return reply.body.id.id as string;
}

interface Hit {
  id: string;
  namespace: string;
  content: string;
  score?: number;
  layer?: string;
  tags: string[];
}
const hits = (reply: ToolReply): Hit[] => reply.data.memories as Hit[];
const profileHits = (reply: ToolReply): Hit[] => hits(reply).filter((hit) => hit.layer === 'profile');

function expectInvalid(reply: ToolReply, label: string): void {
  expect(reply.status, label).toBe(200);
  expect(reply.isError, label).toBe(true);
  expect(Object.keys(reply.data).sort(), label).toEqual(['code', 'hint', 'message']);
  expect(reply.data.code, label).toBe('invalid_params');
}

beforeAll(async () => {
  stub = await startEmbeddingStub();
  server = await startShellServer({
    license: 'enterprise',
    env: { EMBEDDING_URL: stub.url, EMBEDDING_API_KEY: stub.apiKey },
  });
  rest = restClient(server);
  ids.turnA = await store(A, TURN_A);
  await store(A, 'Ships leave the harbour at dawn.');
  ids.profileA1 = await store(A, PROFILE_A1, ['profile', 'profile:fact']);
  ids.profileA2 = await store(A, PROFILE_A2, ['profile', 'profile:habit']);
  ids.turnB = await store(B, 'A kitten was dozing in the garden of the neighbours.');
  ids.profileB = await store(B, PROFILE_B, ['profile']);
  boundA = await mintToken('admin-readonly', { namespaceClaim: A });
}, 120_000);

afterAll(async () => {
  await server?.stop();
  await stub?.close();
});

describe('memory_search with `profile`', () => {
  it('returns the profile group after the ranked hits, marked', async () => {
    const reply = await callTool(server, {}, 'memory_search', { query: QUERY, namespace: A, limit: 1, profile: 3 });
    expect(reply.isError, reply.text).toBe(false);
    expect(['dense', 'hybrid']).toContain(reply.data.mode);
    const found = hits(reply);
    expect(found.map((hit) => hit.id)).toEqual([ids.turnA, ids.profileA1, ids.profileA2]);
    expect(reply.data.count).toBe(3);
    expect(typeof found[0]!.score).toBe('number');
    expect(found[0]).not.toHaveProperty('layer');
    for (const hit of found.slice(1)) {
      expect(hit.layer).toBe('profile');
      expect(hit).not.toHaveProperty('score');
      expect(hit.namespace).toBe(A);
      expect(hit.tags).toContain('profile');
    }

    const one = await callTool(server, {}, 'memory_search', { query: QUERY, namespace: A, limit: 1, profile: 1 });
    expect(hits(one).map((hit) => hit.id)).toEqual([ids.turnA, ids.profileA1]);
  });

  it('gives a token bound to a namespace only its own', async () => {
    const reply = await callTool(server, { token: boundA }, 'memory_search', { query: QUERY, limit: 5, profile: 20 });
    expect(reply.isError, reply.text).toBe(false);
    expect(hits(reply).every((hit) => hit.namespace === A)).toBe(true);
    expect(profileHits(reply).map((hit) => hit.id)).toEqual([ids.profileA1, ids.profileA2]);
    expect(reply.text).not.toContain(ids.profileB);
    expect(reply.text).not.toContain('feline of B');

    const named = await callTool(server, { token: boundA }, 'memory_search', {
      query: QUERY, namespace: B, limit: 5, profile: 20,
    });
    expect(named.isError).toBe(true);
    expect(named.text).not.toContain('feline of B');
  });

  it('searches the namespace of the URL without naming it', async () => {
    const reply = await callTool(server, { namespace: B }, 'memory_search', { query: QUERY, limit: 1, profile: 5 });
    expect(reply.isError, reply.text).toBe(false);
    expect(hits(reply).map((hit) => hit.id)).toEqual([ids.turnB, ids.profileB]);
    expect(hits(reply)[1]!.layer).toBe('profile');
  });

  it('answers an unbound caller that names no namespace with an invalid-parameters error', async () => {
    const embedded = stub.embedded;
    for (const profile of [1, 3, 20]) {
      const reply = await callTool(server, {}, 'memory_search', { query: QUERY, limit: 5, profile });
      expectInvalid(reply, `profile ${profile}`);
      expect(reply.data.message).toContain('`profile`');
      expect(reply.data.message).toContain('`namespace`');
    }
    // The query was not embedded: no search ran.
    expect(stub.embedded).toBe(embedded);

    // With 0 the tool searches every namespace, as without the field.
    const zero = await callTool(server, {}, 'memory_search', { query: QUERY, limit: 5, profile: 0 });
    const unset = await callTool(server, {}, 'memory_search', { query: QUERY, limit: 5 });
    expect(zero.isError, zero.text).toBe(false);
    expect(hits(zero).map((hit) => [hit.namespace, hit.id, hit.score])).toEqual(
      hits(unset).map((hit) => [hit.namespace, hit.id, hit.score]),
    );
    expect(new Set(hits(unset).map((hit) => hit.namespace)).size).toBeGreaterThan(1);
  });

  it('refuses a value outside 0 to 20 and a value that is not an integer', async () => {
    for (const profile of [21, -1, 1.5, '3', null]) {
      const reply = await callTool(server, {}, 'memory_search', { query: QUERY, namespace: A, profile });
      expectInvalid(reply, `profile ${String(profile)}`);
      expect(reply.data.message).toContain('`profile`');
    }
  });

  it('without the field returns what it returned before', async () => {
    const reply = await callTool(server, {}, 'memory_search', { query: QUERY, namespace: A, limit: 5 });
    expect(reply.isError, reply.text).toBe(false);
    // A profile memory is a ranked hit like every other memory.
    expect(hits(reply)).toHaveLength(4);
    expect(hits(reply).map((hit) => hit.id)).toEqual(expect.arrayContaining([ids.turnA, ids.profileA1, ids.profileA2]));
    for (const hit of hits(reply)) {
      expect(hit).not.toHaveProperty('layer');
      expect(typeof hit.score).toBe('number');
    }
    expect(profileHits(reply)).toEqual([]);
  });

  it('adds a field to the search tool and no tool', async () => {
    const tools = (await listTools(server)) as Array<{
      name: string;
      inputSchema: { properties: Record<string, Record<string, unknown>>; required?: string[] };
    }>;
    expect(tools).toHaveLength(15);
    // The ingest tool is listed and answers that it is not available, as before.
    const ingest = await callTool(server, {}, 'memory_ingest', {
      messages: [{ role: 'user', content: 'I always drink oolong tea.' }],
      namespace: A,
    });
    expect(ingest.isError).toBe(true);
    expect(ingest.data.code).toBe('not_available');
    const search = tools.find((tool) => tool.name === 'memory_search')!;
    const field = search.inputSchema.properties['profile'];
    expect(field).toBeDefined();
    expect(field!['type']).toBe('integer');
    expect(field!['minimum']).toBe(0);
    expect(field!['maximum']).toBe(20);
    expect(field!['default']).toBe(0);
    expect(search.inputSchema.required ?? []).not.toContain('profile');
    for (const tool of tools.filter((entry) => entry.name !== 'memory_search')) {
      expect(Object.keys(tool.inputSchema.properties ?? {}), tool.name).not.toContain('profile');
    }
  });
});
