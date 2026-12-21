import { createHash } from 'node:crypto';
import { tokenService } from '../../packages/shell/src/http/middleware/auth.js';
import type { TokenTemplate } from '../../packages/shell/src/services/token-service.js';
import type { ShellServer } from './shell-server.js';

export interface RestReply {
  status: number;
  /** Parsed JSON body, or null when the body is not JSON. */
  body: any;
  text: string;
  headers: Headers;
}

export interface RestCall {
  /** Bearer token. `null` sends no Authorization header. Default is the admin token. */
  token?: string | null;
  body?: unknown;
  /** Sent as is, without JSON encoding. */
  raw?: Uint8Array | string;
  headers?: Record<string, string>;
}

export type RestClient = (method: string, path: string, call?: RestCall) => Promise<RestReply>;

/**
 * Calls the REST routes of a shell started in this process. Paths are relative to the REST prefix.
 * `clientAddress` is sent as X-Forwarded-For, which the shell honours only with TRUST_PROXY=true.
 */
export function restClient(
  server: Pick<ShellServer, 'restUrl' | 'adminToken'>,
  options: { clientAddress?: string } = {},
): RestClient {
  return async (method, path, call = {}) => {
    const headers: Record<string, string> = {
      ...(options.clientAddress ? { 'X-Forwarded-For': options.clientAddress } : {}),
      ...(call.headers ?? {}),
    };
    const token = call.token === undefined ? server.adminToken : call.token;
    if (token) headers['Authorization'] = `Bearer ${token}`;
    let body: BodyInit | undefined;
    if (call.raw !== undefined) {
      body = call.raw as BodyInit;
    } else if (call.body !== undefined) {
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
      body = JSON.stringify(call.body);
    }
    const response = await fetch(`${server.restUrl}${path}`, { method, headers, body, redirect: 'manual' });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text.length ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
}

/**
 * Creates a token through the token service of the shell in this process.
 * The HTTP route is not used so that the per-address limit on token
 * creation cannot cut a test file short.
 */
export async function mintToken(
  template: TokenTemplate,
  options: { namespaceClaim?: string; agentId?: string; name?: string } = {},
): Promise<string> {
  const { token } = await tokenService.create({
    template,
    name: options.name ?? `test ${template}`,
    ...(options.namespaceClaim ? { namespaceClaim: options.namespaceClaim } : {}),
    ...(options.agentId ? { agentId: options.agentId } : {}),
  });
  return token;
}

export async function createMemory(
  rest: RestClient,
  namespace: string,
  content: string,
  call: RestCall = {},
): Promise<string> {
  const reply = await rest('POST', '/memories', {
    ...call,
    body: { content, memoryType: 'semantic', namespace },
  });
  if (reply.status !== 201) throw new Error(`create memory failed with ${reply.status}: ${reply.text}`);
  return reply.body.id.id as string;
}

function crc32(text: string): number {
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i += 1) {
    let c = (crc ^ text.charCodeAt(i)) & 0xff;
    for (let bit = 0; bit < 8; bit += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface PmfSeed {
  namespace: string;
  content: string;
}

/**
 * Builds a synthetic PMF document. One file can carry several namespaces,
 * which an export of a single namespace never does. The checksum uses the
 * oldest accepted formula, a CRC32 over the JSON text of memories and relations.
 */
export function buildPmf(seeds: PmfSeed[], sourceNamespace?: string): Record<string, unknown> {
  const now = new Date().toISOString();
  const memories = seeds.map((seed, index) => ({
    id: `pmf-seed-${index}`,
    namespace: seed.namespace,
    content: seed.content,
    contentHash: createHash('sha256').update(seed.content).digest('hex'),
    memoryType: 'semantic',
    created: now,
    accessed: now,
    version: 1,
    metadata: {
      confidence: 1,
      salience: 5,
      decayRate: 30,
      effectiveSalience: 5,
      tags: [],
      entities: [],
      signals: [],
      source: { type: 'api' },
    },
  }));
  const relations: unknown[] = [];
  const merkleRoot = createHash('sha256')
    .update(memories.map((memory) => memory.contentHash).sort().join(''))
    .digest('hex');
  const checksum = crc32(JSON.stringify({ memories, relations })).toString(16).padStart(8, '0');
  return {
    header: {
      magic: 'NCPMF',
      version: '1.1',
      created: now,
      source: { namespace: sourceNamespace ?? seeds[0]?.namespace ?? 'default' },
      integrity: {
        memoryCount: memories.length,
        relationCount: 0,
        embeddingDim: 0,
        merkleRoot,
        checksum,
      },
    },
    graph: { nodes: memories.length, edges: 0, density: 0, components: memories.length, avgDegree: 0, hubNodes: [] },
    memories,
    relations,
  };
}

/** Builds a synthetic JSON export, the body of POST /memories/import. */
export function buildPortable(seeds: PmfSeed[]): Record<string, unknown> {
  const now = new Date().toISOString();
  const memories = seeds.map((seed, index) => ({
    id: { id: `portable-seed-${index}`, namespace: seed.namespace },
    content: seed.content,
    contentHash: createHash('sha256').update(seed.content).digest('hex'),
    memoryType: 'semantic',
    createdAt: now,
    accessedAt: now,
    version: 1,
    metadata: {
      confidence: 1,
      salience: 5,
      decayRate: 30,
      effectiveSalience: 5,
      tags: [],
      entities: [],
      signals: [],
      source: { type: 'api' },
    },
    relations: [],
  }));
  const checksum = createHash('sha256')
    .update(JSON.stringify({
      memoryIds: memories.map((memory) => memory.id.id).sort(),
      relationIds: [],
      memoryCount: memories.length,
      relationCount: 0,
    }))
    .digest('hex');
  return { formatVersion: '1.0', exportedAt: now, memories, relations: [], checksum };
}
