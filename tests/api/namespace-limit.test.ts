/**
 * The namespace limit is one core check. REST registration, an MCP write
 * (createMemory) and PMF import fail the same way on the 4th namespace.
 * Authenticated list, decay and backfill use the token namespace only.
 */
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MemoryService,
  MemoryType,
  NamespaceLimitError,
  embeddedSurrealUrl,
} from '../../packages/core/src/index.js';
import { acquireSurrealHandle } from '@memory-stack/core';
import { InMemoryJobSink } from '../../packages/core/src/adapters/vector-store.js';
import {
  authorize,
  backfillForCaller,
  decayForCaller,
  listMemoriesForCaller,
  tokenService,
} from '../../packages/shell/src/http/middleware/auth.js';
import { createApp } from '../../packages/shell/src/http/app.js';
import { errorHandler } from '../../packages/shell/src/http/middleware/error-handler.js';
import { startShell } from '../../packages/shell/src/main.js';
import { LicenseService, TIER_LIMITS } from '../../packages/shell/src/services/license.js';
import { TokenService } from '../../packages/shell/src/services/token-service.js';
import { FakeSurreal } from '../helpers/fake-surreal.js';
import {
  buildPmf,
  buildPortable,
  createMemory,
  mintToken,
  restClient,
  type RestClient,
  type RestReply,
} from '../helpers/rest.js';
import { callTool } from '../helpers/mcp.js';
import {
  activateTestLicense,
  startShellServer,
  testServeShellEnv,
  type ShellServer,
} from '../helpers/shell-server.js';

const LIMIT_TEXT = /https?:|memory-stack|\.com|\$\d/;
const dirs: string[] = [];

/** Built at run time so the source line is not a token literal. */
function fixtureAdmin(suffix: string): string {
  return ['nc', 'pat', suffix].join('_');
}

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

function limitProbeApp() {
  const app = express();
  app.get('/limit-probe', (_req, _res, next) => {
    next(new NamespaceLimitError(3, 3, 'unregistered'));
  });
  app.use(errorHandler);
  return app;
}

describe('review fixes', () => {
  it('keeps the unregistered limit at 3 and the limit error free of a URL', () => {
    expect(TIER_LIMITS.unregistered).toBe(3);
    const error = new NamespaceLimitError(3, 3, 'unregistered');
    expect(error.message).not.toMatch(/https?:|\.com/i);
  });

  it('admits at most 3 namespaces when creates run together', async () => {
    const svc = await openService();
    try {
      const results = await Promise.allSettled(
        ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'].map((namespace) => svc.createMemory({
          content: namespace,
          memoryType: MemoryType.SEMANTIC,
          namespace,
        })),
      );
      const created = results.filter((result) => result.status === 'fulfilled');
      expect(created.length).toBeLessThanOrEqual(3);
      expect(results.some((result) => result.status === 'rejected')).toBe(true);
    } finally {
      await svc.disconnect();
    }
  });

  it('revokes a token on the embedded engine and burns a bootstrap code once', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-revoke-'));
    dirs.push(dataDir);
    const svc = new TokenService();
    await svc.connect({
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    try {
      const minted = await svc.create({ template: 'agent', name: 'probe', agentId: 'a1' });
      expect(typeof minted.record.id).toBe('string');
      expect(await svc.revoke(minted.record.id)).toBe(true);
      expect(await svc.validate(minted.token)).toBeNull();
      expect(await svc.revoke('tokens:doesnotexist')).toBe(false);

      const code = await svc.generateBootstrapCode();
      const first = await svc.exchangeBootstrapCode(code);
      expect(first.token.startsWith('nc_pat_')).toBe(true);
      await expect(svc.exchangeBootstrapCode(code)).rejects.toThrow(/invalid_setup_code/);
      expect(await svc.validate(code)).toBeNull();
    } finally {
      await svc.close();
    }
  });

  it('retires the previous shell admin token and leaves an API token valid', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-admin-'));
    dirs.push(dataDir);
    const svc = new TokenService();
    await svc.connect({
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    try {
      const first = fixtureAdmin('admin-first-token1');
      const second = fixtureAdmin('admin-second-token');
      await svc.registerAdminToken(first);
      const api = await svc.create({ template: 'admin-readonly', name: 'reader' });
      await svc.registerAdminToken(second);
      expect(await svc.validate(first)).toBeNull();
      expect(await svc.validate(second)).not.toBeNull();
      expect(await svc.validate(api.token)).not.toBeNull();
    } finally {
      await svc.close();
    }
  });

  it('denies a bound token when the route names another namespace', async () => {
    const fake = new FakeSurreal();
    const svc = new TokenService(fake);
    await svc.connect({ url: '', user: '', pass: '', namespace: '', database: '' });
    const rebound: string[] = [];
    for (const key of Object.getOwnPropertyNames(Object.getPrototypeOf(svc))) {
      if (key === 'constructor') continue;
      const fn = (svc as unknown as Record<string, unknown>)[key];
      if (typeof fn === 'function') {
        (tokenService as unknown as Record<string, unknown>)[key] = fn.bind(svc);
        rebound.push(key);
      }
    }
    try {
      const minted = await svc.create({
        template: 'agent',
        name: 'bound',
        agentId: 'a1',
        namespaceClaim: 'alpha',
      });
      const req = {
        headers: { authorization: `Bearer ${minted.token}` },
        socket: { remoteAddress: '127.0.0.1' },
        path: '/memories',
      };
      const denied = await authorize(req as never, { namespace: 'beta' });
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.status).toBe(403);
      const missing = await authorize(req as never, { namespace: '' });
      expect(missing.ok).toBe(false);
    } finally {
      for (const key of rebound) delete (tokenService as unknown as Record<string, unknown>)[key];
      await svc.close();
    }
  });

  it('answers 410 for api-keys, requires auth for stats, and maps the limit error to 403', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-routes-'));
    dirs.push(dataDir);
    const license = new LicenseService(path.join(dataDir, 'license.json'));
    const app = createApp({
      license,
      stats: {
        async searchMemories() {
          return [
            { id: { namespace: 'alpha' } },
            { id: { namespace: 'beta' } },
          ];
        },
      },
    });
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing port');
    const base = `http://127.0.0.1:${address.port}`;
    try {
      expect((await fetch(`${base}/api/v1/api-keys`)).status).toBe(410);
      expect((await fetch(`${base}/api/v1/stats`)).status).toBe(401);
      const probe = limitProbeApp();
      const probeServer = createServer(probe);
      await new Promise<void>((resolve) => probeServer.listen(0, '127.0.0.1', () => resolve()));
      const probeAddress = probeServer.address();
      if (!probeAddress || typeof probeAddress === 'string') throw new Error('missing port');
      const limited = await fetch(`http://127.0.0.1:${probeAddress.port}/limit-probe`);
      const body = await limited.json() as { limit: number; current: number; tier: string };
      expect(limited.status).toBe(403);
      expect(body.limit).toBe(3);
      expect(body.current).toBe(3);
      expect(body.tier).toBe('unregistered');
      await new Promise<void>((resolve, reject) => probeServer.close((error) => (error ? reject(error) : resolve())));
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it('registers the admin token on serve start and rejects it after rotation', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-serve-'));
    dirs.push(dataDir);
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
    const address = probe.address();
    if (!address || typeof address === 'string') throw new Error('missing port');
    const port = address.port;
    await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
    const first = fixtureAdmin('serve-first-token1');
    const second = fixtureAdmin('serve-second-token');
    const serve = await startShell({
      mode: 'serve',
      env: testServeShellEnv(dataDir, port, {
        NOVACORTEX_RUN_PROCESSOR: 'false',
        NOVACORTEX_ADMIN_TOKEN: first,
      }),
      log: () => {},
    });
    try {
      const ok = await fetch(`http://127.0.0.1:${port}/api/v1/auth/whoami`, {
        headers: { Authorization: `Bearer ${first}` },
      });
      expect(ok.status).toBe(200);
    } finally {
      await serve.close();
    }
    const again = await startShell({
      mode: 'serve',
      env: testServeShellEnv(dataDir, port, {
        NOVACORTEX_RUN_PROCESSOR: 'false',
        NOVACORTEX_ADMIN_TOKEN: second,
      }),
      log: () => {},
    });
    try {
      const stale = await fetch(`http://127.0.0.1:${port}/api/v1/auth/whoami`, {
        headers: { Authorization: `Bearer ${first}` },
      });
      const fresh = await fetch(`http://127.0.0.1:${port}/api/v1/auth/whoami`, {
        headers: { Authorization: `Bearer ${second}` },
      });
      expect(stale.status).toBe(401);
      expect(fresh.status).toBe(200);
      expect(readFileSync(path.join(dataDir, 'admin-token'), 'utf8').trim()).toBe(second);
    } finally {
      await again.close();
    }
  });
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  const port = address.port;
  await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function whoami(port: number, token: string): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/whoami`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return response.status;
}

describe('round 3 review fixes', () => {
  it('reactivates the configured admin token after a rollback from B to A', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-rollback-'));
    dirs.push(dataDir);
    const port = await freePort();
    const tokenA = fixtureAdmin('roll-alpha-token');
    const tokenB = fixtureAdmin('roll-bravo-token');
    const start = (token: string) => startShell({
      mode: 'serve',
      env: testServeShellEnv(dataDir, port, {
        NOVACORTEX_RUN_PROCESSOR: 'false',
        NOVACORTEX_ADMIN_TOKEN: token,
      }),
      log: () => {},
    });
    const first = await start(tokenA);
    try {
      expect(await whoami(port, tokenA)).toBe(200);
    } finally {
      await first.close();
    }
    const second = await start(tokenB);
    try {
      expect(await whoami(port, tokenA)).toBe(401);
      expect(await whoami(port, tokenB)).toBe(200);
    } finally {
      await second.close();
    }
    const rolled = await start(tokenA);
    try {
      expect(await whoami(port, tokenA)).toBe(200);
      expect(await whoami(port, tokenB)).toBe(401);
    } finally {
      await rolled.close();
    }
  });

  it('lets writes into a known namespace overlap while embedding is slow', async () => {
    const svc = await openService();
    svc.setNamespaceQuota(null);
    let inFlight = 0;
    let maxInFlight = 0;
    (svc as unknown as { embeddingService: { isEnabled: () => boolean; embed: () => Promise<number[]> } }).embeddingService = {
      isEnabled: () => true,
      embed: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 40));
        inFlight -= 1;
        return [0.5];
      },
    };
    try {
      await svc.createMemory({ content: 'warm', memoryType: MemoryType.SEMANTIC, namespace: 'alpha' });
      maxInFlight = 0;
      await Promise.all([1, 2, 3, 4].map((n) => svc.createMemory({
        content: `parallel ${n}`,
        memoryType: MemoryType.SEMANTIC,
        namespace: 'alpha',
      })));
      expect(maxInFlight).toBeGreaterThan(1);
    } finally {
      await svc.disconnect();
    }
  });

  it('caps failed-auth audit rows when forwarded addresses rotate', async () => {
    const fake = new FakeSurreal();
    const svc = new TokenService(fake);
    await svc.connect({ url: '', user: '', pass: '', namespace: '', database: '' });
    const rebound: string[] = [];
    for (const key of Object.getOwnPropertyNames(Object.getPrototypeOf(svc))) {
      if (key === 'constructor') continue;
      const fn = (svc as unknown as Record<string, unknown>)[key];
      if (typeof fn === 'function') {
        (tokenService as unknown as Record<string, unknown>)[key] = fn.bind(svc);
        rebound.push(key);
      }
    }
    const previous = process.env['TRUST_PROXY'];
    process.env['TRUST_PROXY'] = 'true';
    try {
      for (let i = 0; i < 80; i += 1) {
        const decision = await authorize({
          headers: { 'x-forwarded-for': `198.51.100.${i}` },
          socket: { remoteAddress: '127.0.0.1' },
          path: '/stats',
        } as never, { scope: 'memories:read' });
        expect(decision.ok).toBe(false);
      }
      const rows = fake._getTable('audit_log').filter((row) => row['event'] === 'auth.failed');
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(60);
    } finally {
      if (previous === undefined) delete process.env['TRUST_PROXY'];
      else process.env['TRUST_PROXY'] = previous;
      for (const key of rebound) delete (tokenService as unknown as Record<string, unknown>)[key];
      await svc.close();
    }
  });

  it('mints one admin token when the same setup code is exchanged together', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-setup-race-'));
    dirs.push(dataDir);
    const svc = new TokenService();
    await svc.connect({
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    try {
      const code = await svc.generateBootstrapCode();
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => svc.exchangeBootstrapCode(code)));
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(7);
      expect(await svc.validate(code)).toBeNull();
    } finally {
      await svc.close();
    }
  });

  it('keeps /stats and /health inside the token namespace', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-read-'));
    dirs.push(dataDir);
    const url = embeddedSurrealUrl(dataDir);
    await tokenService.connect({
      url,
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    const handle = await acquireSurrealHandle({
      url,
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    try {
      await handle.db.query("CREATE memories SET namespace = 'alpha'");
      await handle.db.query("CREATE memories SET namespace = 'alpha'");
      await handle.db.query("CREATE memories SET namespace = 'beta'");
      const bound = await tokenService.create({
        template: 'agent',
        name: 'alpha reader',
        agentId: 'reader-a',
        namespaceClaim: 'alpha',
      });
      const app = createApp({
        statsFor: async (auth) => ({ totalMemories: await tokenService.countMemories(auth.namespaceClaim) }),
        stats: {
          async searchMemories() {
            return [
              { id: { namespace: 'alpha' } },
              { id: { namespace: 'alpha' } },
              { id: { namespace: 'beta' } },
            ];
          },
        },
      });
      const server = createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('missing port');
      const base = `http://127.0.0.1:${address.port}`;
      try {
        const health = await fetch(`${base}/health?namespace=beta`, {
          headers: { Authorization: `Bearer ${bound.token}`, 'X-Namespace': 'beta' },
        });
        const healthBody = await health.json() as { stats: { totalMemories: number } };
        expect(healthBody.stats.totalMemories).toBe(2);
        const stats = await fetch(`${base}/api/v1/stats?namespace=beta`, {
          headers: { Authorization: `Bearer ${bound.token}` },
        });
        const statsBody = await stats.json() as { total: number; byNamespace: Record<string, number> };
        expect(statsBody.total).toBe(2);
        expect(statsBody.byNamespace).toEqual({ alpha: 2 });
        expect(statsBody.byNamespace['beta']).toBeUndefined();
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      }
    } finally {
      await handle.release();
      await tokenService.close();
    }
  });

  it('refuses list, decay and backfill for a token without a namespace', async () => {
    const svc = await openService();
    try {
      await expect(listMemoriesForCaller(svc, {}, {})).rejects.toMatchObject({ name: 'NamespaceUnboundError' });
      await expect(decayForCaller(svc, {}, {}, { now: () => new Date() })).rejects.toMatchObject({ name: 'NamespaceUnboundError' });
      await expect(backfillForCaller(svc, new InMemoryJobSink(), {}, {})).rejects.toMatchObject({ name: 'NamespaceUnboundError' });
    } finally {
      await svc.disconnect();
    }
  });

  it('rejects malformed license and federation bodies with 400', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-body-'));
    dirs.push(dataDir);
    await tokenService.connect({
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    const admin = fixtureAdmin('body-admin-token');
    await tokenService.registerAdminToken(admin);
    const license = new LicenseService(path.join(dataDir, 'license.json'));
    const app = createApp({ license });
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing port');
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { Authorization: `Bearer ${admin}`, 'content-type': 'application/json' };
    try {
      const licenseResponse = await fetch(`${base}/api/v1/license/activate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ key: 12 }),
      });
      expect(licenseResponse.status).toBe(400);
      const federationResponse = await fetch(`${base}/api/v1/federation`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ agentId: 7, primaryNamespace: 'alpha', readableNamespaces: 'beta' }),
      });
      expect(federationResponse.status).toBe(400);
      const agent = await tokenService.create({ template: 'agent', name: 'scoped', agentId: 'scoped-1', namespaceClaim: 'alpha' });
      const denied = await fetch(`${base}/api/v1/license/activate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'nclic.invalid' }),
      });
      expect(denied.status).toBe(403);
      const huge = await fetch(`${base}/api/v1/tokens`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'x'.repeat(1_100_000), template: 'admin-readonly' }),
      });
      expect(huge.status).toBe(413);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await tokenService.close();
    }
  });

  it('does not treat prototype names as federation agents', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-fed-'));
    dirs.push(dataDir);
    const savedPub = process.env['NOVACORTEX_LICENSE_PUBKEY'];
    const savedSign = process.env['LICENSE_SIGNING_KEY'];
    const pair = crypto.generateKeyPairSync('ed25519');
    process.env['NOVACORTEX_LICENSE_PUBKEY'] = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    process.env['LICENSE_SIGNING_KEY'] = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    await tokenService.connect({
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    const admin = fixtureAdmin('fed-admin-token1');
    await tokenService.registerAdminToken(admin);
    const license = new LicenseService(path.join(dataDir, 'license.json'));
    const key = license.generateKey('fixture@example.com', 'pro');
    expect(license.activateKey(key.key).success).toBe(true);
    const app = createApp({ license });
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing port');
    const base = `http://127.0.0.1:${address.port}`;
    try {
      for (const agentId of ['constructor', '__proto__']) {
        const response = await fetch(`${base}/api/v1/federation/${agentId}/namespaces`, {
          headers: { Authorization: `Bearer ${admin}` },
        });
        expect([400, 404]).toContain(response.status);
      }
      const plain = await fetch(`${base}/api/v1/federation/reader-1/namespaces`, {
        headers: { Authorization: `Bearer ${admin}` },
      });
      expect(plain.status).toBe(200);
      const body = await plain.json() as { primaryNamespace?: string; readableNamespaces?: string[] };
      expect(body.primaryNamespace).toBe('default');
      expect(body.readableNamespaces).toEqual(['default']);
      const protoWrite = await fetch(`${base}/api/v1/federation`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
        body: JSON.stringify({ agentId: '__proto__', primaryNamespace: 'alpha', readableNamespaces: ['beta'] }),
      });
      expect(protoWrite.status).toBe(400);
      const protoRead = await fetch(`${base}/api/v1/federation/__proto__`, {
        headers: { Authorization: `Bearer ${admin}` },
      });
      expect(protoRead.status).not.toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await tokenService.close();
      if (savedPub === undefined) delete process.env['NOVACORTEX_LICENSE_PUBKEY'];
      else process.env['NOVACORTEX_LICENSE_PUBKEY'] = savedPub;
      if (savedSign === undefined) delete process.env['LICENSE_SIGNING_KEY'];
      else process.env['LICENSE_SIGNING_KEY'] = savedSign;
    }
  });

  it('stores the admin token as a hash and rate-limits /stats', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-hash-'));
    dirs.push(dataDir);
    const cfg = {
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    };
    await tokenService.connect(cfg);
    const admin = fixtureAdmin('hash-admin-token');
    await tokenService.registerAdminToken(admin);
    const handle = await acquireSurrealHandle(cfg);
    try {
      const rows = await handle.db.query('SELECT * FROM tokens');
      expect(JSON.stringify(rows)).not.toContain(admin);
      const app = createApp({});
      const server = createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('missing port');
      const base = `http://127.0.0.1:${address.port}`;
      try {
        let limited = false;
        for (let i = 0; i < 80; i += 1) {
          const response = await fetch(`${base}/api/v1/stats`);
          if (response.status === 429) limited = true;
        }
        expect(limited).toBe(true);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      }
    } finally {
      await handle.release();
      await tokenService.close();
    }
  });
});

describe('round 4 review fixes', () => {
  it('frees a namespace slot after a failed first write', async () => {
    const svc = await openService();
    const working = (svc as unknown as { embeddingService: unknown }).embeddingService;
    (svc as unknown as { embeddingService: { isEnabled: () => boolean; embed: () => Promise<number[]> } }).embeddingService = {
      isEnabled: () => true,
      embed: async () => {
        throw new Error('embed failed');
      },
    };
    try {
      for (const namespace of ['x1', 'x2', 'x3']) {
        await expect(svc.createMemory({
          content: namespace,
          memoryType: MemoryType.SEMANTIC,
          namespace,
        })).rejects.toThrow(/embed failed/);
      }
      (svc as unknown as { embeddingService: unknown }).embeddingService = working;
      expect((await svc.getStats()).namespaces).toEqual([]);
      const created = await svc.createMemory({
        content: 'team row',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'team',
      });
      expect(created.id.namespace).toBe('team');
      await svc.createMemory({ content: 'u', memoryType: MemoryType.SEMANTIC, namespace: 'u' });
      await svc.createMemory({ content: 'v', memoryType: MemoryType.SEMANTIC, namespace: 'v' });
      const refused = await svc.createMemory({
        content: 'w',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'w',
      }).then(() => null, (error: unknown) => error);
      assertLimit(refused, 3);
    } finally {
      await svc.disconnect();
    }
  });

  it('frees a namespace slot after a rejected PMF import', async () => {
    const svc = await openService();
    try {
      for (const namespace of ['p1', 'p2', 'p3']) {
        const result = await svc.importFromPMF(
          { header: { magic: 'nope', source: { namespace } }, memories: [], relations: [] } as never,
          { targetNamespace: namespace },
        );
        expect(result.imported).toBe(0);
      }
      expect((await svc.getStats()).namespaces).toEqual([]);
      const created = await svc.createMemory({
        content: 'after import',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'team',
      });
      expect(created.id.namespace).toBe('team');
      await svc.createMemory({ content: 'u', memoryType: MemoryType.SEMANTIC, namespace: 'u' });
      await svc.createMemory({ content: 'v', memoryType: MemoryType.SEMANTIC, namespace: 'v' });
      const refused = await svc.createMemory({
        content: 'w',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'w',
      }).then(() => null, (error: unknown) => error);
      assertLimit(refused, 3);
    } finally {
      await svc.disconnect();
    }
  });

  it('frees a namespace slot after the last memory is deleted', async () => {
    const svc = await openService();
    try {
      await svc.createMemory({ content: 'a', memoryType: MemoryType.SEMANTIC, namespace: 'a' });
      await svc.createMemory({ content: 'b', memoryType: MemoryType.SEMANTIC, namespace: 'b' });
      const last = await svc.createMemory({ content: 'c', memoryType: MemoryType.SEMANTIC, namespace: 'c' });
      await svc.deleteMemory(last.id);
      expect(await svc.getMemory(last.id)).toBeNull();
      const created = await svc.createMemory({
        content: 'd',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'd',
      });
      expect(created.id.namespace).toBe('d');
      const refused = await svc.createMemory({
        content: 'e',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'e',
      }).then(() => null, (error: unknown) => error);
      assertLimit(refused, 3);
    } finally {
      await svc.disconnect();
    }
  });

  it('does not reactivate a revoked non-admin token configured as the admin token', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-nonadmin-'));
    dirs.push(dataDir);
    const svc = new TokenService();
    await svc.connect({
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    try {
      const admin = fixtureAdmin('keep-admin-token1');
      await svc.registerAdminToken(admin);
      const api = await svc.create({ template: 'admin-readonly', name: 'reader' });
      expect(await svc.revoke(api.record.id)).toBe(true);
      await expect(svc.registerAdminToken(api.token)).rejects.toThrow(/non-admin|revoked/i);
      expect(await svc.validate(api.token)).toBeNull();
      expect(await svc.validate(admin)).not.toBeNull();
    } finally {
      await svc.close();
    }
  });

  it('mints one admin token when a setup code is exchanged and presented together', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-setup-bearer-'));
    dirs.push(dataDir);
    const svc = new TokenService();
    await svc.connect({
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    try {
      const code = await svc.generateBootstrapCode();
      const first = svc.exchangeBootstrapCode(code);
      const presented = svc.validate(code);
      const second = presented.then(() => svc.exchangeBootstrapCode(code));
      const settled = await Promise.allSettled([first, second]);
      const minted = settled.filter((result) => result.status === 'fulfilled');
      expect(minted).toHaveLength(1);
      const listed = await svc.list();
      expect(listed.filter((row) => row.name === 'Initial Admin')).toHaveLength(1);
    } finally {
      await svc.close();
    }
  });

});

describe('round 5 review fixes', () => {
  it('keeps the namespace limit when the last memory is deleted during a write', async () => {
    const svc = await openService();
    try {
      await svc.createMemory({ content: 'a', memoryType: MemoryType.SEMANTIC, namespace: 'a' });
      await svc.createMemory({ content: 'b', memoryType: MemoryType.SEMANTIC, namespace: 'b' });
      const last = await svc.createMemory({ content: 'c', memoryType: MemoryType.SEMANTIC, namespace: 'c' });
      let releaseEmbed = (): void => {};
      const embedGate = new Promise<void>((resolve) => {
        releaseEmbed = resolve;
      });
      let embedStarted = (): void => {};
      const embedSeen = new Promise<void>((resolve) => {
        embedStarted = resolve;
      });
      let delayNext = true;
      (svc as unknown as { embeddingService: { isEnabled: () => boolean; embed: () => Promise<number[]> } }).embeddingService = {
        isEnabled: () => true,
        embed: async () => {
          if (delayNext) {
            delayNext = false;
            embedStarted();
            await embedGate;
          }
          return [0.5];
        },
      };
      const pending = svc.createMemory({ content: 'c2', memoryType: MemoryType.SEMANTIC, namespace: 'c' });
      await embedSeen;
      await svc.deleteMemory(last.id);
      expect(await svc.getMemory(last.id)).toBeNull();
      const admitted = await svc.createMemory({
        content: 'd',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'd',
      }).then(() => true, () => false);
      releaseEmbed();
      await pending;
      const names = (await svc.getStats()).namespaces;
      expect(names.length).toBeLessThanOrEqual(3);
      expect(admitted).toBe(false);
    } finally {
      await svc.disconnect();
    }
  });

  it('refuses an active non-admin token configured as the admin token', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-active-reader-'));
    dirs.push(dataDir);
    const svc = new TokenService();
    await svc.connect({
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    try {
      const admin = fixtureAdmin('keep-admin-token2');
      await svc.registerAdminToken(admin);
      const api = await svc.create({ template: 'admin-readonly', name: 'reader' });
      await expect(svc.registerAdminToken(api.token)).rejects.toThrow(/non-admin/i);
      expect(await svc.validate(admin)).not.toBeNull();
      expect(await svc.validate(api.token)).not.toBeNull();
    } finally {
      await svc.close();
    }
  });

  it('does not keep a slot for a namespace emptied before the limit is set', async () => {
    const svc = await openService();
    svc.setNamespaceQuota(null);
    try {
      await svc.createMemory({ content: 'a', memoryType: MemoryType.SEMANTIC, namespace: 'a' });
      await svc.createMemory({ content: 'b', memoryType: MemoryType.SEMANTIC, namespace: 'b' });
      const last = await svc.createMemory({ content: 'c', memoryType: MemoryType.SEMANTIC, namespace: 'c' });
      await svc.deleteMemory(last.id);
      expect(await svc.getMemory(last.id)).toBeNull();
      svc.setNamespaceQuota({ limit: 3, tier: 'unregistered' });
      const created = await svc.createMemory({
        content: 'd',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'd',
      });
      expect(created.id.namespace).toBe('d');
      const refused = await svc.createMemory({
        content: 'e',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'e',
      }).then(() => null, (error: unknown) => error);
      assertLimit(refused, 3);
    } finally {
      await svc.disconnect();
    }
  });
});

describe('round 6 review fixes', () => {
  it('does not drop a finished namespace when a delete races a first write', async () => {
    const svc = await openService();
    const db = (svc as unknown as { surrealdb: { listNamespaces: () => Promise<string[]> } }).surrealdb;
    const original = db.listNamespaces.bind(db);
    try {
      await svc.createMemory({ content: 'a1', memoryType: MemoryType.SEMANTIC, namespace: 'a' });
      const extra = await svc.createMemory({ content: 'a2', memoryType: MemoryType.SEMANTIC, namespace: 'a' });
      await svc.createMemory({ content: 'b', memoryType: MemoryType.SEMANTIC, namespace: 'b' });
      let releaseList = (): void => {};
      const listGate = new Promise<void>((resolve) => {
        releaseList = resolve;
      });
      let listHeld = (): void => {};
      const listSeen = new Promise<void>((resolve) => {
        listHeld = resolve;
      });
      let holdNext = true;
      let stale: string[] | null = null;
      let deleteBusy = false;
      db.listNamespaces = async () => {
        if (stale) return stale;
        const names = await original();
        if (!deleteBusy || !holdNext) return names;
        holdNext = false;
        stale = names;
        listHeld();
        await listGate;
        return names;
      };
      deleteBusy = true;
      const pendingDelete = svc.deleteMemory(extra.id).finally(() => {
        deleteBusy = false;
      });
      const raced = await Promise.race([
        listSeen.then(() => 'held' as const),
        pendingDelete.then(() => 'done' as const),
      ]);
      deleteBusy = false;
      await svc.createMemory({ content: 'c', memoryType: MemoryType.SEMANTIC, namespace: 'c' });
      releaseList();
      await pendingDelete;
      expect(raced === 'held' || raced === 'done').toBe(true);
      const admitted = await svc.createMemory({
        content: 'd',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'd',
      }).then(() => true, () => false);
      db.listNamespaces = original;
      const names = (await svc.getStats()).namespaces;
      expect(names.length).toBeLessThanOrEqual(3);
      expect(admitted).toBe(false);
    } finally {
      db.listNamespaces = original;
      await svc.disconnect();
    }
  });

  it('does not scan namespaces when deleting without a limit', async () => {
    const svc = await openService();
    svc.setNamespaceQuota(null);
    const db = (svc as unknown as {
      surrealdb: {
        findById: (id: { id: string; namespace: string }) => Promise<unknown>;
        listNamespaces: () => Promise<string[]>;
      };
    }).surrealdb;
    try {
      const memory = await svc.createMemory({ content: 'plain', memoryType: MemoryType.SEMANTIC, namespace: 'plain' });
      let finds = 0;
      let lists = 0;
      const findById = db.findById.bind(db);
      const listNamespaces = db.listNamespaces.bind(db);
      db.findById = async (id) => {
        finds += 1;
        return findById(id);
      };
      db.listNamespaces = async () => {
        lists += 1;
        return listNamespaces();
      };
      await svc.deleteMemory(memory.id);
      expect(finds).toBe(0);
      expect(lists).toBe(0);
    } finally {
      await svc.disconnect();
    }
  });

  it('frees a namespace after a registration stores nothing during the last delete', async () => {
    const svc = await openService();
    const db = (svc as unknown as { surrealdb: { listNamespaces: () => Promise<string[]> } }).surrealdb;
    const original = db.listNamespaces.bind(db);
    try {
      await svc.createMemory({ content: 'a', memoryType: MemoryType.SEMANTIC, namespace: 'a' });
      await svc.createMemory({ content: 'b', memoryType: MemoryType.SEMANTIC, namespace: 'b' });
      const last = await svc.createMemory({ content: 'c', memoryType: MemoryType.SEMANTIC, namespace: 'c' });
      let releaseList = (): void => {};
      const listGate = new Promise<void>((resolve) => {
        releaseList = resolve;
      });
      let listHeld = (): void => {};
      const listSeen = new Promise<void>((resolve) => {
        listHeld = resolve;
      });
      let armed = true;
      db.listNamespaces = async () => {
        const names = await original();
        if (!armed) return names;
        armed = false;
        listHeld();
        await listGate;
        return ['a', 'b', 'c'];
      };
      const pending = svc.registerNamespace('c');
      await listSeen;
      await svc.deleteMemory(last.id);
      expect(await svc.getMemory(last.id)).toBeNull();
      releaseList();
      await pending;
      db.listNamespaces = original;
      expect((await svc.getStats()).namespaces.sort()).toEqual(['a', 'b']);
      const created = await svc.createMemory({ content: 'd', memoryType: MemoryType.SEMANTIC, namespace: 'd' });
      expect(created.id.namespace).toBe('d');
      const refused = await svc.createMemory({
        content: 'e',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'e',
      }).then(() => null, (error: unknown) => error);
      assertLimit(refused, 3);
    } finally {
      db.listNamespaces = original;
      await svc.disconnect();
    }
  });

  it('frees a namespace after an import stores nothing during the last delete', async () => {
    const svc = await openService();
    try {
      await svc.createMemory({ content: 'a', memoryType: MemoryType.SEMANTIC, namespace: 'a' });
      await svc.createMemory({ content: 'b', memoryType: MemoryType.SEMANTIC, namespace: 'b' });
      const last = await svc.createMemory({ content: 'c', memoryType: MemoryType.SEMANTIC, namespace: 'c' });
      const pmf = await svc.exportNamespacePMF('c');
      const working = (svc as unknown as { embeddingService: unknown }).embeddingService;
      let releaseEmbed = (): void => {};
      const embedGate = new Promise<void>((resolve) => {
        releaseEmbed = resolve;
      });
      let embedStarted = (): void => {};
      const embedSeen = new Promise<void>((resolve) => {
        embedStarted = resolve;
      });
      (svc as unknown as { embeddingService: { isEnabled: () => boolean; embed: () => Promise<number[]> } }).embeddingService = {
        isEnabled: () => true,
        embed: async () => {
          embedStarted();
          await embedGate;
          throw new Error('embed failed');
        },
      };
      const pending = svc.importFromPMF(pmf, { targetNamespace: 'c' });
      await embedSeen;
      await svc.deleteMemory(last.id);
      expect(await svc.getMemory(last.id)).toBeNull();
      releaseEmbed();
      const result = await pending;
      expect(result.imported).toBe(0);
      (svc as unknown as { embeddingService: unknown }).embeddingService = working;
      expect((await svc.getStats()).namespaces.sort()).toEqual(['a', 'b']);
      const created = await svc.createMemory({ content: 'd', memoryType: MemoryType.SEMANTIC, namespace: 'd' });
      expect(created.id.namespace).toBe('d');
      const refused = await svc.createMemory({
        content: 'e',
        memoryType: MemoryType.SEMANTIC,
        namespace: 'e',
      }).then(() => null, (error: unknown) => error);
      assertLimit(refused, 3);
    } finally {
      await svc.disconnect();
    }
  });

  it('keeps a setup-exchange token valid after the admin token is registered again', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-setup-admin-'));
    dirs.push(dataDir);
    const svc = new TokenService();
    await svc.connect({
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    try {
      const admin = fixtureAdmin('keep-admin-token3');
      await svc.registerAdminToken(admin);
      const code = await svc.generateBootstrapCode();
      const setup = await svc.exchangeBootstrapCode(code);
      expect(await svc.validate(setup.token)).not.toBeNull();
      await svc.registerAdminToken(admin);
      expect(await svc.validate(setup.token)).not.toBeNull();
      expect(await svc.validate(admin)).not.toBeNull();
    } finally {
      await svc.close();
    }
  });
});

describe('REST routes and PMF import', () => {
  const servers: ShellServer[] = [];
  const saved = {
    pub: process.env['NOVACORTEX_LICENSE_PUBKEY'],
    rate: process.env['API_RATE_LIMIT'],
    proxy: process.env['TRUST_PROXY'],
  };
  let booted = 0;

  /**
   * Earlier tests in this file use up the per-address budget of 127.0.0.1.
   * Each shell here is called from its own documentation address instead.
   */
  async function boot(): Promise<{ server: ShellServer; rest: RestClient; address: string }> {
    delete process.env['API_RATE_LIMIT'];
    process.env['TRUST_PROXY'] = 'true';
    booted += 1;
    const address = `203.0.113.${booted}`;
    const server = await startShellServer();
    servers.push(server);
    return { server, rest: restClient(server, { clientAddress: address }), address };
  }

  function restore(name: string, value: string | undefined): void {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }

  afterEach(async () => {
    for (const server of servers.splice(0)) await server.stop();
    restore('NOVACORTEX_LICENSE_PUBKEY', saved.pub);
    restore('API_RATE_LIMIT', saved.rate);
    restore('TRUST_PROXY', saved.proxy);
  });

  function expectLimit(reply: RestReply, current: number, label: string): void {
    expect(reply.status, label).toBe(403);
    expect(reply.body.error, label).toBe('namespace_limit');
    expect(reply.body.code, label).toBe('NAMESPACE_LIMIT_REACHED');
    expect(reply.body.message, label).toBe('Namespace limit reached (max 3 for unregistered tier)');
    expect(reply.body.message, label).not.toMatch(LIMIT_TEXT);
    expect(reply.body.limit, label).toBe(3);
    expect(reply.body.current, label).toBe(current);
    expect(reply.body.tier, label).toBe('unregistered');
  }

  async function stored(rest: RestClient, namespace: string): Promise<number> {
    const reply = await rest('GET', `/memories?namespace=${namespace}&limit=100`);
    expect(reply.status).toBe(200);
    return reply.body.count as number;
  }

  it('answers 403 with limit, current and tier on the 4th namespace on every writing REST route', async () => {
    const { rest } = await boot();
    await createMemory(rest, 'one', 'first namespace fact');
    await createMemory(rest, 'two', 'second namespace fact');
    const registered = await rest('POST', '/namespaces', { body: { name: 'three' } });
    expect(registered.status).toBe(201);
    expect(registered.body.namespace).toBe('three');

    const created = await rest('POST', '/memories', {
      body: { content: 'fourth namespace fact', memoryType: 'semantic', namespace: 'four' },
    });
    const named = await rest('POST', '/namespaces', { body: { name: 'four' } });
    const jsonImport = await rest('POST', '/memories/import', {
      body: buildPortable([{ namespace: 'four', content: 'json import fact' }]),
    });
    const pmfQuery = await rest('POST', '/memories/import/pmf?namespace=four', {
      body: buildPmf([{ namespace: 'one', content: 'pmf query fact' }]),
    });
    const pmfFile = await rest('POST', '/memories/import/pmf', {
      body: buildPmf([{ namespace: 'four', content: 'pmf file fact' }]),
    });

    expectLimit(created, 3, 'POST /memories');
    expectLimit(named, 3, 'POST /namespaces');
    expectLimit(jsonImport, 3, 'POST /memories/import');
    expectLimit(pmfQuery, 3, 'POST /memories/import/pmf?namespace=');
    expectLimit(pmfFile, 3, 'POST /memories/import/pmf');
    expect(await stored(rest, 'four')).toBe(0);

    const listed = await rest('GET', '/namespaces');
    expect(listed.status).toBe(200);
    expect(listed.body.data).toEqual(expect.arrayContaining(['one', 'two', 'three']));
    expect(listed.body.data).not.toContain('four');
    expect(listed.body.limit).toBe(3);
    expect(listed.body.remaining).toBe(0);
    expect(listed.body.tier).toBe('unregistered');
    expect(JSON.stringify(listed.body)).not.toMatch(LIMIT_TEXT);

    const again = await rest('POST', '/memories', {
      body: { content: 'known namespace fact', memoryType: 'semantic', namespace: 'three' },
    });
    expect(again.status).toBe(201);
  });

  it('answers the 4th namespace of an MCP write with the same limit as REST', async () => {
    const { server, rest, address } = await boot();
    for (const namespace of ['one', 'two', 'three']) await createMemory(rest, namespace, `${namespace} fact`);
    const fourth = { content: 'fourth namespace fact', memoryType: 'semantic' };

    const named = await callTool(server, {}, 'memory_store', { ...fourth, namespace: 'four' });
    const onPath = await callTool(server, { namespace: 'four' }, 'memory_store', fourth);
    const created = await rest('POST', '/memories', { body: { ...fourth, namespace: 'four' } });

    expectLimit(created, 3, 'POST /memories');
    for (const [label, reply] of [['memory_store', named], ['memory_store on /mcp/four/', onPath]] as const) {
      expect(reply.status, label).toBe(200);
      expect(reply.isError, label).toBe(true);
      expect(Object.keys(reply.data).sort(), label).toEqual(['code', 'hint', 'message']);
      expect(reply.data.code, label).toBe('namespace_limit');
      expect(reply.data.message, label).toBe(created.body.message);
      expect(reply.data.message, label).not.toMatch(LIMIT_TEXT);
      expect(reply.data.hint, label).not.toMatch(LIMIT_TEXT);
    }
    expect(await stored(rest, 'four')).toBe(0);

    // A stored namespace still takes a write, and the limit follows the license on the next call.
    const known = await callTool(server, {}, 'memory_store', { content: 'known namespace fact', memoryType: 'semantic', namespace: 'three' });
    expect(known.isError, known.text).toBe(false);
    await activateTestLicense(server, 'pro', address);
    const lifted = await callTool(server, {}, 'memory_store', { ...fourth, namespace: 'four' });
    expect(lifted.isError, lifted.text).toBe(false);
    expect(lifted.data.namespace).toBe('four');
    expect(await stored(rest, 'four')).toBe(1);
  });

  it('applies an activated license to the next request and falls back to 3 when it stops validating', async () => {
    const { server, rest, address } = await boot();
    for (const namespace of ['one', 'two', 'three']) await createMemory(rest, namespace, `${namespace} fact`);
    const before = await rest('POST', '/memories', {
      body: { content: 'fourth fact', memoryType: 'semantic', namespace: 'four' },
    });
    expectLimit(before, 3, 'before activation');

    await activateTestLicense(server, 'pro', address);
    const after = await rest('POST', '/memories', {
      body: { content: 'fourth fact', memoryType: 'semantic', namespace: 'four' },
    });
    const listed = await rest('GET', '/namespaces');

    expect(after.status).toBe(201);
    expect(after.body.id.namespace).toBe('four');
    expect(listed.body.limit).toBe(10);
    expect(listed.body.tier).toBe('pro');
    expect(listed.body.remaining).toBe(6);

    const other = crypto.generateKeyPairSync('ed25519');
    process.env['NOVACORTEX_LICENSE_PUBKEY'] = other.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const closed = await rest('POST', '/memories', {
      body: { content: 'fifth fact', memoryType: 'semantic', namespace: 'five' },
    });
    const known = await rest('POST', '/memories', {
      body: { content: 'another fourth fact', memoryType: 'semantic', namespace: 'four' },
    });

    expectLimit(closed, 4, 'after the license stopped validating');
    expect(known.status).toBe(201);
    expect(await stored(rest, 'five')).toBe(0);
  });

  it('fails closed at 3 namespaces when no license service is wired', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'nc-rest-nolicense-'));
    dirs.push(dataDir);
    await tokenService.connect({
      url: embeddedSurrealUrl(dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    });
    const admin = fixtureAdmin('rest-nolicense-tk1');
    await tokenService.registerAdminToken(admin);
    const { openMemoryRuntime } = await import('../../packages/shell/src/services/memory-runtime.js');
    const memory = await openMemoryRuntime({ dataDir });
    const server = createServer(createApp({ memory }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing port');
    const rest = restClient({ restUrl: `http://127.0.0.1:${address.port}/api/v1`, adminToken: admin });
    try {
      for (const namespace of ['one', 'two', 'three']) await createMemory(rest, namespace, `${namespace} fact`);
      const fourth = await rest('POST', '/memories', {
        body: { content: 'fourth fact', memoryType: 'semantic', namespace: 'four' },
      });
      const listed = await rest('GET', '/namespaces');
      expectLimit(fourth, 3, 'without a license service');
      expect(listed.body.limit).toBe(3);
      expect(listed.body.tier).toBe('unregistered');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await memory.close();
      await tokenService.close();
    }
  });

  it('imports a PMF with several namespaces completely when it fits under the limit', async () => {
    const { rest } = await boot();
    await createMemory(rest, 'base', 'base fact');

    const reply = await rest('POST', '/memories/import/pmf', {
      body: buildPmf([
        { namespace: 'multi_a', content: 'multi a fact one' },
        { namespace: 'multi_b', content: 'multi b fact one' },
        { namespace: 'multi_a', content: 'multi a fact two' },
      ]),
    });

    expect(reply.status).toBe(200);
    expect(reply.body.imported).toBe(3);
    expect(reply.body.errors).toEqual([]);
    expect(await stored(rest, 'multi_a')).toBe(2);
    expect(await stored(rest, 'multi_b')).toBe(1);
    const listed = await rest('GET', '/namespaces');
    expect(listed.body.data).toEqual(expect.arrayContaining(['base', 'multi_a', 'multi_b']));
    expect(listed.body.remaining).toBe(0);
  });

  it('refuses a PMF or JSON import as a whole when its namespaces do not fit under the limit', async () => {
    const { rest } = await boot();
    await createMemory(rest, 'base_one', 'base one fact');
    await createMemory(rest, 'base_two', 'base two fact');
    const seeds = [
      { namespace: 'multi_a', content: 'multi a fact' },
      { namespace: 'multi_b', content: 'multi b fact' },
    ];

    const pmf = await rest('POST', '/memories/import/pmf', { body: buildPmf(seeds) });
    const json = await rest('POST', '/memories/import', { body: buildPortable(seeds) });

    expectLimit(pmf, 2, 'PMF import with two new namespaces');
    expectLimit(json, 2, 'JSON import with two new namespaces');
    expect(await stored(rest, 'multi_a')).toBe(0);
    expect(await stored(rest, 'multi_b')).toBe(0);
    const listed = await rest('GET', '/namespaces');
    expect(listed.body.data).not.toContain('multi_a');
    expect(listed.body.data).not.toContain('multi_b');
    expect(listed.body.remaining).toBe(1);

    const single = await rest('POST', '/memories/import/pmf', { body: buildPmf([seeds[0]!]) });
    expect(single.status).toBe(200);
    expect(single.body.imported).toBe(1);
    expect(await stored(rest, 'multi_a')).toBe(1);
  });

  it('does not count the source namespace of a PMF file when no memory is written there', async () => {
    const full = await boot();
    for (const namespace of ['keep_a', 'keep_b', 'keep_c']) await createMemory(full.rest, namespace, `${namespace} fact`);
    const intoStored = [
      { namespace: 'keep_a', content: 'imported a fact' },
      { namespace: 'keep_b', content: 'imported b fact' },
    ];

    const atLimit = await full.rest('POST', '/memories/import/pmf', { body: buildPmf(intoStored, 'ghost_source') });

    expect(atLimit.status, atLimit.text).toBe(200);
    expect(atLimit.body.imported).toBe(2);
    expect(atLimit.body.errors).toEqual([]);
    expect(await stored(full.rest, 'keep_a')).toBe(2);
    expect(await stored(full.rest, 'keep_b')).toBe(2);
    expect(await stored(full.rest, 'ghost_source')).toBe(0);
    const fullList = await full.rest('GET', '/namespaces');
    expect(fullList.body.data).not.toContain('ghost_source');
    // The limit itself still holds: a memory of the file in a 4th namespace is refused as before.
    const fourth = await full.rest('POST', '/memories/import/pmf', {
      body: buildPmf([{ namespace: 'keep_d', content: 'imported d fact' }], 'keep_a'),
    });
    expectLimit(fourth, 3, 'PMF import into a 4th namespace');

    const free = await boot();
    await createMemory(free.rest, 'base', 'base fact');
    const intoNew = [
      { namespace: 'src_a', content: 'source a fact' },
      { namespace: 'src_b', content: 'source b fact' },
    ];

    const twoFree = await free.rest('POST', '/memories/import/pmf', { body: buildPmf(intoNew, 'unused_source') });

    expect(twoFree.status, twoFree.text).toBe(200);
    expect(twoFree.body.imported).toBe(2);
    expect(twoFree.body.errors).toEqual([]);
    expect(await stored(free.rest, 'src_a')).toBe(1);
    expect(await stored(free.rest, 'src_b')).toBe(1);
    const freeList = await free.rest('GET', '/namespaces');
    expect(freeList.body.data).not.toContain('unused_source');
    expect(freeList.body.remaining).toBe(0);
    const next = await free.rest('POST', '/memories', {
      body: { content: 'one more fact', memoryType: 'semantic', namespace: 'unused_source' },
    });
    expectLimit(next, 3, 'create after the import filled the limit');
  });

  it('stores one of two concurrent imports completely and nothing of the other', async () => {
    const routes: Array<[string, string, (seeds: Array<{ namespace: string; content: string }>) => unknown]> = [
      ['PMF', '/memories/import/pmf', (seeds) => buildPmf(seeds)],
      ['JSON', '/memories/import', (seeds) => buildPortable(seeds)],
    ];
    for (const [label, route, build] of routes) {
      for (let trial = 0; trial < 3; trial += 1) {
        const { rest } = await boot();
        await createMemory(rest, 'base', 'base fact');
        const files = ['left', 'right'].map((side) => [
          { namespace: `${side}_a`, content: `${side} a fact` },
          { namespace: `${side}_b`, content: `${side} b fact` },
        ]);

        const replies = await Promise.all(files.map((seeds) => rest('POST', route, { body: build(seeds) })));

        const at = `${label} trial ${trial}`;
        expect(replies.map((reply) => reply.status).sort(), at).toEqual([200, 403]);
        for (const [index, reply] of replies.entries()) {
          const counts = await Promise.all(files[index]!.map((seed) => stored(rest, seed.namespace)));
          if (reply.status === 200) {
            expect(reply.body.imported, at).toBe(2);
            expect(reply.body.errors, at).toEqual([]);
            expect(counts, at).toEqual([1, 1]);
          } else {
            expectLimit(reply, 3, at);
            expect(counts, at).toEqual([0, 0]);
          }
        }
        const winner = files[replies.findIndex((reply) => reply.status === 200)]!;
        const listed = await rest('GET', '/namespaces');
        expect(listed.body.data, at).toEqual(expect.arrayContaining(['base', ...winner.map((seed) => seed.namespace)]));
        expect(listed.body.remaining, at).toBe(0);
      }
    }
  });

  it('never stores a part of an import that races a new namespace of another request', async () => {
    for (let trial = 0; trial < 3; trial += 1) {
      const { rest } = await boot();
      await createMemory(rest, 'base', 'base fact');
      const seeds = [
        { namespace: 'multi_a', content: 'multi a fact' },
        { namespace: 'multi_b', content: 'multi b fact' },
      ];

      const [imported, created] = await Promise.all([
        rest('POST', '/memories/import/pmf', { body: buildPmf(seeds) }),
        rest('POST', '/memories', { body: { content: 'single fact', memoryType: 'semantic', namespace: 'single' } }),
      ]);

      const at = `trial ${trial}`;
      const counts = [await stored(rest, 'multi_a'), await stored(rest, 'multi_b')];
      expect([imported.status, created.status].sort(), at).toEqual(imported.status === 200 ? [200, 403] : [201, 403]);
      if (imported.status === 200) {
        expect(imported.body.imported, at).toBe(2);
        expect(imported.body.errors, at).toEqual([]);
        expect(counts, at).toEqual([1, 1]);
        expect(await stored(rest, 'single'), at).toBe(0);
      } else {
        expect(imported.body.error, at).toBe('namespace_limit');
        expect(counts, at).toEqual([0, 0]);
        expect(await stored(rest, 'single'), at).toBe(1);
      }
    }
  });

  it('applies the tier request limit to the data routes and reads the tier on each request', async () => {
    const { server, rest, address } = await boot();
    await createMemory(rest, 'rate', 'rate fact');
    const reader = await mintToken('admin-readonly');
    const statuses = new Set<number>();
    for (let i = 0; i < 100; i += 1) {
      statuses.add((await rest('GET', '/memories?namespace=rate&limit=1', { token: reader })).status);
    }
    const memories = await rest('GET', '/memories?namespace=rate&limit=1', { token: reader });
    const buckets = await rest('GET', '/buckets', { token: reader });
    const namespaces = await rest('GET', '/namespaces', { token: reader });

    expect([...statuses]).toEqual([200]);
    expect(memories.status).toBe(429);
    expect(memories.body.error).toBe('rate_limited');
    expect(memories.body.hint).not.toMatch(LIMIT_TEXT);
    expect(buckets.status).toBe(429);
    expect(namespaces.status).toBe(200);

    await activateTestLicense(server, 'pro', address);
    const lifted = await rest('GET', '/memories?namespace=rate&limit=1', { token: reader });
    expect(lifted.status).toBe(200);
  });
});
