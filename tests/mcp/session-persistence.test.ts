/**
 * Session persistence over MCP (K.10). Context survives a shell restart.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callTool, startEmbeddingStub, type EmbeddingStub } from '../helpers/mcp.js';
import { createMemory, mintToken, restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const NS = 'sess_persist';
const FACT = 'The atlas moth has a wingspan over 25 centimetres';
const QUERY = 'large moth wingspan';
const TURN = 'Remember the atlas moth wingspan fact for this chat.';

let stub: EmbeddingStub;
let server: ShellServer;
let rest: RestClient;
let token: string;
let sessionId = '';

beforeAll(async () => {
  stub = await startEmbeddingStub();
  server = await startShellServer({
    license: 'enterprise',
    env: { EMBEDDING_URL: stub.url, EMBEDDING_API_KEY: stub.apiKey },
  });
  rest = restClient(server);
  token = await mintToken('agent', { agentId: 'persist-agent', namespaceClaim: NS });
  await createMemory(rest, NS, FACT);
});

afterAll(async () => {
  await server?.stop();
  await stub?.close();
});

describe('session persistence (MCP)', () => {
  it('returns the same context after a restart', async () => {
    const started = await callTool(server, { token }, 'session_start', {
      sessionId: 'persist-1',
      contextQuery: QUERY,
      contextLimit: 5,
    });
    expect(started.isError, started.text).toBe(false);
    sessionId = started.data.sessionId as string;
    const added = await callTool(server, { token }, 'session_add_turn', {
      sessionId,
      role: 'user',
      content: TURN,
    });
    expect(added.isError, added.text).toBe(false);

    const before = await callTool(server, { token }, 'session_get_context', {
      sessionId,
      query: QUERY,
      limit: 5,
      historyLimit: 5,
    });
    expect(before.isError, before.text).toBe(false);
    expect(before.data.sessionHistory.length).toBeGreaterThan(0);
    expect(before.data.sessionHistory.some((turn: { content: string }) => turn.content === TURN)).toBe(true);
    expect(before.data.relevantMemories.length).toBeGreaterThan(0);
    const factHit = (before.data.relevantMemories as Array<{ content: string }>).some((hit) => hit.content === FACT);
    expect(factHit).toBe(true);

    await server.restart();

    const after = await callTool(server, { token }, 'session_get_context', {
      sessionId,
      query: QUERY,
      limit: 5,
      historyLimit: 5,
    });
    expect(after.isError, after.text).toBe(false);
    expect(after.data.relevantMemories).toEqual(before.data.relevantMemories);
    expect(after.data.sessionHistory).toEqual(before.data.sessionHistory);
  });
});