/**
 * Entry of every data route. A handler only runs after the auth chain
 * accepted the token for one scope and for every namespace the request names.
 * There is no way to register a handler here without a scope.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { authorize } from './auth.js';

export type Caller = NonNullable<Request['auth']>;

/** Namespaces a request names. `undefined` when it names none. */
export type NamedNamespaces = string | readonly string[] | undefined;

export interface Access {
  scope: string;
  /** Reads the namespaces the request names, from the path, the query or the body. */
  namespace?: (req: Request) => NamedNamespaces;
}

export type GuardedHandler = (req: Request, res: Response, caller: Caller) => Promise<void> | void;

const FORBIDDEN_NAMESPACE = {
  error: 'forbidden_namespace',
  message: 'Token is bound to a different namespace',
};

/** The answer of the auth chain for a namespace outside the token's claim. */
export function denyNamespace(res: Response): void {
  res.status(403).json(FORBIDDEN_NAMESPACE);
}

/** Instance-wide routes (migrate, webhooks, processor admin) reject namespace-bound tokens. */
export function requireUnscoped(caller: Caller, res: Response): boolean {
  if (caller.namespaceClaim) {
    denyNamespace(res);
    return false;
  }
  return true;
}

/** Catches async failures and forwards them to the Express error handler. */
export function scopedRoute(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
}

/** True when the token has no claim, or every name equals the claim. */
export function within(caller: Caller, names: Iterable<string | undefined>): boolean {
  const claim = caller.namespaceClaim;
  if (!claim) return true;
  for (const name of names) {
    if (name !== claim) return false;
  }
  return true;
}

/** The namespace a request works in: the claim of a bound token, else the named one. */
export function scopedNamespace(caller: Caller, named: string | undefined): string | undefined {
  return caller.namespaceClaim ?? named;
}

function sendKnownError(error: unknown, res: Response): boolean {
  if (error instanceof Error && error.name === 'VectorDimensionError' && !res.headersSent) {
    res.status(400).json({ error: 'bad_request', message: error.message });
    return true;
  }
  return false;
}

export function guarded(access: Access, handler: GuardedHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const named = access.namespace ? access.namespace(req) : undefined;
      const names = named === undefined ? [] : typeof named === 'string' ? [named] : [...named];
      const decision = await authorize(req, {
        scope: access.scope,
        ...(names.length > 0 ? { namespace: names[0] } : {}),
      });
      if (!decision.ok) {
        res.status(decision.status).json(decision.body);
        return;
      }
      if (!within(decision.auth, names)) {
        denyNamespace(res);
        return;
      }
      await handler(req, res, decision.auth);
    })().catch((error: unknown) => {
      if (!sendKnownError(error, res)) next(error);
    });
  };
}

/** A string field of a JSON body, or undefined. */
export function bodyString(req: Request, field: string): string | undefined {
  const body = req.body as unknown;
  if (!body || typeof body !== 'object' || Buffer.isBuffer(body)) return undefined;
  const value = (body as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : undefined;
}

/** A query parameter given exactly once, or undefined. */
export function queryString(req: Request, field: string): string | undefined {
  const value = req.query[field];
  return typeof value === 'string' ? value : undefined;
}
