/**
 * The audit log of MCP writes. It replaces the write-ahead log of v1.3.2,
 * which kept the tool arguments with their content. A row holds ids, hashes,
 * the time and the token id. After memory_forget the content is gone from
 * the store and was never in the log.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acquireSurrealHandle, embeddedSurrealUrl } from '@memory-stack/core';
import { callTool } from '../helpers/mcp.js';
import { mintToken, restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const NS = 'audit_ns';
const CONTENT = 'CONTENT_MARKER_9b2e the spare key is under the blue flowerpot';
const UPDATED = 'CONTENT_MARKER_6d1f the spare key moved to the green shed';
const TAG = 'TAG_MARKER_3a5c';
const QUERY = 'QUERY_MARKER_8e70 flowerpot';
const ALLOWED_META = ['contentHash', 'memoryId', 'namespaceHash', 'relationId', 'toMemoryId', 'tokenId', 'tool'];

interface AuditRow {
  event: string;
  at: string;
  meta: Record<string, unknown>;
}

let server: ShellServer;
let rest: RestClient;
let token: string;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Reads the table as it is stored, through the shared connection of the data directory. */
async function auditRows(): Promise<{ rows: AuditRow[]; raw: string }> {
  const handle = await acquireSurrealHandle({
    url: embeddedSurrealUrl(server.dataDir),
    user: 'root',
    pass: 'root',
    namespace: 'novacortex',
    database: 'main',
  });
  try {
    const result = await handle.db.query<[AuditRow[]]>('SELECT * FROM audit_log');
    const rows = result[0] ?? [];
    return { rows, raw: JSON.stringify(rows) };
  } finally {
    await handle.release();
  }
}

/** The log is written next to the answer. A row may land a moment after the call returns. */
async function rowsOf(event: string, memoryId: string): Promise<AuditRow[]> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const found = (await auditRows()).rows.filter((row) => row.event === event && row.meta['memoryId'] === memoryId);
    if (found.length > 0) return found;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return [];
}

beforeAll(async () => {
  server = await startShellServer({ license: 'enterprise' });
  rest = restClient(server);
  token = await mintToken('agent', { agentId: 'audit-agent', namespaceClaim: NS });
});

afterAll(async () => {
  await server?.stop();
});

describe('MCP audit log', () => {
  let id = '';
  let otherId = '';

  it('records a store with the id and the content hash, not the content', async () => {
    const stored = await callTool(server, { token }, 'memory_store', {
      content: CONTENT,
      memoryType: 'semantic',
      tags: [TAG],
      entities: [{ name: 'ENTITY_MARKER_1c9d', type: 'concept' }],
    });
    expect(stored.isError, stored.text).toBe(false);
    id = stored.data.id as string;
    expect(stored.data.contentHash).toBe(sha256(CONTENT));

    const rows = await rowsOf('mcp.memory_store', id);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(Number.isNaN(Date.parse(row.at))).toBe(false);
    expect(row.meta['tool']).toBe('memory_store');
    expect(row.meta['contentHash']).toBe(sha256(CONTENT));
    expect(row.meta['namespaceHash']).toBe(sha256(NS));
    expect(typeof row.meta['tokenId']).toBe('string');
    expect((row.meta['tokenId'] as string).length).toBeGreaterThan(0);
    for (const key of Object.keys(row.meta)) expect(ALLOWED_META, key).toContain(key);
  });

  it('records an update and a relation the same way', async () => {
    const other = await callTool(server, { token }, 'memory_store', { content: 'audit probe neighbour', memoryType: 'semantic' });
    otherId = other.data.id as string;
    const updated = await callTool(server, { token }, 'memory_update', { id, content: UPDATED, tags: [TAG] });
    const related = await callTool(server, { token }, 'memory_relate', {
      fromId: id, toId: otherId, relationType: 'related_to', metadata: { note: 'METADATA_MARKER_7a44' },
    });
    expect(updated.isError, updated.text).toBe(false);
    expect(related.isError, related.text).toBe(false);

    const updates = await rowsOf('mcp.memory_update', id);
    const relations = await rowsOf('mcp.memory_relate', id);
    expect(updates).toHaveLength(1);
    expect(updates[0]!.meta['contentHash']).toBe(sha256(UPDATED));
    expect(relations).toHaveLength(1);
    expect(relations[0]!.meta['toMemoryId']).toBe(otherId);
    expect(relations[0]!.meta['relationId']).toBe(related.data.relationId);
  });

  it('keeps id and hash of a forgotten memory and none of its content', async () => {
    await callTool(server, { token }, 'memory_search', { query: QUERY });
    const forgotten = await callTool(server, { token }, 'memory_forget', { id });
    expect(forgotten.isError, forgotten.text).toBe(false);
    expect(forgotten.data.deleted).toBe(true);

    // The content is gone for good: by id, by search and in the export.
    const recalled = await callTool(server, { token }, 'memory_recall', { id });
    const searched = await callTool(server, { token }, 'memory_search', { query: 'spare key', includeInvalidated: true });
    const exported = await callTool(server, { token }, 'memory_export', {});
    const byRest = await rest('GET', `/memories/${NS}/${id}`);
    expect(recalled.data.code).toBe('not_found');
    expect(searched.data.count).toBe(0);
    expect(exported.text).not.toContain('CONTENT_MARKER');
    expect(byRest.status).toBe(404);

    const rows = await rowsOf('mcp.memory_forget', id);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.meta['memoryId']).toBe(id);
    expect(row.meta['contentHash']).toBe(sha256(UPDATED));
    expect(row.meta['namespaceHash']).toBe(sha256(NS));
    expect(typeof row.meta['tokenId']).toBe('string');
    expect(Number.isNaN(Date.parse(row.at))).toBe(false);
    for (const key of Object.keys(row.meta)) expect(ALLOWED_META, key).toContain(key);
  });

  it('holds no content, tag, query, namespace name or token in any row', async () => {
    const { rows, raw } = await auditRows();
    const mcpRows = rows.filter((row) => row.event.startsWith('mcp.'));
    expect(mcpRows.length).toBeGreaterThanOrEqual(5);
    for (const row of mcpRows) {
      expect(Object.keys(row).filter((key) => key !== 'id').sort(), row.event).toEqual(['at', 'event', 'meta']);
      for (const [key, value] of Object.entries(row.meta)) {
        expect(ALLOWED_META, `${row.event} ${key}`).toContain(key);
        expect(typeof value, `${row.event} ${key}`).toBe('string');
      }
    }
    for (const marker of ['CONTENT_MARKER', 'TAG_MARKER', 'ENTITY_MARKER', 'METADATA_MARKER', 'QUERY_MARKER', 'flowerpot', 'spare key', 'audit probe']) {
      expect(raw, marker).not.toContain(marker);
    }
    expect(JSON.stringify(mcpRows)).not.toContain(NS);
    expect(raw).not.toContain(token);
    expect(raw).not.toContain(server.adminToken);
  });

  it('writes no row for a call that changed nothing', async () => {
    const before = (await auditRows()).rows.filter((row) => row.event.startsWith('mcp.')).length;
    await callTool(server, { token }, 'memory_forget', { id: 'does-not-exist' });
    await callTool(server, { token }, 'memory_update', { id: 'does-not-exist', salience: 2 });
    await callTool(server, { token }, 'memory_store', { content: 'not stored', memoryType: 'imaginary' });
    await callTool(server, { token }, 'memory_recall', { id: otherId });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const after = (await auditRows()).rows.filter((row) => row.event.startsWith('mcp.')).length;
    expect(after).toBe(before);
  });
});
