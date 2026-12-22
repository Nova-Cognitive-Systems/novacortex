/**
 * The MCP snippet of README.md is what a user copies: a URL and a token.
 * This test takes the snippet as it is printed, points its URL at a shell
 * started here, fills in a token, and connects with the MCP client.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mintToken } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const PLACEHOLDER = '${NOVACORTEX_TOKEN}';

interface Entry {
  type?: string;
  url: string;
  headers: Record<string, string>;
  command?: unknown;
  env?: unknown;
}

let server: ShellServer;
let token: string;
const clients: Client[] = [];

function mcpSection(): string {
  const readme = readFileSync(path.join(root, 'README.md'), 'utf8');
  const section = readme.split(/^## /m).find((part) => part.startsWith('Use it from an agent (MCP)'));
  expect(section, 'README.md has the section "Use it from an agent (MCP)"').toBeDefined();
  return section!;
}

/** The first json block of the MCP section, parsed as it is printed. */
function snippet(): { mcpServers: Record<string, Entry> } {
  const block = mcpSection().match(/```json\n([\s\S]*?)\n```/);
  expect(block, 'the MCP section has a json snippet without comments').not.toBeNull();
  return JSON.parse(block![1]!) as { mcpServers: Record<string, Entry> };
}

/** What an MCP client does with the snippet: expand the variable, open the URL with the headers. */
async function connect(entry: Entry, variables: Record<string, string>, suffix = ''): Promise<Client> {
  const url = new URL(`${entry.url}${suffix}`);
  const local = new URL(server.baseUrl);
  url.protocol = local.protocol;
  url.host = local.host;
  const headers = Object.fromEntries(Object.entries(entry.headers).map(([name, value]) => [
    name,
    value.replace(/\$\{([A-Z_]+)\}/g, (_match, key: string) => variables[key] ?? ''),
  ]));
  const client = new Client({ name: 'readme-snippet-test', version: '0.0.0' });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  return client;
}

function payload(result: unknown): any {
  const content = (result as { content: Array<{ text: string }> }).content;
  return JSON.parse(content[0]!.text);
}

beforeAll(async () => {
  server = await startShellServer({ license: 'enterprise' });
  token = await mintToken('agent', { agentId: 'readme-agent' });
});

afterAll(async () => {
  for (const client of clients) await client.close().catch(() => {});
  await server?.stop();
});

describe('the MCP snippet of README.md', () => {
  it('is a URL plus a token, and the same document as .mcp.json', () => {
    const config = snippet();
    const entry = config.mcpServers['novacortex']!;
    expect(entry.type).toBe('http');
    expect(entry.url).toBe('http://localhost:3001/mcp');
    expect(entry.headers).toEqual({ Authorization: `Bearer ${PLACEHOLDER}` });
    expect(entry.command).toBeUndefined();
    expect(entry.env).toBeUndefined();
    expect(JSON.parse(readFileSync(path.join(root, '.mcp.json'), 'utf8'))).toEqual(config);
    // No database address and no database password in the section any more.
    expect(mcpSection()).not.toMatch(/SURREALDB_|QDRANT_|OPENAI_API_KEY/);
  });

  it('runs and connects', async () => {
    const client = await connect(snippet().mcpServers['novacortex']!, { NOVACORTEX_TOKEN: token });
    expect(client.getServerVersion()?.name).toBe('novacortex');
    const tools = await client.listTools();
    expect(tools.tools).toHaveLength(15);
    expect(tools.tools.map((tool) => tool.name)).toContain('memory_search');

    const stored = await client.callTool({
      name: 'memory_store',
      arguments: { content: 'readme snippet probe', memoryType: 'semantic', namespace: 'readme_ns' },
    });
    expect(stored.isError ?? false).toBe(false);
    const found = await client.callTool({
      name: 'memory_search',
      arguments: { query: 'readme snippet probe', namespace: 'readme_ns' },
    });
    expect(payload(found).memories[0].id).toBe(payload(stored).id);
  });

  it('connects on the namespace URL the section describes', async () => {
    expect(mcpSection()).toContain('/mcp/<namespace>/');
    const client = await connect(snippet().mcpServers['novacortex']!, { NOVACORTEX_TOKEN: token }, '/readme_ns/');
    const status = await client.callTool({ name: 'memory_status', arguments: {} });
    expect(status.isError ?? false).toBe(false);
    expect(payload(status).namespace).toBe('readme_ns');
    const outside = await client.callTool({ name: 'memory_status', arguments: { namespace: 'default' } });
    expect(outside.isError).toBe(true);
    expect(payload(outside).code).toBe('forbidden_namespace');
  });

  it('does not connect without the token', async () => {
    const entry = snippet().mcpServers['novacortex']!;
    await expect(connect(entry, {})).rejects.toThrow();
    await expect(connect(entry, { NOVACORTEX_TOKEN: 'nc_pat_not-a-token' })).rejects.toThrow();
  });
});
