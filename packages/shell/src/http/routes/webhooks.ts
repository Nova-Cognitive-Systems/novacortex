import type { IRouter } from 'express';
import { guarded, requireUnscoped } from '../middleware/access.js';
import { WEBHOOK_EVENTS, type WebhookService, type WebhookEvent } from '../../services/webhooks.js';

export function installWebhookRoutes(router: IRouter, svc: WebhookService): void {
  router.get(
    '/webhooks',
    guarded({ scope: 'webhooks:read' }, async (_req, res, caller) => {
      if (!requireUnscoped(caller, res)) return;
      res.json({ data: await svc.list(), events: WEBHOOK_EVENTS });
    }),
  );

  router.put(
    '/webhooks',
    guarded({ scope: 'webhooks:write' }, async (req, res, caller) => {
      if (!requireUnscoped(caller, res)) return;
      try {
        const { url, events, secret, active } = (req.body ?? {}) as Record<string, unknown>;
        const wh = await svc.register({
          url: String(url ?? ''),
          events: Array.isArray(events) ? (events as WebhookEvent[]) : [],
          secret: typeof secret === 'string' ? secret : undefined,
          active: typeof active === 'boolean' ? active : undefined,
        });
        res.status(201).json(wh);
      } catch {
        res.status(400).json({ error: 'bad_request', message: 'Invalid webhook registration' });
      }
    }),
  );

  router.delete(
    '/webhooks/:id',
    guarded({ scope: 'webhooks:write' }, async (req, res, caller) => {
      if (!requireUnscoped(caller, res)) return;
      const removed = await svc.remove(req.params['id'] as string);
      if (!removed) {
        res.status(404).json({ error: 'not_found', message: 'webhook not found' });
        return;
      }
      res.status(204).send();
    }),
  );
}