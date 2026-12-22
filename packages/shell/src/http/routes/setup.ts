import type { IRouter, Request, Response } from 'express';
import { tokenService } from '../../services/token-service.js';
import { rateLimit } from '../middleware/auth.js';

const MAX_SETUP_CODE_LENGTH = 128;

export function installSetupRoute(app: IRouter): void {
  app.post('/setup/exchange', rateLimit({ perMinute: 5 }), async (req: Request, res: Response) => {
    const { code } = (req.body ?? {}) as { code?: unknown };
    if (typeof code !== 'string') {
      res.status(400).json({ error: 'bad_request', message: 'code required' });
      return;
    }
    if (!code) {
      res.status(400).json({ error: 'bad_request', message: 'code required' });
      return;
    }
    if (code.length > MAX_SETUP_CODE_LENGTH) {
      res.status(400).json({ error: 'bad_request', message: 'code too long' });
      return;
    }
    try {
      const { token, record } = await tokenService.exchangeBootstrapCode(code);
      res.status(200).json({
        token,
        whoami: {
          kind: 'selfhosted',
          name: record.name,
          scopes: record.scopes,
          server: { version: process.env['npm_package_version'] ?? 'dev', mode: 'selfhosted' },
        },
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'unknown';
      if (message === 'invalid_setup_code') {
        res.status(401).json({ error: 'invalid_setup_code' });
        return;
      }
      res.status(500).json({ error: 'internal_error' });
    }
  });
}