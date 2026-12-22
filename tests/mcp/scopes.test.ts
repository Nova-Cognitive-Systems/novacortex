/**
 * Tokens and scopes over MCP. Every call needs a valid token. Reading tools
 * need memories:read, writing tools memories:write, admin:* grants both. A
 * token bound to a namespace cannot name another one in any tool.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callTool, listTools, mcpRequest } from '../helpers/mcp.js';
import { createMemory, mintToken, restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const ONE = 'scope_one';
const TWO = 'scope_two';

const TOOLS = [
  'memory_store', 'memory_search', 'memory_recall', 'memory_relate', 'memory_forget',
  'memory_export', 'session_start', 'session_add_turn', 'session_get_context', 'session_end',
  'memory_status', 'memory_wakeup', 'memory_ingest', 'memory_current', 'memory_update',
];
const WRITING = [
  'memory_store', 'memory_update', 'memory_forget', 'memory_relate', 'memory_ingest',
  'session_start', 'session_add_turn', 'session_end',
];
const READING = TOOLS.filter((tool) => !WRITING.includes(tool));

let server: ShellServer;
let rest: RestClient;
let reader: string;
let boundReader: string;
let boundWriter: string;
let foreign: string;
const ids = { one: '', other: '', two: '' };

/** Arguments every tool accepts. The ids are of namespace ONE. */
function validArgs(tool: string): Record<string, unknown> {
  const args: Record<string, Record<string, unknown>> = {
    memory_store: { content: 'scope probe stored', memoryType: 'semantic' },
    memory_search: { query: 'scope probe' },
    memory_recall: { id: ids.one },
    memory_relate: { fromId: ids.one, toId: ids.other, relationType: 'related_to' },
    memory_forget: { id: ids.other },
    memory_export: {},
    session_start: {},
    session_add_turn: { sessionId: 'scope-session', role: 'user', content: 'scope probe turn' },
    session_get_context: { sessionId: 'scope-session', query: 'scope probe' },
    session_end: { sessionId: 'scope-session' },
    memory_status: {},
    memory_wakeup: {},
    memory_ingest: { messages: [{ role: 'user', content: 'scope probe message' }] },
    memory_current: { id: ids.one },
    memory_update: { id: ids.one, salience: 6 },
  };
  return args[tool]!;
}

async function count(namespace: string): Promise<number> {
  const reply = await rest('GET', `/memories?namespace=${namespace}&limit=100&includeInvalidated=true`);
  expect(reply.status).toBe(200);
  return reply.body.count as number;
}

beforeAll(async () => {
  server = await startShellServer({ license: 'enterprise' });
  rest = restClient(server);
  ids.one = await createMemory(rest, ONE, 'scope probe fact one');
  ids.other = await createMemory(rest, ONE, 'scope probe fact two');
  ids.two = await createMemory(rest, TWO, 'scope probe fact of the second namespace');
  reader = await mintToken('admin-readonly');
  boundReader = await mintToken('admin-readonly', { namespaceClaim: ONE });
  boundWriter = await mintToken('agent', { agentId: 'scope-agent', namespaceClaim: ONE });
  foreign = await mintToken('knowledge-ingest');
});

afterAll(async () => {
  await server?.stop();
});

describe('MCP authentication', () => {
  it('refuses every method without a valid token', async () => {
    for (const method of ['POST', 'GET', 'DELETE'] as const) {
      for (const namespace of [undefined, ONE]) {
        const missing = await mcpRequest(server, { token: null, method, namespace });
        const invalid = await mcpRequest(server, { token: 'nc_pat_not-a-token', method, namespace });
        expect(missing.status, `${method} without a token`).toBe(401);
        expect(missing.body.error.data.code).toBe('missing_token');
        expect(typeof missing.body.error.data.message).toBe('string');
        expect(typeof missing.body.error.data.hint).toBe('string');
        expect(invalid.status, `${method} with an invalid token`).toBe(401);
        expect(invalid.body.error.data.code).toBe('invalid_token');
        expect(invalid.text).not.toContain('nc_pat_not-a-token');
      }
    }
  });

  it('does not run a tool without a token', async () => {
    const before = await count(ONE);
    const reply = await callTool(server, { token: null }, 'memory_store', validArgs('memory_store'));
    expect(reply.status).toBe(401);
    expect(reply.isError).toBe(true);
    expect(await count(ONE)).toBe(before);
  });

  it('answers 405 to GET and DELETE of an authenticated caller', async () => {
    for (const method of ['GET', 'DELETE'] as const) {
      const reply = await mcpRequest(server, { token: reader, method });
      expect(reply.status, method).toBe(405);
      expect(reply.headers.get('allow'), method).toBe('POST');
    }
  });

  it('lists the 15 tools to any valid token', async () => {
    for (const token of [reader, boundWriter, foreign]) {
      const names = (await listTools(server, { token })).map((tool: { name: string }) => tool.name);
      expect([...names].sort()).toEqual([...TOOLS].sort());
    }
  });
});

describe('MCP scopes', () => {
  it('lets a read token read', async () => {
    for (const tool of READING) {
      const reply = await callTool(server, { token: reader }, tool, { ...validArgs(tool), ...namespaceOf(tool) });
      expect(reply.status, tool).toBe(200);
      expect(reply.data?.code, tool).not.toBe('insufficient_scope');
      if (!tool.startsWith('session_')) expect(reply.isError, tool).toBe(false);
    }
    const recalled = await callTool(server, { token: reader }, 'memory_recall', { id: ids.one, namespace: ONE });
    const searched = await callTool(server, { token: boundReader }, 'memory_search', { query: 'scope probe' });
    expect(recalled.isError, recalled.text).toBe(false);
    expect(recalled.data.content).toBe('scope probe fact one');
    expect(searched.isError, searched.text).toBe(false);
    expect(searched.data.count).toBe(2);
  });

  it('does not let a read token write', async () => {
    const before = { one: await count(ONE), fallback: await count('default') };
    for (const token of [reader, boundReader]) {
      for (const tool of WRITING) {
        const reply = await callTool(server, { token }, tool, { ...validArgs(tool), ...(token === reader ? namespaceOf(tool) : {}) });
        expect(reply.isError, tool).toBe(true);
        expect(reply.data.code, tool).toBe('insufficient_scope');
        expect(reply.data.message, tool).toMatch(/memories:write/);
        expect(typeof reply.data.hint, tool).toBe('string');
      }
    }
    expect(await count(ONE)).toBe(before.one);
    expect(await count('default')).toBe(before.fallback);
    const untouched = await rest('GET', `/memories/${ONE}/${ids.one}?includeRelations=true`);
    expect(untouched.body.version).toBe(1);
    expect(untouched.body.relations).toEqual([]);
  });

  it('refuses every tool to a token without a memory scope', async () => {
    for (const tool of TOOLS) {
      const reply = await callTool(server, { token: foreign }, tool, { ...validArgs(tool), ...namespaceOf(tool) });
      expect(reply.isError, tool).toBe(true);
      expect(reply.data.code, tool).toBe('insufficient_scope');
      expect(reply.text, tool).not.toContain('scope probe fact');
    }
  });

  it('lets a token with memories:write store, update, relate and forget', async () => {
    const stored = await callTool(server, { token: boundWriter }, 'memory_store', validArgs('memory_store'));
    expect(stored.isError, stored.text).toBe(false);
    expect(stored.data.namespace).toBe(ONE);
    const id = stored.data.id as string;

    const updated = await callTool(server, { token: boundWriter }, 'memory_update', { id, salience: 7 });
    const related = await callTool(server, { token: boundWriter }, 'memory_relate', {
      fromId: id, toId: ids.one, relationType: 'related_to',
    });
    const forgotten = await callTool(server, { token: boundWriter }, 'memory_forget', { id });
    expect(updated.isError, updated.text).toBe(false);
    expect(updated.data.version).toBe(2);
    expect(related.isError, related.text).toBe(false);
    expect(related.data.created).toBe(true);
    expect(forgotten.isError, forgotten.text).toBe(false);
    expect(forgotten.data.deleted).toBe(true);
    expect(await count(ONE)).toBe(2);
  });

  it('lets an admin:* token read and write every namespace', async () => {
    const stored = await callTool(server, {}, 'memory_store', {
      content: 'scope probe of the admin', memoryType: 'semantic', namespace: TWO,
    });
    expect(stored.isError, stored.text).toBe(false);
    const searched = await callTool(server, {}, 'memory_search', { query: 'scope probe', namespace: TWO });
    expect(searched.data.count).toBe(2);
    const forgotten = await callTool(server, {}, 'memory_forget', { id: stored.data.id, namespace: TWO });
    expect(forgotten.data.deleted).toBe(true);
  });

  it('lets a token without a namespace search every namespace when the call names none', async () => {
    const searched = await callTool(server, { token: reader }, 'memory_search', { query: 'scope probe fact' });
    expect(searched.isError, searched.text).toBe(false);
    const found = searched.data.memories.map((memory: { id: string }) => memory.id);
    expect(found).toContain(ids.one);
    expect(found).toContain(ids.two);
    const bound = await callTool(server, { token: boundReader }, 'memory_search', { query: 'scope probe fact' });
    expect(bound.data.memories.map((memory: { id: string }) => memory.id)).not.toContain(ids.two);
  });
});

/** The tools that take a namespace get namespace ONE, so an unbound token works on the seeded ids. */
function namespaceOf(tool: string): Record<string, unknown> {
  if (tool === 'memory_relate') return { fromNamespace: ONE, toNamespace: ONE };
  if (tool === 'session_add_turn' || tool === 'session_get_context') return {};
  if (tool === 'session_end') return { archiveNamespace: ONE };
  return { namespace: ONE };
}

describe('a token bound to one namespace', () => {
  it('cannot name another namespace in any field of any tool', async () => {
    const definitions = await listTools(server, { token: boundWriter });
    const fields: string[] = [];
    for (const definition of definitions as Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>) {
      for (const field of Object.keys(definition.inputSchema.properties)) {
        if (!/namespace$/i.test(field)) continue;
        fields.push(`${definition.name}.${field}`);
        const reply = await callTool(server, { token: boundWriter }, definition.name, {
          ...validArgs(definition.name),
          [field]: TWO,
        });
        expect(reply.isError, `${definition.name}.${field}`).toBe(true);
        expect(reply.data.code, `${definition.name}.${field}`).toBe('forbidden_namespace');
        expect(reply.text, `${definition.name}.${field}`).not.toContain('second namespace');
        expect(reply.text, `${definition.name}.${field}`).not.toContain(ids.two);
      }
    }
    expect(fields.sort()).toEqual([
      'memory_current.namespace', 'memory_export.namespace', 'memory_forget.namespace',
      'memory_ingest.namespace', 'memory_recall.namespace', 'memory_relate.fromNamespace',
      'memory_relate.toNamespace', 'memory_search.namespace', 'memory_status.namespace',
      'memory_store.namespace', 'memory_update.namespace', 'memory_wakeup.namespace',
      'session_end.archiveNamespace', 'session_start.namespace',
    ]);
    expect(await count(TWO)).toBe(1);
    expect(await count(ONE)).toBe(2);
  });

  it('is refused on the path of another namespace and served on its own', async () => {
    const other = await mcpRequest(server, { token: boundReader, namespace: TWO }, { method: 'tools/list' });
    const own = await callTool(server, { token: boundReader, namespace: ONE }, 'memory_status', {});
    expect(other.status).toBe(403);
    expect(other.body.error.data.code).toBe('forbidden_namespace');
    expect(own.isError, own.text).toBe(false);
    expect(own.data.namespace).toBe(ONE);
  });
});
