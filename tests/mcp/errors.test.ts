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

  it('states each rule once, in the words of the input schema', async () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['memory_search', {}, '`query` is required'],
      ['memory_store', { content: 'a fact' }, '`memoryType` is required'],
      ['memory_store', { content: 42, memoryType: 'semantic' }, '`content` must be of type string'],
      ['memory_store', { content: [], memoryType: 'semantic' }, '`content` must be of type string'],
      ['memory_store', { content: 'a fact', memoryType: 'imaginary' }, '`memoryType` must be one of: episodic, semantic, procedural, working'],
      ['memory_store', { content: 'a fact', memoryType: 'semantic', salience: 11 }, '`salience` must be at most 10'],
      ['memory_store', { content: '', memoryType: 'semantic' }, '`content` must be at least 1 characters long'],
      ['memory_relate', { fromId: 'a', toId: 'b', relationType: 'supports', metadata: 5 }, '`metadata` must be of type object'],
      ['memory_search', { query: 'a fact', limit: 0 }, '`limit` must be at least 1'],
      ['memory_search', { query: 'a fact', limit: 1.5 }, '`limit` must be of type integer'],
      ['memory_search', { query: 'a fact', limit: 2 ** 60 }, '`limit` must be at most 100'],
      ['memory_search', { query: 'a fact', limit: null }, '`limit` must be of type number'],
    ];
    for (const [tool, args, sentence] of cases) {
      const reply = await callTool(server, { token }, tool, args);
      expectError(reply, 'invalid_params', sentence);
      expect(reply.data.message, sentence).toBe(`Invalid parameters: ${sentence}`);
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

/** A POST with a body and headers of the test's choosing, as the token of this file. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a parsed JSON answer, read field by field in the assertions
type Json = any;

async function rawPost(body: string | Uint8Array, headers: Record<string, string> = {}): Promise<{ status: number; body: Json; text: string }> {
  const response = await fetch(`${server.baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body,
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed, text };
}

function expectRefusal(reply: { status: number; body: Json; text: string }, status: number, code: string, label: string): void {
  expect(reply.status, label).toBe(status);
  expect(reply.body?.jsonrpc, label).toBe('2.0');
  expect(reply.body?.id, label).toBeNull();
  expect(Object.keys(reply.body?.error?.data ?? {}).sort(), label).toEqual(['code', 'hint', 'message']);
  expect(reply.body.error.data.code, label).toBe(code);
  expect(reply.body.error.data.message.length, label).toBeGreaterThan(0);
  expect(reply.body.error.data.hint.length, label).toBeGreaterThan(0);
  expect(reply.text, label).not.toContain('INTERNAL_ERROR');
}

function storeCall(id: number, content: string): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'memory_store', arguments: { content, memoryType: 'semantic' } },
  };
}

describe('MCP request bounds', () => {
  it('refuses a query of more than 4096 characters and names the field', async () => {
    const atLimit = 'where does the cat sleep '.repeat(200).slice(0, 4096);
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['memory_search', { query: `${atLimit}x` }, 'query'],
      ['memory_wakeup', { query: `${atLimit}x` }, 'query'],
      ['session_get_context', { sessionId: 's', query: `${atLimit}x` }, 'query'],
      ['session_start', { contextQuery: `${atLimit}x` }, 'contextQuery'],
    ];
    for (const [tool, args, field] of cases) {
      const reply = await callTool(server, { token }, tool, args);
      const label = `${tool} ${field}`;
      expectError(reply, 'invalid_params', label);
      expect(reply.data.message, label).toContain(`\`${field}\``);
      expect(reply.data.message, label).toContain('4096');
      expect(reply.text, label).not.toContain('where does the cat sleep');
    }
    const allowed = await callTool(server, { token }, 'memory_search', { query: atLimit });
    expect(allowed.isError, allowed.text).toBe(false);

    const tools = await listTools(server, { token });
    const search = (tools as Array<{ name: string; inputSchema: Json }>).find((tool) => tool.name === 'memory_search')!;
    expect(search.inputSchema.properties.query.maxLength).toBe(4096);
  });

  it('answers a very long query without a question mark at once, and stays reachable', async () => {
    const started = performance.now();
    const reply = await callTool(server, { token }, 'memory_search', { query: 'a'.repeat(265_000) });
    const health = await fetch(`${server.baseUrl}/health`);
    const elapsed = performance.now() - started;
    expectError(reply, 'invalid_params', 'long query');
    expect(health.status).toBe(200);
    expect(elapsed).toBeLessThan(2000);
  });

  it('refuses a huge array at once, with a short message, and stays reachable', async () => {
    const huge: Array<[string, string, Record<string, unknown>, string]> = [
      ['200,000 numbers as tags', 'memory_search', { query: 'a fact', tags: new Array(200_000).fill(0) }, 'tags'],
      ['200,000 empty tags', 'memory_search', { query: 'a fact', tags: new Array(200_000).fill('') }, 'tags'],
      ['200,000 memory types', 'memory_search', { query: 'a fact', memoryTypes: new Array(200_000).fill('semantic') }, 'memoryTypes'],
      ['200,000 texts as embedding', 'memory_search', { query: 'a fact', embedding: new Array(200_000).fill('x') }, 'embedding'],
      ['100,000 broken entities', 'memory_store', { content: 'a fact', memoryType: 'semantic', entities: new Array(100_000).fill({ name: 1 }) }, 'entities'],
      ['100,000 broken signals', 'memory_store', { content: 'a fact', memoryType: 'semantic', signals: new Array(100_000).fill({}) }, 'signals'],
      ['100,000 broken entities of an update', 'memory_update', { id: 'does-not-exist', entities: new Array(100_000).fill({}) }, 'entities'],
      ['100,000 broken messages', 'memory_ingest', { messages: new Array(100_000).fill({ role: 'narrator' }) }, 'messages'],
      ['50,000 fields of metadata', 'memory_relate', {
        fromId: 'a', toId: 'b', relationType: 'related_to',
        metadata: Object.fromEntries(Array.from({ length: 50_000 }, (_, index) => [`k${index}`, index])),
      }, 'metadata'],
    ];
    for (const [label, tool, args, field] of huge) {
      const started = performance.now();
      const reply = await callTool(server, { token }, tool, args);
      const elapsed = performance.now() - started;
      expectError(reply, 'invalid_params', label);
      expect(reply.data.message.length, label).toBeLessThan(600);
      expect(reply.text.length, label).toBeLessThan(2000);
      expect(elapsed, label).toBeLessThan(2000);
      expect(reply.data.message, label).toContain(`\`${field}\``);
    }
    const health = await fetch(`${server.baseUrl}/health`);
    expect(health.status).toBe(200);
  });

  it('refuses arguments that are nested too deep or hold too many unknown fields', async () => {
    let nested: unknown = 'leaf';
    for (let level = 0; level < 5000; level += 1) nested = { next: nested };
    const deep = await callTool(server, { token }, 'memory_relate', {
      fromId: 'a', toId: 'b', relationType: 'related_to', metadata: { nested },
    });
    expectError(deep, 'invalid_params', 'deep');
    expect(deep.data.message).toContain('`metadata`');
    expect(deep.text.length).toBeLessThan(2000);

    const unknown = Object.fromEntries(Array.from({ length: 50_000 }, (_, index) => [`extra${index}`, 1]));
    const many = await callTool(server, { token }, 'memory_search', { query: 'a fact', ...unknown });
    expectError(many, 'invalid_params', 'unknown fields');
    expect(many.text.length).toBeLessThan(2000);

    // A field name is text of the caller: a long one is cut, not repeated in full.
    const longName = await callTool(server, { token }, 'memory_search', { query: 'a fact', [`LONGNAME_${'x'.repeat(5000)}`]: 1 });
    expectError(longName, 'invalid_params', 'long field name');
    expect(longName.data.message).toContain('LONGNAME_');
    expect(longName.text.length).toBeLessThan(2000);
  });

  it('names at most 10 problems of a call and says how many more there are', async () => {
    const reply = await callTool(server, { token }, 'memory_store', {
      content: 'a fact',
      memoryType: 'semantic',
      tags: new Array(50).fill(0),
    });
    expectError(reply, 'invalid_params', '50 problems');
    expect(reply.data.message).toContain('`tags.0`');
    expect(reply.data.message).toContain('`tags.9`');
    expect(reply.data.message).not.toContain('`tags.10`');
    expect(reply.data.message).toContain('(+40 more)');

    const few = await callTool(server, { token }, 'memory_store', { content: 'a fact', memoryType: 'semantic', tags: [0, 1, 2] });
    expectError(few, 'invalid_params', '3 problems');
    expect(few.data.message).toContain('`tags.2`');
    expect(few.data.message).not.toContain('more)');
  });

  it('bounds every array of the tool schemas, in the call and in tools/list', async () => {
    const entity = { name: 'x', type: 'concept' };
    const cases: Array<[string, Record<string, unknown>, string, number]> = [
      ['memory_store', { content: 'a fact', memoryType: 'semantic', tags: new Array(101).fill('t') }, 'tags', 100],
      ['memory_store', { content: 'a fact', memoryType: 'semantic', entities: new Array(101).fill(entity) }, 'entities', 100],
      ['memory_store', { content: 'a fact', memoryType: 'semantic', signals: new Array(101).fill({ keyword: 'k' }) }, 'signals', 100],
      ['memory_store', { content: 'a fact', memoryType: 'semantic', embedding: new Array(8193).fill(0.1) }, 'embedding', 8192],
      ['memory_search', { query: 'a fact', tags: new Array(101).fill('t') }, 'tags', 100],
      ['memory_search', { query: 'a fact', memoryTypes: new Array(5).fill('semantic') }, 'memoryTypes', 4],
      ['memory_search', { query: 'a fact', embedding: new Array(8193).fill(0.1) }, 'embedding', 8192],
      ['memory_update', { id: 'does-not-exist', tags: new Array(101).fill('t') }, 'tags', 100],
      ['memory_update', { id: 'does-not-exist', entities: new Array(101).fill(entity) }, 'entities', 100],
      ['memory_ingest', { messages: new Array(501).fill({ role: 'user', content: 'x' }) }, 'messages', 500],
    ];
    const tools = await listTools(server, { token }) as Array<{ name: string; inputSchema: Json }>;
    for (const [tool, args, field, bound] of cases) {
      const reply = await callTool(server, { token }, tool, args);
      const label = `${tool} ${field}`;
      expectError(reply, 'invalid_params', label);
      expect(reply.data.message, label).toContain(`\`${field}\` must be at most ${bound} items long`);
      const listed = tools.find((entry) => entry.name === tool)!;
      expect(listed.inputSchema.properties[field].maxItems, label).toBe(bound);
    }
    // At the bound the call is valid: 100 tags and 4 memory types.
    const allowed = await callTool(server, { token }, 'memory_search', {
      query: 'a fact',
      tags: Array.from({ length: 100 }, (_, index) => `tag${index}`),
      memoryTypes: ['episodic', 'semantic', 'procedural', 'working'],
    });
    expect(allowed.isError, allowed.text).toBe(false);
  });

  it('refuses a JSON-RPC batch and runs none of its calls', async () => {
    const control = await store('batchcontrol note that one call stores');
    const batches: Array<[string, unknown[]]> = [
      ['three calls', [storeCall(1, 'batchprobe first'), storeCall(2, 'batchprobe second'), storeCall(3, 'batchprobe third')]],
      ['one call', [storeCall(4, 'batchprobe alone')]],
      ['a call and a notification', [storeCall(5, 'batchprobe with note'), { jsonrpc: '2.0', method: 'notifications/initialized' }]],
      ['empty', []],
    ];
    for (const [label, batch] of batches) {
      const reply = await rawPost(JSON.stringify(batch));
      expectRefusal(reply, 400, 'invalid_request', label);
      expect(Array.isArray(reply.body), label).toBe(false);
      expect(reply.text, label).not.toContain('batchprobe');
    }
    const stored = await callTool(server, { token }, 'memory_export', {});
    expect(stored.isError, stored.text).toBe(false);
    expect(stored.text).toContain(control);
    expect(stored.text).toContain('batchcontrol');
    expect(stored.text).not.toContain('batchprobe');

    const single = await rawPost(JSON.stringify(storeCall(6, 'batchcontrol second note of one call')));
    expect(single.status).toBe(200);
    expect(single.body.result.isError ?? false).toBe(false);
  });

  it('answers a body it cannot decode with the status of the problem, not with 500', async () => {
    const message = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
    const charset = await rawPost(message, { 'Content-Type': 'application/json; charset=klingon' });
    expectRefusal(charset, 415, 'unsupported_media_type', 'charset');
    expect(charset.text).not.toMatch(/klingon/i);

    const encoding = await rawPost(message, { 'Content-Encoding': 'made-up' });
    expectRefusal(encoding, 415, 'unsupported_media_type', 'content encoding');
    expect(encoding.text).not.toContain('made-up');

    const gzip = await rawPost(new TextEncoder().encode('this is not gzip data'), { 'Content-Encoding': 'gzip' });
    expectRefusal(gzip, 400, 'invalid_request', 'malformed gzip');

    const ping = await mcpRequest(server, { token }, { method: 'ping' });
    expect(ping.status).toBe(200);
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
