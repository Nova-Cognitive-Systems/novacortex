/**
 * Readable errors over MCP. A tool answers invalid parameters with
 * `{code, message, hint}` and names the field. The schemas are strict, and the
 * tool list shows the same schemas the server validates with.
 *
 * The second part pins two rules of the tool contract: an id is found by its
 * full form and by its suffix, and a supersedes relation invalidates the
 * previous version.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callTool, listTools, mcpRequest, type ToolReply } from '../helpers/mcp.js';
import { mintToken, restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const NS = 'errors_ns';

let server: ShellServer;
let rest: RestClient;
let token: string;

function expectError(reply: ToolReply, code: string, label: string): void {
  expect(reply.status, label).toBe(200);
  expect(reply.isError, label).toBe(true);
  expect(Object.keys(reply.data).sort(), label).toEqual(['code', 'hint', 'message']);
  expect(reply.data.code, label).toBe(code);
  expect(reply.data.message.length, label).toBeGreaterThan(0);
  expect(reply.data.hint.length, label).toBeGreaterThan(0);
}

async function store(content: string): Promise<string> {
  const reply = await callTool(server, { token }, 'memory_store', { content, memoryType: 'semantic' });
  expect(reply.isError, reply.text).toBe(false);
  return reply.data.id as string;
}

beforeAll(async () => {
  server = await startShellServer({ license: 'enterprise' });
  rest = restClient(server);
  token = await mintToken('agent', { agentId: 'errors-agent', namespaceClaim: NS });
});

afterAll(async () => {
  await server?.stop();
});

describe('MCP errors', () => {
  it('names the field of an invalid parameter', async () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['memory_store', { memoryType: 'semantic' }, 'content'],
      ['memory_store', { content: 42, memoryType: 'semantic' }, 'content'],
      ['memory_store', { content: 'a fact', memoryType: 'imaginary' }, 'memoryType'],
      ['memory_store', { content: 'a fact', memoryType: 'semantic', salience: 11 }, 'salience'],
      ['memory_store', { content: 'a fact', memoryType: 'semantic', entities: [{ name: 'x', type: 'planet' }] }, 'entities.0.type'],
      ['memory_search', {}, 'query'],
      ['memory_search', { query: 'a fact', limit: 0 }, 'limit'],
      ['memory_recall', {}, 'id'],
      ['memory_relate', { fromId: 'a', toId: 'b', relationType: 'befriends' }, 'relationType'],
      ['memory_update', { id: 'a', salience: 'high' }, 'salience'],
      ['memory_wakeup', { depth: 'deep' }, 'depth'],
      ['memory_ingest', { messages: [{ role: 'narrator', content: 'x' }] }, 'messages.0.role'],
      ['session_add_turn', { sessionId: 's', role: 'user' }, 'content'],
      ['session_get_context', { sessionId: 's' }, 'query'],
    ];
    for (const [tool, args, field] of cases) {
      const reply = await callTool(server, { token }, tool, args);
      const label = `${tool} ${field}`;
      expectError(reply, 'invalid_params', label);
      expect(reply.data.message, label).toContain(`\`${field}\``);
    }
  });

  it('refuses a parameter the schema does not know', async () => {
    const tools = await listTools(server, { token });
    expect(tools).toHaveLength(15);
    for (const tool of tools as Array<{ name: string; inputSchema: Record<string, unknown> }>) {
      expect(tool.inputSchema['type'], tool.name).toBe('object');
      expect(tool.inputSchema['additionalProperties'], tool.name).toBe(false);
      const reply = await callTool(server, { token }, tool.name, { surprise: true });
      expectError(reply, 'invalid_params', tool.name);
      expect(reply.data.message, tool.name).toContain('`surprise`');
    }
  });

  it('does not repeat a value of the call in the error', async () => {
    const reply = await callTool(server, { token }, 'memory_store', {
      content: 'CONTENT_MARKER_41c7 must not come back',
      memoryType: 'semantic',
      salience: 99,
    });
    expectError(reply, 'invalid_params', 'marker');
    expect(reply.text).not.toContain('CONTENT_MARKER_41c7');
  });

  it('answers an unknown tool and an unknown id in the same form', async () => {
    const unknownTool = await callTool(server, { token }, 'memory_teleport', {});
    const recall = await callTool(server, { token }, 'memory_recall', { id: 'does-not-exist' });
    const update = await callTool(server, { token }, 'memory_update', { id: 'does-not-exist', salience: 1 });
    const current = await callTool(server, { token }, 'memory_current', { id: 'does-not-exist' });
    const relate = await callTool(server, { token }, 'memory_relate', {
      fromId: 'does-not-exist', toId: 'missing-too', relationType: 'related_to',
    });
    expectError(unknownTool, 'unknown_tool', 'unknown tool');
    expectError(recall, 'not_found', 'recall');
    expectError(update, 'not_found', 'update');
    expectError(current, 'not_found', 'current');
    expectError(relate, 'not_found', 'relate');
    expect(relate.data.message).toContain('`fromId`');
  });

  it('answers a session call it cannot serve in the same form', async () => {
    const reply = await callTool(server, { token }, 'session_get_context', { sessionId: 'no-such-session', query: 'x' });
    expect(reply.isError).toBe(true);
    expect(Object.keys(reply.data).sort()).toEqual(['code', 'hint', 'message']);
  });

  it('answers a request that is not JSON-RPC with a protocol error', async () => {
    const response = await fetch(`${server.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: '{"not": "json-rpc"',
    });
    expect(response.status).toBe(400);
    const ping = await mcpRequest(server, { token }, { method: 'ping' });
    expect(ping.status).toBe(200);
    expect(ping.body.result).toEqual({});
  });
});

describe('MCP ids and versions', () => {
  it('finds a memory by its full id and by its suffix', async () => {
    const id = await store('suffix probe fact');
    const suffix = id.slice(-8);
    const full = await callTool(server, { token }, 'memory_recall', { id });
    const short = await callTool(server, { token }, 'memory_recall', { id: suffix });
    const current = await callTool(server, { token }, 'memory_current', { id: suffix });
    const updated = await callTool(server, { token }, 'memory_update', { id: suffix, salience: 9 });

    expect(full.data.id).toBe(id);
    expect(short.isError, short.text).toBe(false);
    expect(short.data.id).toBe(id);
    expect(short.data.content).toBe('suffix probe fact');
    expect(current.data.current.id).toBe(id);
    expect(updated.data.id).toBe(id);
    expect(updated.data.version).toBe(2);

    // The wake-up index shows the suffix an agent drills down with.
    const index = await callTool(server, { token }, 'memory_wakeup', { depth: 'index' });
    expect(index.data.index.some((line: string) => line.startsWith(`${suffix} `))).toBe(true);

    const forgotten = await callTool(server, { token }, 'memory_forget', { id: suffix });
    expect(forgotten.data.deleted).toBe(true);
    expect(forgotten.data.id).toBe(id);
    expectError(await callTool(server, { token }, 'memory_recall', { id }), 'not_found', 'recall after forget');
  });

  it('does not guess when a suffix is too short', async () => {
    const id = await store('short suffix probe fact');
    const reply = await callTool(server, { token }, 'memory_recall', { id: id.slice(-3) });
    expectError(reply, 'not_found', 'short suffix');
  });

  it('invalidates the previous version when a memory supersedes it', async () => {
    const previous = await store('the office is in the old town');
    const next = await store('the office moved to the harbour');
    const related = await callTool(server, { token }, 'memory_relate', {
      fromId: next, toId: previous, relationType: 'supersedes',
    });
    expect(related.isError, related.text).toBe(false);
    expect(related.data.invalidated).toBe(`${NS}:${previous}`);

    const stored = await rest('GET', `/memories/${NS}/${previous}`);
    expect(stored.status).toBe(200);
    expect(typeof stored.body.invalidatedAt).toBe('string');
    const successor = await rest('GET', `/memories/${NS}/${next}`);
    expect(successor.body.invalidatedAt ?? null).toBeNull();

    const current = await callTool(server, { token }, 'memory_current', { id: previous });
    expect(current.data.superseded).toBe(true);
    expect(current.data.current.id).toBe(next);

    const search = await callTool(server, { token }, 'memory_search', { query: 'office' });
    expect(search.data.memories.map((memory: { id: string }) => memory.id)).toEqual([next]);
    const history = await callTool(server, { token }, 'memory_search', { query: 'office', includeInvalidated: true });
    expect(history.data.memories.map((memory: { id: string }) => memory.id).sort()).toEqual([next, previous].sort());
  });
});
