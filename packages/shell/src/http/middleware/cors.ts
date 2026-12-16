/**
 * CORS is closed unless the request Origin is in the allowlist.
 * An empty list sets no Access-Control-Allow-Origin header.
 */
import type { Request, Response, NextFunction, RequestHandler } from 'express';

export function corsMiddleware(origins: readonly string[]): RequestHandler {
  const allow = new Set(origins);
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && allow.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-API-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

export function originsFromEnv(raw = process.env['CORS_ORIGINS'] || ''): string[] {
  return raw.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
}
