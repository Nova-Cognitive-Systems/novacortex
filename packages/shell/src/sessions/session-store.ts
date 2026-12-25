import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ToolError } from '../mcp/server.js';
import {
  isRetryable,
  notFound,
  rowToSession,
  sessionExists,
  SESSION_SELECT,
  type SessionRows,
  type StoredSession,
  type TurnRows,
} from './session-store-shared.js';

export type { SessionStatus, StoredSession } from './session-store-shared.js';

export interface SessionClock { now(): Date; }
export interface SessionDatabase {
  query<T = unknown>(sql: string, vars?: Record<string, unknown>): Promise<T>;
}

export interface SessionTurn {
  role: 'user' | 'assistant' | 'system'; content: string; timestamp: Date; metadata?: Record<string, unknown>;
}

export interface SessionStoreOptions {
  clock?: SessionClock; ttlMs?: number; maxActivePerNamespace?: number;
}

const MIGRATION = fileURLToPath(new URL('../../migrations/00002_sessions.surql', import.meta.url));
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_TURNS = 200;
const MAX_ACTIVE_PER_NAMESPACE = 100;
const CONFLICT_RETRIES = 5;
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const SESSION_GONE = 'session_gone';

function isSessionGone(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(SESSION_GONE);
}

export class SessionStore {
  private readonly clock: SessionClock;
  private readonly ttlMs: number;
  private readonly maxActive: number;
  private readonly turnChains = new Map<string, Promise<unknown>>();
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private onRemove?: (session: StoredSession) => Promise<void>;

  constructor(
    private readonly db: SessionDatabase,
    options: SessionStoreOptions = {},
  ) {
    this.clock = options.clock ?? { now: () => new Date() };
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxActive = options.maxActivePerNamespace ?? MAX_ACTIVE_PER_NAMESPACE;
  }

  async init(onExpired?: (session: StoredSession) => Promise<void>): Promise<void> {
    this.onRemove = onExpired;
    await this.db.query(readFileSync(MIGRATION, 'utf8'));
    await this.sweepExpired();
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = setInterval(() => {
      void this.sweepExpired().catch(() => {});
    }, SWEEP_INTERVAL_MS);
    if (this.sweepTimer.unref) this.sweepTimer.unref();
  }

  close(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  newSessionId(given?: string): string {
    return given?.trim() || randomUUID();
  }

  async load(namespace: string, sessionId: string): Promise<StoredSession | null> {
    const result = await this.db.query<SessionRows>(
      `SELECT ${SESSION_SELECT} FROM working_sessions WHERE namespace = $namespace AND sessionId = $sessionId LIMIT 1`,
      { namespace, sessionId },
    );
    const row = result[0]?.[0];
    return row ? rowToSession(row) : null;
  }

  private async resolveUnbound(sessionId: string): Promise<StoredSession> {
    const result = await this.db.query<SessionRows>(
      `SELECT ${SESSION_SELECT} FROM working_sessions WHERE sessionId = $sessionId AND status = 'active' LIMIT 2`,
      { sessionId },
    );
    const rows = result[0] ?? [];
    if (rows.length > 1) {
      throw new ToolError('ambiguous_session', 'More than one active session uses this session id.', 'Use a namespace-bound token or disambiguate the id.');
    }
    if (!rows[0]) throw notFound();
    return rowToSession(rows[0]);
  }

  private async enforceActiveCap(namespace: string): Promise<void> {
    const result = await this.db.query<[Array<{ count: number }>]>(
      'SELECT count() AS count FROM working_sessions WHERE namespace = $namespace AND status = "active" GROUP ALL',
      { namespace },
    );
    const count = Number(result[0]?.[0]?.count ?? 0);
    if (count < this.maxActive) return;
    const oldest = await this.db.query<SessionRows>(
      `SELECT ${SESSION_SELECT} FROM working_sessions WHERE namespace = $namespace AND status = "active" ORDER BY lastActivityAt ASC LIMIT 1`,
      { namespace },
    );
    const victim = oldest[0]?.[0];
    if (victim) await this.removeSession(rowToSession(victim), { purge: true });
  }

  async start(input: {
    sessionId: string;
    namespace: string;
    agentId?: string;
  }): Promise<StoredSession> {
    const existing = await this.load(input.namespace, input.sessionId);
    if (existing) {
      const now = this.clock.now().getTime();
      const expired = now > existing.expiresAtMs;
      if (existing.status === 'ending') {
        throw new ToolError('session_ending', 'This session id is still ending in the namespace.', 'Wait for session_end or use another id.');
      }
      if (existing.status === 'active' && !expired) {
        throw sessionExists();
      }
      await this.removeSession(existing, { purge: true, requireExpired: expired });
    }
    await this.enforceActiveCap(input.namespace);
    const now = this.clock.now();
    const expiresAtMs = now.getTime() + this.ttlMs;
    const internalId = randomUUID();
    const record: StoredSession = {
      internalId,
      sessionId: input.sessionId,
      namespace: input.namespace,
      agentId: input.agentId,
      status: 'active',
      nextTurnSeq: 0,
      startedAt: now,
      lastActivityAt: now,
      expiresAtMs,
    };
    try {
      await this.db.query(
        `CREATE working_sessions CONTENT {
          internalId: $internalId,
          sessionId: $sessionId,
          namespace: $namespace,
          agentId: $agentId,
          status: 'active',
          nextTurnSeq: 0,
          startedAt: $startedAt,
          lastActivityAt: $lastActivityAt,
          expiresAtMs: $expiresAtMs
        }`,
        {
          internalId,
          sessionId: record.sessionId,
          namespace: record.namespace,
          agentId: record.agentId ?? null,
          startedAt: record.startedAt.toISOString(),
          lastActivityAt: record.lastActivityAt.toISOString(),
          expiresAtMs: record.expiresAtMs,
        },
      );
    } catch (error) {
      if (isRetryable(error)) throw sessionExists();
      throw error;
    }
    return record;
  }

  async rollbackStart(namespace: string, sessionId: string): Promise<void> {
    const session = await this.load(namespace, sessionId);
    if (session) await this.deleteByInternalId(session.internalId, false);
  }

  async requireActive(sessionId: string, namespace?: string): Promise<StoredSession> {
    const session = namespace === undefined
      ? await this.resolveUnbound(sessionId)
      : await this.load(namespace, sessionId);
    if (namespace !== undefined && (!session || session.status !== 'active' || session.namespace !== namespace)) throw notFound();
    if (!session || session.status !== 'active') throw notFound();
    const now = this.clock.now().getTime();
    if (now > session.expiresAtMs) {
      await this.removeSession(session, { purge: true, requireExpired: true });
      throw new ToolError('session_expired', 'This session has expired and is no longer available.', 'Start a new session with session_start.');
    }
    return session;
  }

  async touch(session: StoredSession): Promise<void> {
    const now = this.clock.now();
    await this.db.query(
      'UPDATE working_sessions SET lastActivityAt = $lastActivityAt, expiresAtMs = $expiresAtMs WHERE internalId = $internalId AND status = \'active\'',
      { internalId: session.internalId, lastActivityAt: now.toISOString(), expiresAtMs: now.getTime() + this.ttlMs },
    );
  }

  private runExclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.turnChains.get(key) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(work);
    this.turnChains.set(key, current);
    return current.finally(() => {
      if (this.turnChains.get(key) === current) this.turnChains.delete(key);
    });
  }

  private requireFresh(session: StoredSession, fresh: StoredSession | null): StoredSession {
    if (!fresh || fresh.status !== 'active' || fresh.internalId !== session.internalId) throw notFound();
    return fresh;
  }

  private async undoTurn(internalId: string, seq: number): Promise<void> {
    await this.db.query(
      'DELETE working_session_turns WHERE sessionInternalId = $internalId AND seq = $seq',
      { internalId, seq },
    );
  }

  async addTurn(
    session: StoredSession,
    turn: Omit<SessionTurn, 'timestamp'> & { timestamp?: Date },
    afterTurn?: () => Promise<void>,
  ): Promise<SessionTurn> {
    return this.runExclusive(session.internalId, async () => {
      const stored: SessionTurn = {
        ...turn,
        timestamp: turn.timestamp ?? this.clock.now(),
      };
      let committed: { internalId: string; seq: number } | undefined;
      for (let attempt = 0; attempt < CONFLICT_RETRIES; attempt += 1) {
        const fresh = this.requireFresh(session, await this.load(session.namespace, session.sessionId));
        const seq = fresh.nextTurnSeq;
        const minKeep = Math.max(0, seq - MAX_TURNS + 1);
        if (seq >= MAX_TURNS) {
          await this.db.query(
            'DELETE working_session_turns WHERE sessionInternalId = $internalId AND seq < $minKeep',
            { internalId: fresh.internalId, minKeep },
          );
        }
        try {
          await this.db.query<unknown[]>(
            `BEGIN TRANSACTION;
             LET $u = (UPDATE working_sessions SET nextTurnSeq = $next, lastActivityAt = $lastActivityAt, expiresAtMs = $expiresAtMs
               WHERE internalId = $internalId AND status = 'active' AND nextTurnSeq = $seq
               RETURN internalId);
             IF array::len($u) = 0 { THROW '${SESSION_GONE}' };
             CREATE working_session_turns CONTENT {
               sessionInternalId: $internalId, namespace: $namespace, sessionId: $sessionId, seq: $seq,
               role: $role, content: $content, metadata: $metadata, createdAt: $createdAt
             };
             COMMIT TRANSACTION;`,
            {
              internalId: fresh.internalId,
              namespace: fresh.namespace,
              sessionId: fresh.sessionId,
              next: seq + 1,
              seq,
              lastActivityAt: stored.timestamp.toISOString(),
              expiresAtMs: stored.timestamp.getTime() + this.ttlMs,
              role: stored.role,
              content: stored.content,
              metadata: stored.metadata ?? null,
              createdAt: stored.timestamp.toISOString(),
            },
          );
          committed = { internalId: fresh.internalId, seq };
          break;
        } catch (error) {
          if (error instanceof ToolError) throw error;
          if (isSessionGone(error)) throw notFound();
          if (!isRetryable(error) || attempt === CONFLICT_RETRIES - 1) throw error;
        }
      }
      if (!committed) throw new ToolError('internal_error', 'The session turn could not be stored.', 'Retry the call.');
      try {
        if (afterTurn) await afterTurn();
      } catch (error) {
        await this.undoTurn(committed.internalId, committed.seq);
        throw error;
      }
      return stored;
    });
  }

  async listTurns(session: StoredSession, limit: number): Promise<SessionTurn[]> {
    const rows = (await this.db.query<TurnRows>(
      'SELECT role, content, metadata, createdAt FROM working_session_turns WHERE sessionInternalId = $sessionInternalId ORDER BY seq ASC',
      { sessionInternalId: session.internalId },
    ))[0] ?? [];
    return rows.slice(-limit).map((row) => ({
      role: row.role as SessionTurn['role'],
      content: row.content,
      timestamp: new Date(row.createdAt),
      ...(row.metadata ? { metadata: row.metadata } : {}),
    }));
  }

  async beginEnd(session: StoredSession): Promise<StoredSession | null> {
    return this.runExclusive(session.internalId, async () => {
      const result = await this.db.query<SessionRows>(
        'UPDATE working_sessions SET status = \'ending\' WHERE internalId = $internalId AND status = \'active\' '
        + `RETURN ${SESSION_SELECT}`,
        { internalId: session.internalId },
      );
      const row = result[0]?.[0];
      return row ? rowToSession(row) : null;
    });
  }

  async rollbackEnd(session: StoredSession): Promise<void> {
    await this.db.query(
      'UPDATE working_sessions SET status = \'active\' WHERE internalId = $internalId AND status = \'ending\'',
      { internalId: session.internalId },
    );
  }

  async deleteByInternalId(internalId: string, purge = true): Promise<void> {
    const row = (await this.db.query<SessionRows>(
      `SELECT ${SESSION_SELECT} FROM working_sessions WHERE internalId = $internalId LIMIT 1`,
      { internalId },
    ))[0]?.[0];
    if (row) await this.removeSession(rowToSession(row), { purge });
  }

  async deleteNamespace(namespace: string): Promise<void> {
    for (const row of (await this.db.query<SessionRows>(
      `SELECT ${SESSION_SELECT} FROM working_sessions WHERE namespace = $namespace`,
      { namespace },
    ))[0] ?? []) await this.removeSession(rowToSession(row), { purge: true });
  }

  private async loadByInternalId(internalId: string): Promise<StoredSession | null> {
    const result = await this.db.query<SessionRows>(
      `SELECT ${SESSION_SELECT} FROM working_sessions WHERE internalId = $internalId LIMIT 1`,
      { internalId },
    );
    const row = result[0]?.[0];
    return row ? rowToSession(row) : null;
  }

  private async removeSession(
    session: StoredSession,
    options: { purge?: boolean; requireExpired?: boolean } = {},
  ): Promise<void> {
    const purge = options.purge ?? true;
    return this.runExclusive(session.internalId, async () => {
      const current = await this.loadByInternalId(session.internalId);
      if (!current) return;
      if (options.requireExpired && this.clock.now().getTime() <= current.expiresAtMs) return;
      if (purge && this.onRemove) await this.onRemove(current);
      const { internalId } = current;
      await this.db.query('DELETE working_session_turns WHERE sessionInternalId = $internalId', { internalId });
      await this.db.query('DELETE working_sessions WHERE internalId = $internalId', { internalId });
    });
  }

  async sweepExpired(): Promise<number> {
    const now = this.clock.now().getTime();
    const rows = await this.db.query<SessionRows>(
      `SELECT ${SESSION_SELECT} FROM working_sessions WHERE expiresAtMs < $now`,
      { now },
    );
    let removed = 0;
    for (const row of rows[0] ?? []) {
      await this.removeSession(rowToSession(row), { purge: true, requireExpired: true });
      removed += 1;
    }
    return removed;
  }

  async listMemoryIdsBySession(namespace: string, sessionId: string, limit: number, offset: number): Promise<string[]> {
    const result = await this.db.query<[Array<{ memoryId: string }>]>(
      'SELECT memoryId FROM memories WHERE namespace = $namespace AND memoryType = \'working\' '
      + 'AND metadata.source.sessionId = $sessionId ORDER BY createdAt ASC LIMIT $limit START $offset',
      { namespace, sessionId, limit, offset },
    );
    return (result[0] ?? []).map((row) => row.memoryId);
  }
}