import type { IRouter } from 'express';
import { denyNamespace, guarded } from '../middleware/access.js';
import { rateLimit, tokenService } from '../middleware/auth.js';

export function installAdminRoute(app: IRouter): void {
  app.post(
    '/admin/migrate',
    rateLimit({ perMinute: 3 }),
    guarded({ scope: 'admin:*' }, async (_req, res, caller) => {
      // The migration touches the keys of every namespace.
      if (caller.namespaceClaim) {
        denyNamespace(res);
        return;
      }
      try {
        const result = await tokenService.migrateFromApiKeys();
        res.status(200).json(result);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown';
        res.status(500).json({ error: 'migration_failed', message });
      }
    }),
  );
}
