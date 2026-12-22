/**
 * MCP ToolHandler (integration) — first direct coverage of the MCP surface:
 * memory_store → wakeup index mode (progressive disclosure), memory_update
 * (incl. version bump), memory_current, and tool listing sanity.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { MemoryService, embeddedSurrealUrl } from '@memory-stack/core';
import { ToolHandler } from '../../packages/shell/src/mcp/tools.js';

const MODEL_DIR = fileURLToPath(new URL('../fixtures/tiny-local-model', import.meta.url));

const SKIP = !!process.env['CI_SKIP_LIVE'];

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a parsed JSON answer, read field by field in the assertions
type Json = any;

function parse(result: { content: Array<{ text: string }>; isError?: boolean }): Json {
  return JSON.parse(result.content[0]!.text);
}

describe.skipIf(SKIP)('MCP ToolHandler (integration)', () => {
  let svc: MemoryService;
  let handler: ToolHandler;
  const ns = `mcp_unit_${Date.now()}`;
  const createdIds: string[] = [];
  let dataDir: string;

  beforeAll(async () => {
    // The embedded engine in a temporary data directory, and the local
    // embedder on the fixture model: embeddings are on (KD-1, Q-07).
    dataDir = mkdtempSync(path.join(tmpdir(), 'nc-mcp-tools-'));
    svc = new MemoryService({
      surrealdb: {
        url: embeddedSurrealUrl(dataDir),
        user: 'root',
        pass: 'root',
        namespace: 'memory',
        database: 'stack',
      },
      vectorStore: { kind: 'surreal' },
      embedding: { provider: 'local-onnx', modelDir: MODEL_DIR, allowFixture: true, useEnvFallback: false },
    });
    await svc.connect();
    handler = new ToolHandler(svc);
  });

  afterAll(async () => {
    for (const id of createdIds) await svc.deleteMemory({ id, namespace: ns }).catch(() => {});
    await svc.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('exposes the full v1.3 tool surface', () => {
    const names = handler.getToolDefinitions().map((t) => t.name);
    for (const tool of ['memory_store', 'memory_search', 'memory_ingest', 'memory_current', 'memory_update', 'memory_wakeup']) {
      expect(names).toContain(tool);
    }
  });

  it('memory_wakeup depth=index returns a compact one-line-per-memory index', async () => {
    const store = await handler.handleTool('memory_store', {
      content: `wakeup index probe: the project deploys via docker compose on unraid ${ns}`,
      memoryType: 'semantic',
      namespace: ns,
      salience: 9,
    });
    createdIds.push(parse(store).id);

    const result = await handler.handleTool('memory_wakeup', { namespace: ns, depth: 'index' });
    const body = parse(result);
    expect(body.depth).toBe('index');
    expect(body.indexed).toBeGreaterThan(0);
    expect(body.index[0]).toMatch(/^[a-zA-Z0-9]{8} \[s9\] /); // <id-suffix> [<type><salience>] <gist>
    // Budget: the whole index stays tiny (~150 tokens).
    expect((body.index as string[]).join('\n').length).toBeLessThanOrEqual(700);
  });

  it('memory_update patches content and bumps the version', async () => {
    const store = await handler.handleTool('memory_store', {
      content: `update probe original ${ns}`,
      memoryType: 'semantic',
      namespace: ns,
    });
    const id = parse(store).id;
    createdIds.push(id);

    const update = await handler.handleTool('memory_update', {
      id,
      namespace: ns,
      content: `update probe corrected ${ns}`,
      salience: 8,
    });
    const body = parse(update);
    expect(body.updated).toBe(true);
    expect(body.version).toBe(2);
    expect(body.reEmbedded).toBe(true); // embeddings are on in this test (KD-1)

    const recall = await handler.handleTool('memory_recall', { id, namespace: ns });
    expect(parse(recall).content ?? JSON.stringify(parse(recall))).toContain('corrected');
  });

  it('memory_update errors cleanly on unknown ids', async () => {
    const result = await handler.handleTool('memory_update', {
      id: 'does-not-exist',
      namespace: ns,
      salience: 1,
    });
    expect(result.isError).toBe(true);
  });
});
