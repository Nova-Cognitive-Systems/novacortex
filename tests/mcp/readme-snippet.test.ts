/**
 * The MCP snippet of README.md is what a user copies: a URL and a token.
 * This test takes the snippet as it is printed, points its URL at a shell
 * started here, fills in a token, and connects with the MCP client.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startStdioBridge } from '../../packages/shell/src/mcp/stdio.js';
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a parsed JSON answer, read field by field in the assertions
type Json = any;

function payload(result: unknown): Json {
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

/** A stdio client on two in-memory streams: one JSON-RPC message per line. */
function stdioClient(): { stdin: PassThrough; stdout: PassThrough; request(message: object): Promise<Json>; written(): string } {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let buffer = '';
  let all = '';
  const waiting: Array<(message: unknown) => void> = [];
  stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    all += chunk.toString('utf8');
    let end = buffer.indexOf('\n');
    while (end >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line.trim()) waiting.shift()?.(JSON.parse(line));
      end = buffer.indexOf('\n');
    }
  });
  return {
    stdin,
    stdout,
    request(message) {
      const answer = new Promise((resolve) => {
        waiting.push(resolve);
      });
      stdin.write(`${JSON.stringify(message)}\n`);
      return answer;
    },
    written: () => all,
  };
}

describe('the stdio adapter the section names', () => {
  it('forwards a stdio client to the URL with the token', async () => {
    expect(mcpSection()).toContain('packages/shell/dist/mcp/stdio.js');
    expect(mcpSection()).toMatch(/deprecated/i);
    const client = stdioClient();
    const bridge = await startStdioBridge({ url: `${server.baseUrl}/mcp`, token, stdin: client.stdin, stdout: client.stdout });
    try {
      const initialized = await client.request({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stdio-test', version: '0.0.0' } },
      });
      expect(initialized.id).toBe(1);
      expect(initialized.result.serverInfo.name).toBe('novacortex');
      const listed = await client.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      expect(listed.result.tools).toHaveLength(15);
      const stored = await client.request({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'memory_store', arguments: { content: 'stdio adapter probe', memoryType: 'semantic', namespace: 'readme_ns' } },
      });
      expect(stored.result.isError ?? false).toBe(false);
      expect(JSON.parse(stored.result.content[0].text).namespace).toBe('readme_ns');
      expect(client.written()).not.toContain(token);
    } finally {
      await bridge.close();
    }
  });

  it('answers a request with an error when the server refuses the token', async () => {
    const client = stdioClient();
    const bridge = await startStdioBridge({
      url: `${server.baseUrl}/mcp`, token: 'nc_pat_not-a-token', stdin: client.stdin, stdout: client.stdout,
    });
    try {
      const refused = await client.request({ jsonrpc: '2.0', id: 7, method: 'tools/list' });
      expect(refused.id).toBe(7);
      expect(refused.result).toBeUndefined();
      expect(typeof refused.error.message).toBe('string');
      expect(client.written()).not.toContain('nc_pat_not-a-token');
    } finally {
      await bridge.close();
    }
  });

  it('ends the bridge, without an unhandled rejection, when stdout no longer takes a message', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    const failure = () => new Error('EPIPE: stdout is closed');
    try {
      for (const label of ['write throws', 'stream reports an error']) {
        const stdin = new PassThrough();
        // The SDK writes inside a promise, so a write that throws rejects the send.
        const stdout = label === 'write throws'
          ? new Writable({ write() { throw failure(); } })
          : new PassThrough();
        const bridge = await startStdioBridge({ url: `${server.baseUrl}/mcp`, token, stdin, stdout });
        try {
          expect(stdin.listenerCount('data'), label).toBe(1);
          if (label === 'stream reports an error') stdout.destroy(failure());
          stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
          // A closed bridge no longer reads stdin.
          await vi.waitFor(() => expect(stdin.listenerCount('data'), label).toBe(0), { timeout: 5000 });
          await new Promise((resolve) => setTimeout(resolve, 50));
        } finally {
          await bridge.close();
        }
      }
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });
});
