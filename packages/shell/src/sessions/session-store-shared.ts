import { ToolError } from '../mcp/server.js';

export type SessionStatus = 'active' | 'ending' | 'ended';

export interface StoredSession {
  internalId: string;
  sessionId: string;
  namespace: string;
  agentId?: string;
  status: SessionStatus;
  nextTurnSeq: number;
  startedAt: Date;
  lastActivityAt: Date;
  expiresAtMs: number;
}

export type SessionRow = {
  internalId: string;
  sessionId: string;
  namespace: string;
  agentId?: string | null;
  status: string;
  nextTurnSeq?: number | null;
  startedAt: string;
  lastActivityAt: string;
  expiresAtMs: number;
};

export type TurnRow = {
  role: string;
  content: string;
  createdAt: string;
  metadata?: Record<string, unknown> | null;
};

export type SessionRows = [SessionRow[]];
export type TurnRows = [TurnRow[]];

export const SESSION_SELECT =
  'internalId, sessionId, namespace, agentId, status, nextTurnSeq, startedAt, lastActivityAt, expiresAtMs';

export function isRetryable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /conflict|unique|duplicate|already contains|can be retried/i.test(message);
}

export const notFound = () => new ToolError(
  'not_found',
  'No active session has the id given in `sessionId`.',
  'Start a session with session_start or check the id.',
);

export const sessionExists = () => new ToolError(
  'session_exists',
  'A session with this id is already active in the namespace.',
  'Use another id or end the session before starting again.',
);

export function rowToSession(row: SessionRow): StoredSession {
  return {
    internalId: row.internalId,
    sessionId: row.sessionId,
    namespace: row.namespace,
    agentId: row.agentId ?? undefined,
    status: row.status === 'ending' || row.status === 'ended' ? row.status : 'active',
    nextTurnSeq: Number(row.nextTurnSeq ?? 0),
    startedAt: new Date(row.startedAt),
    lastActivityAt: new Date(row.lastActivityAt),
    expiresAtMs: Number(row.expiresAtMs),
  };
}