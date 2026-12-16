/**
 * The namespace limit is one core check. REST registration, an MCP write
 * (createMemory) and PMF import fail the same way on the 4th namespace.
 * Authenticated list, decay and backfill use the token namespace only.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MemoryService,
  MemoryType,
  embeddedSurrealUrl,
} from '../../packages/core/src/index.js';
import { InMemoryJobSink } from '../../packages/core/src/adapters/vector-store.js';
import {
  backfillForCaller,
  decayForCaller,
  listMemoriesForCaller,
} from '../../packages/shell/src/http/middleware/auth.js';

const LIMIT_TEXT = /https?:|memory-stack|\.com|\$\d/;
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function openService(): Promise<MemoryService> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-ns-limit-'));
  dirs.push(dataDir);
  const svc = new MemoryService({
    surrealdb: {
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'memory',
      database: 'stack',
    },
    vectorStore: { kind: 'surreal' },
    embedding: { useEnvFallback: false },
  });
  await svc.connect();
  svc.setNamespaceQuota({ limit: 3, tier: 'unregistered' });
  return svc;
}

function assertLimit(error: unknown, current: number): void {
  const limit = error as {
    message: string;
    limit: number;
    current: number;
    tier: string;
    code: string;
    statusCode: number;
    constructor: { name: string };
  };
  expect(limit.constructor.name).toBe('NamespaceLimitError');
  expect(limit.message).toBe('Namespace limit reached (max 3 for unregistered tier)');
  expect(limit.message).not.toMatch(LIMIT_TEXT);
  expect(limit.limit).toBe(3);
  expect(limit.current).toBe(current);
  expect(limit.tier).toBe('unregistered');
  expect(limit.code).toBe('NAMESPACE_LIMIT_REACHED');
  expect(limit.statusCode).toBe(403);
}

describe('namespace limit', () => {
  it('rejects the 4th namespace the same way on REST, MCP write and PMF import', async () => {
    const rest = await openService();
    const mcp = await openService();
    const imported = await openService();
    try {
      await rest.registerNamespace('alpha');
      await rest.registerNamespace('beta');
      await rest.registerNamespace('gamma');
      await mcp.createMemory({ content: 'mcp alpha', memoryType: MemoryType.SEMANTIC, namespace: 'alpha' });
      await mcp.createMemory({ content: 'mcp beta', memoryType: MemoryType.SEMANTIC, namespace: 'beta' });
      await mcp.createMemory({ content: 'mcp gamma', memoryType: MemoryType.SEMANTIC, namespace: 'gamma' });
      await imported.registerNamespace('alpha');
      await imported.registerNamespace('beta');
      await imported.registerNamespace('gamma');

      const restError = await rest.registerNamespace('delta').then(() => null, (error: unknown) => error);
      const mcpError = await mcp.createMemory({
        content: 'mcp delta',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'delta',
      }).then(() => null, (error: unknown) => error);
      const importError = await imported.importFromPMF(
        { header: { source: { namespace: 'delta' } } } as never,
        { targetNamespace: 'delta' },
      ).then(() => null, (error: unknown) => error);

      assertLimit(restError, 3);
      assertLimit(mcpError, 3);
      assertLimit(importError, 3);
      expect((restError as Error).message).toBe((mcpError as Error).message);
      expect((mcpError as Error).message).toBe((importError as Error).message);

      const again = await mcp.createMemory({
        content: 'mcp gamma again',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'gamma',
      });
      expect(again.id.namespace).toBe('gamma');
    } finally {
      await rest.disconnect();
      await mcp.disconnect();
      await imported.disconnect();
    }
  });

  it('counts the default namespace toward the limit of 3', async () => {
    const svc = await openService();
    try {
      await svc.registerNamespace('default');
      await svc.registerNamespace('alpha');
      await svc.registerNamespace('beta');
      const error = await svc.registerNamespace('gamma').then(() => null, (caught: unknown) => caught);
      assertLimit(error, 3);
    } finally {
      await svc.disconnect();
    }
  });
});

describe('caller namespace binding', () => {
  const token = { namespaceClaim: 'alpha', scopes: ['memories:write'], id: 'tokens:alpha' };
  const requested = { namespace: 'beta', limit: 10, includeInvalidated: true };

  it('passes the token namespace into list, decay and backfill', async () => {
    const seen: string[] = [];
    const page = [{
      id: { id: 'm1', namespace: 'alpha' },
      content: 'row',
      metadata: {
        salience: 8,
        decayRate: 30,
        lastDecayCalculation: new Date('2020-01-01T00:00:00.000Z'),
        effectiveSalience: 8,
      },
    }];
    const service = {
      async listMemoriesById(options: { namespace?: string }) {
        seen.push(options.namespace ?? '');
        return page;
      },
      async updateMemory() {},
      getEmbeddingService() {
        return {
          isEnabled: () => true,
          embed: async (texts: string | string[]) => {
            const list = Array.isArray(texts) ? texts : [texts];
            return list.map(() => [0.25]);
          },
        };
      },
      async hasEmbedding() {
        return false;
      },
      async storeEmbedding() {
        return true;
      },
    };
    await listMemoriesForCaller(service as unknown as MemoryService, token, requested);
    await decayForCaller(
      service as unknown as MemoryService,
      token,
      requested,
      { now: () => new Date('2026-01-01T00:00:00.000Z') },
    );
    await backfillForCaller(
      service as unknown as MemoryService,
      new InMemoryJobSink(),
      token,
      requested,
    );
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((namespace) => namespace === 'alpha')).toBe(true);
    expect(seen).not.toContain('beta');
    expect(seen).not.toContain('');
  });

  it('decays and lists only the token namespace when the request names another', async () => {
    const svc = await openService();
    svc.setNamespaceQuota(null);
    try {
      const start = new Date('2020-01-01T00:00:00.000Z');
      const alpha = await svc.createMemory({
        content: 'alpha row',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'alpha',
        salience: 8,
      });
      const beta = await svc.createMemory({
        content: 'beta row',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'beta',
        salience: 8,
      });
      await svc.updateMemory(alpha.id, { lastDecayCalculation: start, effectiveSalience: 8 });
      await svc.updateMemory(beta.id, { lastDecayCalculation: start, effectiveSalience: 8 });
      await decayForCaller(svc, token, { namespace: 'beta' }, {
        now: () => new Date('2026-01-01T00:00:00.000Z'),
      });
      const listed = await listMemoriesForCaller(svc, token, { namespace: 'beta', includeInvalidated: true });
      expect(listed.every((memory) => memory.id.namespace === 'alpha')).toBe(true);
      const betaRead = await svc.getMemory(beta.id);
      const alphaRead = await svc.getMemory(alpha.id);
      expect(betaRead!.metadata.effectiveSalience).toBe(8);
      expect(alphaRead!.metadata.effectiveSalience).toBeLessThan(8);
    } finally {
      await svc.disconnect();
    }
  });
});
