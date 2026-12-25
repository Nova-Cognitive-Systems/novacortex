import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ShellServer } from './shell-server.js';

type Target = Pick<ShellServer, 'baseUrl' | 'adminToken'>;

export interface McpCall {
  /** Bearer token. `null` sends no Authorization header. Default is the admin token. */
  token?: string | null;
  /** Calls `/mcp/<namespace>/` instead of `/mcp`. */
  namespace?: string;
  method?: 'POST' | 'GET' | 'DELETE';
}

export interface McpReply {
  status: number;
  /** The JSON-RPC message of the answer, or the JSON body of an HTTP error. */
  body: any;
  text: string;
  headers: Headers;
}

export interface ToolReply {
  status: number;
  isError: boolean;
  /** The JSON document a tool answers with. For an error it is `{code, message, hint}`. */
  data: any;
  /** Everything the server sent, for checks that nothing leaks. */
  text: string;
}

export function mcpUrl(server: Pick<ShellServer, 'baseUrl'>, namespace?: string): string {
  return namespace === undefined
    ? `${server.baseUrl}/mcp`
    : `${server.baseUrl}/mcp/${encodeURIComponent(namespace)}/`;
}

let nextId = 1;

/** A server may answer a POST as JSON or as an event stream. The last event carries the answer. */
function parseBody(text: string, contentType: string | null): unknown {
  if (contentType?.includes('text/event-stream')) {
    const events = text.split('\n').filter((line) => line.startsWith('data:'));
    const last = events[events.length - 1];
    if (last === undefined) return null;
    text = last.slice('data:'.length).trim();
  }
  try {
    return text.length ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** One Streamable HTTP request without a session. `rpc` is the method and the params of a JSON-RPC request. */
export async function mcpRequest(
  server: Target,
  call: McpCall = {},
  rpc?: { method: string; params?: unknown },
): Promise<McpReply> {
  const method = call.method ?? 'POST';
  const headers: Record<string, string> = { Accept: 'application/json, text/event-stream' };
  const token = call.token === undefined ? server.adminToken : call.token;
  if (token) headers['Authorization'] = `Bearer ${token}`;
  let body: string | undefined;
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
    nextId += 1;
    body = JSON.stringify({ jsonrpc: '2.0', id: nextId, ...(rpc ?? { method: 'ping' }) });
  }
  const response = await fetch(mcpUrl(server, call.namespace), { method, headers, body });
  const text = await response.text();
  return {
    status: response.status,
    body: parseBody(text, response.headers.get('content-type')),
    text,
    headers: response.headers,
  };
}

/** Calls one tool. A protocol error or an HTTP error is reported as `isError` with the error body. */
export async function callTool(
  server: Target,
  call: McpCall,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolReply> {
  const reply = await mcpRequest(server, call, { method: 'tools/call', params: { name, arguments: args } });
  const result = reply.body?.result;
  if (!result) {
    const error = reply.body?.error;
    return { status: reply.status, isError: true, data: error?.data ?? error ?? reply.body, text: reply.text };
  }
  const text = result.content?.[0]?.text;
  let data: unknown = null;
  try {
    data = typeof text === 'string' ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { status: reply.status, isError: result.isError === true, data, text: reply.text };
}

export async function listTools(server: Target, call: McpCall = {}): Promise<any[]> {
  const reply = await mcpRequest(server, call, { method: 'tools/list' });
  return reply.body?.result?.tools ?? [];
}

/** Word groups that share one axis. Texts with words of the same groups get close vectors. */
const CONCEPTS: readonly (readonly string[])[] = [
  ['cat', 'feline', 'kitten'],
  ['sleeps', 'napping', 'dozing'],
  ['sofa', 'couch', 'settee'],
  ['invoice', 'billing', 'payment'],
  ['quarter', 'deadline', 'due'],
  ['harbour', 'port', 'ships'],
];

export const STUB_DIMENSION = CONCEPTS.length + 1;

function conceptVector(text: string): number[] {
  const words = new Set(text.toLowerCase().split(/[^a-z]+/).filter(Boolean));
  const vector = CONCEPTS.map((group) => (group.some((word) => words.has(word)) ? 1 : 0));
  // A text without a known word still gets a vector, far from every concept.
  vector.push(0.05);
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return vector.map((value) => value / length);
}

export function stubCosineSimilarity(a: string, b: string): number {
  const left = conceptVector(a);
  const right = conceptVector(b);
  return left.reduce((sum, value, index) => sum + value * right[index]!, 0);
}

export interface EmbeddingStub {
  /** Base URL for EMBEDDING_URL. */
  url: string;
  /** Synthetic value for EMBEDDING_API_KEY. */
  apiKey: string;
  /** Number of texts embedded so far. */
  embedded: number;
  /** While true every request fails with 503. */
  failing: boolean;
  close(): Promise<void>;
}

/**
 * A local stand-in for an OpenAI-compatible embedding endpoint. It maps words
 * of one concept group to one axis, so a query can match a note without
 * sharing a word with it. Nothing leaves the test process.
 */
export async function startEmbeddingStub(): Promise<EmbeddingStub> {
  const stub: EmbeddingStub = {
    url: '',
    apiKey: ['synthetic', 'embedding', 'stub'].join('-'),
    embedded: 0,
    failing: false,
    close: async () => {},
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (stub.failing || req.method !== 'POST' || !req.url?.endsWith('/embeddings')) {
        res.writeHead(stub.failing ? 503 : 404, { 'Content-Type': 'application/json' }).end('{}');
        return;
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { input: string | string[] };
      const inputs = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
      stub.embedded += inputs.length;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        data: inputs.map((input, index) => ({ index, embedding: conceptVector(input) })),
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  stub.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  stub.close = () => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return stub;
}
