/**
 * Auth chain for REST and, later, MCP.
 * The caller's namespace comes from the token. Request fields are not a namespace source.
 */
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { JobSink, Memory, MemoryService } from '@memory-stack/core';
import { tokenService, type TokenRecord } from '../../services/token-service.js';
import { runEmbeddingBackfill, type EmbeddingBackfillResult } from '../../services/embedding-backfill.js';
import { runMemoryDecay } from '../../services/decay.js';
import type { DecayClock } from '../../services/decay.js';
import { rateLimit, tierRateLimit } from './rate-limit.js';

declare global {
  namespace Express {
    interface Request {
      auth?: {
        tokenId: string;
        scopes: string[];
        agentId?: string;
        namespaceClaim?: string;
      };
    }
  }
}

export interface AuthorizeOptions {
  scope?: string | readonly string[];
  /**
   * Resource namespace already chosen by the caller.
   * When the token carries a namespace claim, the two must match.
   */
  namespace?: string;
}

export type AuthDecision =
  | { ok: true; auth: NonNullable<Request['auth']> }
  | { ok: false; status: number; body: Record<string, unknown> };

export interface CallerIdentity {
  namespaceClaim?: string;
}

export interface CallerPage {
  namespace?: string;
  afterId?: string;
  limit?: number;
  includeInvalidated?: boolean;
  batchSize?: number;
}

/** Extract a bearer token from the Authorization header or X-API-Key header. */
export function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const rest = authHeader.slice(7).trim();
    return rest.length > 0 ? rest : null;
  }
  const apiKeyHeader = req.headers['x-api-key'];
  if (typeof apiKeyHeader === 'string' && apiKeyHeader.length > 0) return apiKeyHeader;
  return null;
}

/** Resolve client IP, honoring TRUST_PROXY env var. */
export function resolveClientIp(req: Request): string {
  if (process.env['TRUST_PROXY'] === 'true') {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.length > 0) {
      return xff.split(',')[0]!.trim();
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}

const failedAudits = new Map<string, { count: number; resetAt: number }>();
const FAILED_AUDIT_PER_MINUTE = 30;
const FAILED_AUDIT_GLOBAL_PER_MINUTE = 60;
const FAILED_AUDIT_MAP_MAX = 256;
let globalFailedAudit = { count: 0, resetAt: 0 };

function pruneFailedAuditMap(now: number): void {
  for (const [key, bucket] of failedAudits) {
    if (bucket.resetAt < now) failedAudits.delete(key);
  }
  while (failedAudits.size > FAILED_AUDIT_MAP_MAX) {
    const oldest = failedAudits.keys().next().value;
    if (oldest === undefined) break;
    failedAudits.delete(oldest);
  }
}

/**
 * Caps audit rows for failed auth and scope denials.
 * The global cap does not use a client-supplied address. The per-address cap stays as a second level.
 */
function allowFailedAudit(ip: string): boolean {
  const now = Date.now();
  pruneFailedAuditMap(now);
  if (globalFailedAudit.resetAt < now) globalFailedAudit = { count: 0, resetAt: now + 60_000 };
  if (globalFailedAudit.count >= FAILED_AUDIT_GLOBAL_PER_MINUTE) return false;
  const bucket = failedAudits.get(ip);
  if (!bucket || bucket.resetAt < now) {
    failedAudits.set(ip, { count: 1, resetAt: now + 60_000 });
    globalFailedAudit.count += 1;
    return true;
  }
  if (bucket.count >= FAILED_AUDIT_PER_MINUTE) return false;
  bucket.count += 1;
  globalFailedAudit.count += 1;
  return true;
}

function requiredScopes(scope: AuthorizeOptions['scope']): string[] {
  if (scope == null) return [];
  return typeof scope === 'string' ? [scope] : [...scope];
}

/** One decision for REST and MCP. Does not read a namespace from the request. */
export async function authorize(req: Request, options: AuthorizeOptions = {}): Promise<AuthDecision> {
  const ip = resolveClientIp(req);
  const required = requiredScopes(options.scope);
  const cleartext = extractToken(req);
  if (!cleartext) {
    if (allowFailedAudit(ip)) {
      void tokenService.auditEvent('auth.failed', { reason: 'missing_token', ip, path: req.path });
    }
    return {
      ok: false,
      status: 401,
      body: {
        error: 'missing_token',
        message: 'Authentication required',
        hint: 'Send Authorization: Bearer <token>',
      },
    };
  }

  const record = await tokenService.validate(cleartext);
  if (!record) {
    if (allowFailedAudit(ip)) {
      void tokenService.auditEvent('auth.failed', { reason: 'invalid_token', ip, path: req.path });
    }
    return {
      ok: false,
      status: 401,
      body: {
        error: 'invalid_token',
        message: 'Token is invalid, revoked, or expired',
      },
    };
  }

  const missing = required.filter((scope) => !tokenService.hasScope(record, scope));
  if (missing.length > 0) {
    if (allowFailedAudit(ip)) void tokenService.auditEvent('auth.scope_denied', {
      ip,
      path: req.path,
      tokenId: record.id,
      required,
      granted: record.scopes,
    });
    return {
      ok: false,
      status: 403,
      body: {
        error: 'insufficient_scope',
        message: 'Token does not grant the required scopes',
        required,
        granted: record.scopes,
      },
    };
  }

  // A token with a claim is confined to that namespace whenever the route names one.
  // An empty name is a denial. A token without a claim is not confined here;
  // list, decay and backfill still require a claim via boundNamespace.
  if (record.namespaceClaim && options.namespace !== undefined && options.namespace !== record.namespaceClaim) {
    return {
      ok: false,
      status: 403,
      body: {
        error: 'forbidden_namespace',
        message: 'Token is bound to a different namespace',
      },
    };
  }

  const auth = {
    tokenId: record.id,
    scopes: record.scopes,
    agentId: record.agentId,
    namespaceClaim: record.namespaceClaim,
  };
  req.auth = auth;
  return { ok: true, auth };
}

/** Enforce that the request bears a token with all of the required scopes. */
export function requireScopes(...required: string[]): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const decision = await authorize(req, { scope: required });
    if (!decision.ok) {
      res.status(decision.status).json(decision.body);
      return;
    }
    next();
  };
}

/** Namespace stored on the token. A request field is never consulted. */
export function boundNamespace(caller: CallerIdentity): string {
  const namespace = caller.namespaceClaim?.trim();
  if (!namespace) {
    const error = new Error('namespace_unbound');
    error.name = 'NamespaceUnboundError';
    throw error;
  }
  return namespace;
}

export async function listMemoriesForCaller(
  service: MemoryService,
  caller: CallerIdentity,
  options: CallerPage = {},
): Promise<Memory[]> {
  return service.listMemoriesById({
    namespace: boundNamespace(caller),
    ...(options.afterId ? { afterId: options.afterId } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    ...(options.includeInvalidated !== undefined ? { includeInvalidated: options.includeInvalidated } : {}),
  });
}

export async function decayForCaller(
  service: MemoryService,
  caller: CallerIdentity,
  options: CallerPage = {},
  clock: DecayClock,
): Promise<{ examined: number; updated: number }> {
  return runMemoryDecay(service, clock, {
    namespace: boundNamespace(caller),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  });
}

export async function backfillForCaller(
  service: MemoryService,
  jobs: JobSink,
  caller: CallerIdentity,
  options: CallerPage = {},
): Promise<EmbeddingBackfillResult> {
  return runEmbeddingBackfill(service, jobs, {
    namespace: boundNamespace(caller),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    ...(options.batchSize !== undefined ? { batchSize: options.batchSize } : {}),
  });
}

export { rateLimit, tierRateLimit, tokenService };
export type { TokenRecord };
