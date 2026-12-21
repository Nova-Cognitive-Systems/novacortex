/**
 * In-memory rate limits. Re-exported from auth.ts so ported tests keep their import path.
 * TRUST_PROXY and API_RATE_LIMIT are library inputs, not shell schema variables.
 */
import { createHash } from 'crypto';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { resolveClientIp, extractToken } from './auth.js';

interface RateBucket {
  count: number;
  resetAt: number;
}
const rateBuckets = new Map<string, RateBucket>();

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets.entries()) {
    if (bucket.resetAt < now) rateBuckets.delete(key);
  }
}, 60_000).unref?.();

/** Take one slot from the keyed bucket; sends the 429 and returns false when exhausted. */
function consumeBucket(key: string, perMinute: number, res: Response, hint?: string): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt < now) {
    rateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (bucket.count >= perMinute) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    res.status(429).json({
      error: 'rate_limited',
      message: 'Too many requests',
      hint: hint ?? `Retry after ${retryAfter} seconds`,
    });
    return false;
  }
  bucket.count += 1;
  return true;
}

/** In-memory per-IP rate limiter. */
export function rateLimit(opts: { perMinute: number }): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (consumeBucket(`ip:${resolveClientIp(req)}`, opts.perMinute, res)) next();
  };
}

/**
 * License-tier request limiter. The budget is read on each request.
 * API_RATE_LIMIT overrides it: a number replaces the tier, 0 or off disables it.
 */
export function tierRateLimit(getPerMinute: () => number): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const override = process.env['API_RATE_LIMIT'];
    let perMinute: number;
    if (override !== undefined && override !== '') {
      if (override === 'off' || override === '0') return next();
      const parsed = parseInt(override, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) return next();
      perMinute = parsed;
    } else {
      perMinute = getPerMinute();
    }
    if (!Number.isFinite(perMinute) || perMinute <= 0) return next();

    const token = extractToken(req);
    const key = token
      ? `tok:${createHash('sha256').update(token).digest('hex').slice(0, 16)}`
      : `ip:${resolveClientIp(req)}`;
    const hint =
      'Tier request limit reached. Upgrade your license for a higher limit, or set API_RATE_LIMIT to override on your own deployment.';
    if (consumeBucket(key, perMinute, res, hint)) next();
  };
}
