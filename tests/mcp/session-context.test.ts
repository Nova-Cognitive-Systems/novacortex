/**
 * Session MCP acceptance (K.10): semantic context, namespace isolation,
 * lifecycle (archive default, turns, concurrency, TTL reuse).
 */
import { acquireSurrealHandle, embeddedSurrealUrl } from '@memory-stack/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SessionStore,
  type SessionDatabase,
} from '../../packages/shell/src/sessions/session-store.js';
import {
  callTool,
  startEmbeddingStub,
  stubCosineSimilarity,
  type EmbeddingStub,
} from '../helpers/mcp.js';
import { createMemory, mintToken } from '../helpers/rest.js';
import { restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const NS = 'sess_alpha';
const OTHER_NS = 'sess_beta';
const TARGET = 'The cat sleeps on the sofa';
const BAIT = 'Felines nap on couches at home';
const OTHER = 'Ships leave the harbour at dawn';
const QUERY = 'feline napping couch';

let stub: EmbeddingStub;
let server: ShellServer;
let rest: RestClient;
let writer: string;
let reader: string;
let otherReader: string;
let targetId = '';
let sessionId = '';

function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
}

const NS_LIFE_A = 'sess_life_a';
const NS_LIFE_B = 'sess_life_b';
const ARCHIVED = 'archived_sessions';
const LONG = 'x'.repeat(60);

async function memoryCount(rest: RestClient, namespace: string): Promise<number> {
  const reply = await rest('GET', `/memories?namespace=${namespace}&limit=500&includeInvalidated=true`);
  expect(reply.status).toBe(200);
  return reply.body.count as number;
}

async function countWorking(rest: RestClient, namespace: string): Promise<number> {
  const reply = await rest('GET', `/memories?namespace=${namespace}&memoryTypes=working&limit=500`);
  expect(reply.status).toBe(200);
  return reply.body.total as number;
}

beforeAll(async () => {
  stub = await startEmbeddingStub();
  server = await startShellServer({
    license: 'enterprise',
    env: { EMBEDDING_URL: stub.url, EMBEDDING_API_KEY: stub.apiKey },
  });
  rest = restClient(server);
  writer = await mintToken('agent', { agentId: 'sess-writer', namespaceClaim: NS });
  reader = await mintToken('agent', { agentId: 'sess-reader', namespaceClaim: NS });
  otherReader = await mintToken('agent', { agentId: 'sess-other', namespaceClaim: OTHER_NS });
  targetId = await createMemory(rest, NS, TARGET);
  await createMemory(rest, NS, OTHER);
  await createMemory(rest, OTHER_NS, BAIT);
});

afterAll(async () => {
  delete process.env.NOVACORTEX_SESSION_NOW_MS;
  await server?.stop();
  await stub?.close();
});

describe('session context (MCP)', () => {
  it('uses the query for semantic hits with real similarity scores', async () => {
    expect(words(QUERY).filter((word) => words(TARGET).includes(word))).toEqual([]);
    const expectedScore = stubCosineSimilarity(QUERY, TARGET);
    expect(expectedScore).toBeGreaterThan(0.5);

    const started = await callTool(server, { token: writer }, 'session_start', {
      sessionId: 'ctx-probe',
      contextQuery: QUERY,
      contextLimit: 5,
    });
    expect(started.isError, started.text).toBe(false);
    expect(started.data.started).toBe(true);
    sessionId = started.data.sessionId as string;
    expect(started.data.initialContext.length).toBeGreaterThan(0);
    const first = started.data.initialContext[0];
    expect(first.id).toBe(targetId);
    expect(first.content).toBe(TARGET);
    expect(started.data.searchMode).toBe('semantic');
    expect(first.score).toBeCloseTo(expectedScore, 5);
  });

  it('never returns memories from another namespace', async () => {
    const ctx = await callTool(server, { token: reader }, 'session_get_context', {
      sessionId,
      query: QUERY,
      limit: 10,
      includeSessionHistory: false,
    });
    expect(ctx.isError, ctx.text).toBe(false);
    expect(ctx.data.searchMode).toBe('semantic');
    expect(ctx.data.relevantMemories.length).toBeGreaterThan(0);
    expect(ctx.text).not.toContain(OTHER_NS);
    expect(ctx.text).not.toContain(BAIT);
    for (const hit of ctx.data.relevantMemories as Array<{ id: string; content: string }>) {
      expect(hit.content).not.toBe(BAIT);
      expect(hit.id).not.toBe('');
    }
  });

  it('refuses a token bound to another namespace even with the session id', async () => {
    const denied = await callTool(server, { token: otherReader }, 'session_get_context', {
      sessionId,
      query: QUERY,
    });
    expect(denied.isError).toBe(true);
    expect(denied.data.code).toBe('not_found');
    expect(typeof denied.data.message).toBe('string');
    expect(typeof denied.data.hint).toBe('string');
    expect(denied.text).not.toContain(TARGET);
    expect(denied.text).not.toContain(OTHER_NS);
  });

  it('reports a readable error when the session has expired', async () => {
    const anchor = 1_700_000_000_000;
    const previous = process.env.NOVACORTEX_SESSION_NOW_MS;
    process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor);
    await server.restart();
    const started = await callTool(server, { token: writer }, 'session_start', {
      sessionId: 'ttl-probe',
      contextQuery: QUERY,
    });
    expect(started.isError, started.text).toBe(false);
    process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor + 25 * 60 * 60 * 1000);
    const expired = await callTool(server, { token: reader }, 'session_get_context', {
      sessionId: 'ttl-probe',
      query: QUERY,
    });
    if (previous === undefined) delete process.env.NOVACORTEX_SESSION_NOW_MS;
    else process.env.NOVACORTEX_SESSION_NOW_MS = previous;
    expect(expired.isError).toBe(true);
    expect(expired.data.code).toBe('session_expired');
    expect(expired.data.message).toMatch(/expired/i);
    expect(typeof expired.data.hint).toBe('string');
  });
});

describe('session lifecycle (MCP)', () => {
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    tokenA = await mintToken('agent', { agentId: 'life-a', namespaceClaim: NS_LIFE_A });
    tokenB = await mintToken('agent', { agentId: 'life-b', namespaceClaim: NS_LIFE_B });
  });

  it('archives into the session namespace when archiveNamespace is omitted', async () => {
    const beforeA = await memoryCount(rest, NS_LIFE_A);
    const beforeArchived = await memoryCount(rest, ARCHIVED);
    const started = await callTool(server, { token: tokenA }, 'session_start', { sessionId: 'archive-default' });
    expect(started.isError, started.text).toBe(false);
    await callTool(server, { token: tokenA }, 'session_add_turn', {
      sessionId: 'archive-default',
      role: 'user',
      content: LONG,
    });
    const ended = await callTool(server, { token: tokenA }, 'session_end', {
      sessionId: 'archive-default',
      summary: 'archived in A',
    });
    expect(ended.isError, ended.text).toBe(false);
    expect(ended.data.archiveNamespace).toBe(NS_LIFE_A);
    expect(await memoryCount(rest, ARCHIVED)).toBe(beforeArchived);
    expect(await memoryCount(rest, NS_LIFE_A)).toBeGreaterThan(beforeA);
  });

  it('allows the same session id in two namespaces and refuses cross-namespace turns', async () => {
    const shared = 'shared-id';
    const a = await callTool(server, { token: tokenA }, 'session_start', { sessionId: shared });
    expect(a.isError, a.text).toBe(false);
    const cross = await callTool(server, { token: tokenB }, 'session_add_turn', {
      sessionId: shared,
      role: 'user',
      content: 'wrong namespace',
    });
    expect(cross.isError).toBe(true);
    expect(cross.data.code).toBe('not_found');
    await callTool(server, { token: tokenA }, 'session_end', { sessionId: shared });
  });

  it('returns session_exists when restarting an active id in the same namespace', async () => {
    const id = 'collision-id';
    const first = await callTool(server, { token: tokenA }, 'session_start', { sessionId: id });
    expect(first.isError, first.text).toBe(false);
    const second = await callTool(server, { token: tokenA }, 'session_start', { sessionId: id });
    expect(second.isError).toBe(true);
    expect(second.data.code).toBe('session_exists');
    await callTool(server, { token: tokenA }, 'session_end', { sessionId: id });
  });

  it('keeps accepting turns beyond the 200-turn window', async () => {
    const id = 'many-turns';
    const started = await callTool(server, { token: tokenA }, 'session_start', { sessionId: id });
    expect(started.isError, started.text).toBe(false);
    for (let index = 0; index < 205; index += 1) {
      const turn = await callTool(server, { token: tokenA }, 'session_add_turn', {
        sessionId: id,
        role: 'user',
        content: `turn ${index}`,
      });
      expect(turn.isError, turn.text).toBe(false);
    }
    const ctx = await callTool(server, { token: tokenA }, 'session_get_context', {
      sessionId: id,
      query: 'turn 204',
      limit: 3,
      historyLimit: 100,
    });
    expect(ctx.isError, ctx.text).toBe(false);
    expect(ctx.data.sessionHistory.length).toBe(100);
    expect(ctx.data.sessionHistory[0].content).toBe('turn 105');
    expect(ctx.data.sessionHistory[99].content).toBe('turn 204');
    await callTool(server, { token: tokenA }, 'session_end', { sessionId: id });
  });

  it('records every parallel add_turn', async () => {
    const id = 'parallel-add';
    await callTool(server, { token: tokenA }, 'session_start', { sessionId: id });
    const parallel = await Promise.all(
      Array.from({ length: 10 }, (_, index) => callTool(server, { token: tokenA }, 'session_add_turn', {
        sessionId: id,
        role: 'user',
        content: `parallel ${index}`,
      })),
    );
    for (const reply of parallel) expect(reply.isError, reply.text).toBe(false);
    const ctx = await callTool(server, { token: tokenA }, 'session_get_context', {
      sessionId: id,
      query: 'parallel',
      limit: 5,
      historyLimit: 20,
    });
    expect(ctx.data.sessionHistory.length).toBe(10);
    await callTool(server, { token: tokenA }, 'session_end', { sessionId: id });
  });

  it('ends only once under parallel session_end', async () => {
    const id = 'parallel-end';
    await callTool(server, { token: tokenA }, 'session_start', { sessionId: id });
    await callTool(server, { token: tokenA }, 'session_add_turn', { sessionId: id, role: 'user', content: LONG });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => callTool(server, { token: tokenA }, 'session_end', { sessionId: id, summary: 'one archive' })),
    );
    const successes = results.filter((reply) => !reply.isError);
    const failures = results.filter((reply) => reply.isError);
    expect(successes.length).toBe(1);
    expect(failures.every((reply) => reply.data.code === 'not_found')).toBe(true);
    expect(successes[0]?.data.archived).toBe(true);
  });

  it('reuses a session id after expiry', async () => {
    const id = 'reuse-after-ttl';
    const anchor = 1_800_000_000_000;
    process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor);
    await server.restart();
    const started = await callTool(server, { token: tokenA }, 'session_start', { sessionId: id });
    expect(started.isError, started.text).toBe(false);
    process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor + 30 * 60 * 60 * 1000);
    await server.restart();
    const again = await callTool(server, { token: tokenA }, 'session_start', { sessionId: id });
    expect(again.isError, again.text).toBe(false);
    expect(again.data.started).toBe(true);
    await callTool(server, { token: tokenA }, 'session_end', { sessionId: id });
    delete process.env.NOVACORTEX_SESSION_NOW_MS;
    await server.restart();
  });
});

describe('session security and regression (MCP)', () => {
  let regressionToken: string;

  beforeAll(async () => {
    regressionToken = await mintToken('agent', { agentId: 'regression-a', namespaceClaim: NS_LIFE_A });
  });

  it('rejects addTurn when the session row was replaced after sessionId reuse', async () => {
    const connection = {
      url: embeddedSurrealUrl(server.dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    };
    const handle = await acquireSurrealHandle(connection);
    const store = new SessionStore(handle.db as unknown as SessionDatabase);
    await store.init();
    const sessionId = 'stale-internal';
    const namespace = NS_LIFE_A;
    try {
      const first = await store.start({ sessionId, namespace });
      const staleHandle = { ...first };
      await store.beginEnd(first);
      await store.deleteByInternalId(first.internalId, false);
      const replacement = await store.start({ sessionId, namespace });
      expect(replacement.internalId).not.toBe(staleHandle.internalId);
      await expect(
        store.addTurn(staleHandle, { role: 'user', content: 'must-not-land' }),
      ).rejects.toMatchObject({ code: 'not_found' });
      const turns = await store.listTurns(replacement, 10);
      expect(turns.some((turn) => turn.content === 'must-not-land')).toBe(false);
      await store.deleteByInternalId(replacement.internalId, false);
    } finally {
      store.close();
      await handle.release();
    }
  });

  it('does not persist a turn when the session is ending before the add transaction', async () => {
    const connection = {
      url: embeddedSurrealUrl(server.dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    };
    const handle = await acquireSurrealHandle(connection);
    const baseDb = handle.db as unknown as SessionDatabase;
    const store = new SessionStore(baseDb);
    try {
      await store.init();
      const sessionId = 'turn-txn-gone';
      const namespace = NS_LIFE_A;
      const active = await store.start({ sessionId, namespace });
      let armed = true;
      const racing = new SessionStore({
        query: async (sql: string, vars?: Record<string, unknown>) => {
          if (armed && sql.startsWith('BEGIN')) {
            armed = false;
            await store.beginEnd(active);
          }
          return baseDb.query(sql, vars);
        },
      } as unknown as SessionDatabase);
      await expect(
        racing.addTurn(active, { role: 'user', content: 'orphan-turn' }),
      ).rejects.toMatchObject({ code: 'not_found' });
      expect(armed).toBe(false);
      const rows = await handle.db.query<[Array<{ count: number }>]>(
        'SELECT count() AS count FROM working_session_turns WHERE sessionInternalId = $internalId GROUP ALL',
        { internalId: active.internalId },
      );
      expect(Number(rows[0]?.[0]?.count ?? 0)).toBe(0);
      await store.rollbackEnd(active);
      await store.deleteByInternalId(active.internalId, false);
    } finally {
      store.close();
      await handle.release();
    }
  });

  it('does not purge working memories of a restarted session when a stale sweep removes the old internalId', async () => {
    const sessionId = 'sweep-stale-internal';
    const namespace = NS_LIFE_A;
    const anchor = 1_920_000_000_000;
    process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor);
    await server.restart();
    const connection = {
      url: embeddedSurrealUrl(server.dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    };
    const handle = await acquireSurrealHandle(connection);
    const sweepClock = {
      now: () => new Date(Number(process.env.NOVACORTEX_SESSION_NOW_MS ?? anchor)),
    };
    const store = new SessionStore(handle.db as unknown as SessionDatabase, { clock: sweepClock });
    const purgeLikeRuntime = async (session: { namespace: string; sessionId: string }) => {
      for (;;) {
        const ids = await store.listMemoryIdsBySession(session.namespace, session.sessionId, 100, 0);
        if (ids.length === 0) break;
        for (const id of ids) {
          await rest('DELETE', `/memories/${id}?namespace=${encodeURIComponent(session.namespace)}`);
        }
      }
    };
    try {
      await store.init((session) => purgeLikeRuntime(session));
      await callTool(server, { token: regressionToken }, 'session_start', { sessionId });
      await callTool(server, { token: regressionToken }, 'session_add_turn', { sessionId, role: 'user', content: LONG });
      const loaded = await store.load(namespace, sessionId);
      expect(loaded).not.toBeNull();
      const staleSnapshot = { ...loaded! };
      const baseline = await countWorking(rest, namespace);
      expect(baseline).toBeGreaterThan(0);
      process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor + 48 * 60 * 60 * 1000);
      const restarted = await callTool(server, { token: regressionToken }, 'session_start', { sessionId });
      expect(restarted.isError, restarted.text).toBe(false);
      const workingAfterRestart = await countWorking(rest, namespace);
      expect(workingAfterRestart).toBeGreaterThan(0);
      const removeSession = (store as unknown as {
        removeSession(s: typeof staleSnapshot, o: { purge: boolean; requireExpired: boolean }): Promise<void>;
      }).removeSession.bind(store);
      await removeSession(staleSnapshot, { purge: true, requireExpired: true });
      expect(await countWorking(rest, namespace)).toBe(workingAfterRestart);
      const renewedId = 'sweep-renewed-expiry';
      process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor + 40 * 60 * 60 * 1000);
      await callTool(server, { token: regressionToken }, 'session_start', { sessionId: renewedId });
      await callTool(server, { token: regressionToken }, 'session_add_turn', { sessionId: renewedId, role: 'user', content: LONG });
      const renewed = await store.load(namespace, renewedId);
      expect(renewed).not.toBeNull();
      const staleExpiredView = { ...renewed!, expiresAtMs: anchor };
      const workingBeforeRenewed = await countWorking(rest, namespace);
      await removeSession(staleExpiredView, { purge: true, requireExpired: true });
      expect(await countWorking(rest, namespace)).toBe(workingBeforeRenewed);
      await callTool(server, { token: regressionToken }, 'session_end', { sessionId: renewedId });
      await callTool(server, { token: regressionToken }, 'session_end', { sessionId });
    } finally {
      store.close();
      delete process.env.NOVACORTEX_SESSION_NOW_MS;
      await server.restart();
      await handle.release();
    }
  });

  it('maps parallel session_start on the same id to session_exists', async () => {
    const id = 'parallel-start';
    const [first, second] = await Promise.all([
      callTool(server, { token: regressionToken }, 'session_start', { sessionId: id }),
      callTool(server, { token: regressionToken }, 'session_start', { sessionId: id }),
    ]);
    const successes = [first, second].filter((reply) => !reply.isError);
    const failures = [first, second].filter((reply) => reply.isError);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0].data.code).toBe('session_exists');
    await callTool(server, { token: regressionToken }, 'session_end', { sessionId: id });
  });

  it('blocks unbound access when the same session id is active in two namespaces', async () => {
    const shared = 'collision-main';
    const tenant = await mintToken('agent', { agentId: 'tenant-a', namespaceClaim: NS_LIFE_A });
    await callTool(server, { token: tenant }, 'session_start', { sessionId: shared });
    await callTool(server, {}, 'session_start', { sessionId: shared, namespace: 'default' });
    const stray = await callTool(server, {}, 'session_add_turn', { sessionId: shared, role: 'user', content: 'leak' });
    expect(stray.isError).toBe(true);
    expect(stray.data.code).toBe('ambiguous_session');
    const owned = await callTool(server, { token: tenant }, 'session_add_turn', { sessionId: shared, role: 'user', content: 'ok' });
    expect(owned.isError, owned.text).toBe(false);
    await callTool(server, { token: tenant }, 'session_end', { sessionId: shared });
    const defaultEnd = await callTool(server, {}, 'session_end', { sessionId: shared });
    expect(defaultEnd.isError, defaultEnd.text).toBe(false);
  });

  it('purges all working memories after session_end beyond a 100-memory page', async () => {
    const id = 'bulk-purge';
    const base = await countWorking(rest, NS_LIFE_A);
    await callTool(server, { token: regressionToken }, 'session_start', { sessionId: id });
    for (let index = 0; index < 125; index += 1) {
      const turn = await callTool(server, { token: regressionToken }, 'session_add_turn', {
        sessionId: id,
        role: 'user',
        content: `bulk ${index}`,
      });
      expect(turn.isError, turn.text).toBe(false);
    }
    expect(await countWorking(rest, NS_LIFE_A)).toBeGreaterThan(base + 100);
    await callTool(server, { token: regressionToken }, 'session_end', { sessionId: id });
    expect(await countWorking(rest, NS_LIFE_A)).toBe(base);
  }, 180_000);

  it('purges working memories when a session expires on access', async () => {
    const id = 'lazy-expire-purge';
    const anchor = 1_900_000_000_000;
    process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor);
    await server.restart();
    const tenant = await mintToken('agent', { agentId: 'lazy', namespaceClaim: NS_LIFE_A });
    const base = await countWorking(rest, NS_LIFE_A);
    await callTool(server, { token: tenant }, 'session_start', { sessionId: id });
    await callTool(server, { token: tenant }, 'session_add_turn', { sessionId: id, role: 'user', content: LONG });
    expect(await countWorking(rest, NS_LIFE_A)).toBeGreaterThan(base + 1);
    process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor + 48 * 60 * 60 * 1000);
    const expired = await callTool(server, { token: tenant }, 'session_get_context', { sessionId: id, query: 'x' });
    expect(expired.isError).toBe(true);
    expect(expired.data.code).toBe('session_expired');
    expect(await countWorking(rest, NS_LIFE_A)).toBe(base);
    delete process.env.NOVACORTEX_SESSION_NOW_MS;
    await server.restart();
  });

  it('purges working memories when reusing an expired session id', async () => {
    const id = 'reuse-purge';
    const anchor = 1_910_000_000_000;
    process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor);
    await server.restart();
    const tenant = await mintToken('agent', { agentId: 'reuse', namespaceClaim: NS_LIFE_A });
    const base = await countWorking(rest, NS_LIFE_A);
    await callTool(server, { token: tenant }, 'session_start', { sessionId: id });
    await callTool(server, { token: tenant }, 'session_add_turn', { sessionId: id, role: 'user', content: LONG });
    expect(await countWorking(rest, NS_LIFE_A)).toBeGreaterThan(base + 1);
    process.env.NOVACORTEX_SESSION_NOW_MS = String(anchor + 48 * 60 * 60 * 1000);
    await callTool(server, { token: tenant }, 'session_start', { sessionId: id });
    expect(await countWorking(rest, NS_LIFE_A)).toBe(base + 1);
    await callTool(server, { token: tenant }, 'session_end', { sessionId: id });
    expect(await countWorking(rest, NS_LIFE_A)).toBe(base);
    delete process.env.NOVACORTEX_SESSION_NOW_MS;
    await server.restart();
  });

  it('rejects session_start while the session row is ending', async () => {
    const id = 'start-during-end';
    const connection = {
      url: embeddedSurrealUrl(server.dataDir),
      user: 'root',
      pass: 'root',
      namespace: 'novacortex',
      database: 'main',
    };
    const handle = await acquireSurrealHandle(connection);
    const store = new SessionStore(handle.db as unknown as SessionDatabase);
    try {
      await store.init();
      await callTool(server, { token: regressionToken }, 'session_start', { sessionId: id });
      await callTool(server, { token: regressionToken }, 'session_add_turn', { sessionId: id, role: 'user', content: LONG });
      const loaded = await store.load(NS_LIFE_A, id);
      expect(loaded).not.toBeNull();
      await store.beginEnd(loaded!);
      const restart = await callTool(server, { token: regressionToken }, 'session_start', { sessionId: id });
      expect(restart.isError).toBe(true);
      expect(restart.data.code).toBe('session_ending');
      await store.rollbackEnd(loaded!);
      const ended = await callTool(server, { token: regressionToken }, 'session_end', { sessionId: id, summary: 'done' });
      expect(ended.isError, ended.text).toBe(false);
      expect(ended.data.archived).toBe(true);
      const after = await callTool(server, { token: regressionToken }, 'session_get_context', { sessionId: id, query: 'done' });
      expect(after.isError).toBe(true);
      expect(after.data.code).toBe('not_found');
    } finally {
      store.close();
      await handle.release();
    }
  });

  it('does not leave orphan turns when session_add_turn races session_end', async () => {
    const id = 'turn-vs-end';
    const marker = 'race-marker-turn-content-unique';
    const workingBaseline = await countWorking(rest, NS_LIFE_A);
    await callTool(server, { token: regressionToken }, 'session_start', { sessionId: id });
    const results = await Promise.all([
      callTool(server, { token: regressionToken }, 'session_add_turn', { sessionId: id, role: 'user', content: marker }),
      callTool(server, { token: regressionToken }, 'session_end', { sessionId: id }),
    ]);
    const ended = results.some((reply) => !reply.isError && reply.data.archived === true);
    const added = results.filter((reply) => !reply.isError && reply.data.added === true);
    expect(ended).toBe(true);
    expect(added.length).toBeLessThanOrEqual(1);
    const again = await callTool(server, { token: regressionToken }, 'session_start', { sessionId: id });
    expect(again.isError, again.text).toBe(false);
    const ctx = await callTool(server, { token: regressionToken }, 'session_get_context', {
      sessionId: id,
      query: 'x',
      historyLimit: 50,
    });
    expect(ctx.isError, ctx.text).toBe(false);
    expect(ctx.data.sessionHistory).toEqual([]);
    expect(ctx.data.sessionHistory.some((turn: { content: string }) => turn.content === marker)).toBe(false);
    expect(await countWorking(rest, NS_LIFE_A)).toBe(workingBaseline + 1);
    await callTool(server, { token: regressionToken }, 'session_end', { sessionId: id });
    expect(await countWorking(rest, NS_LIFE_A)).toBe(workingBaseline);
  });

  it('returns lexical searchMode when embeddings fail', async () => {
    const id = 'lexical-fallback';
    stub.failing = true;
    await createMemory(rest, NS_LIFE_A, 'budget planning spreadsheet totals');
    const started = await callTool(server, { token: regressionToken }, 'session_start', {
      sessionId: id,
      contextQuery: 'budget spreadsheet',
    });
    expect(started.isError, started.text).toBe(false);
    expect(started.data.searchMode).toBe('lexical');
    expect(started.data.hint).toMatch(/word overlap/i);
    stub.failing = false;
    await callTool(server, { token: regressionToken }, 'session_end', { sessionId: id });
  });

  it('drops sessions when DELETE /namespaces/:name runs', async () => {
    const ns = 'sess_drop_ns';
    const created = await rest('POST', '/namespaces', { body: { name: ns } });
    expect(created.status).toBe(201);
    const tok = await mintToken('agent', { agentId: 'drop', namespaceClaim: ns });
    await callTool(server, { token: tok, namespace: ns }, 'session_start', { sessionId: 'drop-me' });
    const dropped = await rest('DELETE', `/namespaces/${ns}`);
    expect(dropped.status).toBe(200);
    const denied = await callTool(server, { token: tok, namespace: ns }, 'session_get_context', { sessionId: 'drop-me', query: 'x' });
    expect(denied.isError).toBe(true);
    expect(denied.data.code).toBe('not_found');
  });

  it('evicts the oldest active session at the per-namespace cap and purges its working memories', async () => {
    const capServer = await startShellServer({
      license: 'enterprise',
      env: {
        EMBEDDING_URL: stub.url,
        EMBEDDING_API_KEY: stub.apiKey,
        NOVACORTEX_SESSION_MAX_ACTIVE: '2',
      },
    });
    const capRest = restClient(capServer);
    const capToken = await mintToken('agent', { agentId: 'cap', namespaceClaim: 'sess_cap' });
    await callTool(capServer, { token: capToken, namespace: 'sess_cap' }, 'session_start', { sessionId: 'old' });
    await callTool(capServer, { token: capToken, namespace: 'sess_cap' }, 'session_add_turn', { sessionId: 'old', role: 'user', content: LONG });
    const before = await countWorking(capRest, 'sess_cap');
    await callTool(capServer, { token: capToken, namespace: 'sess_cap' }, 'session_start', { sessionId: 'mid' });
    await callTool(capServer, { token: capToken, namespace: 'sess_cap' }, 'session_start', { sessionId: 'new' });
    const denied = await callTool(capServer, { token: capToken, namespace: 'sess_cap' }, 'session_get_context', { sessionId: 'old', query: 'x' });
    expect(denied.isError).toBe(true);
    expect(await countWorking(capRest, 'sess_cap')).toBeLessThan(before + 2);
    await callTool(capServer, { token: capToken, namespace: 'sess_cap' }, 'session_end', { sessionId: 'mid' });
    await callTool(capServer, { token: capToken, namespace: 'sess_cap' }, 'session_end', { sessionId: 'new' });
    await capServer.stop();
  });
});