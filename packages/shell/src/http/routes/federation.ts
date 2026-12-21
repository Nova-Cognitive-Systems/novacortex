import type { IRouter, Request, Response } from 'express';
import { rateLimit, requireScopes } from '../middleware/auth.js';
import type { FederationRule, LicenseService } from '../../services/license.js';

function isName(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function unsafeAgentId(agentId: string): boolean {
  return agentId === '__proto__' || Object.hasOwn(Object.prototype, agentId);
}

function readableNames(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => !isName(item))) return null;
  return value.map((item) => item.trim());
}

export function installFederationRoute(app: IRouter, licenseService: LicenseService): void {
  app.use('/federation', rateLimit({ perMinute: 60 }));
  app.get('/federation/status', requireScopes('federation:*'), (_req: Request, res: Response) => {
    const enabled = licenseService.isFederationEnabled();
    res.json({
      enabled,
      tier: licenseService.getCurrentTier().tier,
      message: enabled
        ? 'Federation is enabled. Agents can read from multiple namespaces.'
        : 'Federation requires Pro tier.',
    });
  });

  app.get('/federation', requireScopes('federation:*'), (_req: Request, res: Response) => {
    if (!licenseService.isFederationEnabled()) {
      res.status(403).json({
        error: 'Federation is a Pro feature',
        message: 'Federation requires a Pro license',
      });
      return;
    }
    res.json({ configs: licenseService.getAllFederationConfigs() });
  });

  app.post('/federation', requireScopes('federation:*'), (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      agentId?: unknown;
      primaryNamespace?: unknown;
      readableNamespaces?: unknown;
    };
    const readable = readableNames(body.readableNamespaces);
    if (!isName(body.agentId) || !isName(body.primaryNamespace) || readable === null) {
      res.status(400).json({ error: 'agentId and primaryNamespace are required' });
      return;
    }
    if (unsafeAgentId(body.agentId.trim())) {
      res.status(400).json({ error: 'agentId is invalid' });
      return;
    }
    const rule: FederationRule = {
      agentId: body.agentId.trim(),
      primaryNamespace: body.primaryNamespace.trim(),
      readableNamespaces: readable,
    };
    const result = licenseService.setAgentFederation(rule);
    if (!result.success) {
      res.status(403).json({ error: result.message, upgradeRequired: true });
      return;
    }
    res.json({ success: true, message: result.message, config: rule });
  });

  app.get('/federation/:agentId', requireScopes('federation:*'), (req: Request, res: Response) => {
    const agentId = req.params['agentId'];
    if (!agentId) {
      res.status(400).json({ error: 'Agent ID is required' });
      return;
    }
    if (unsafeAgentId(agentId)) {
      res.status(400).json({ error: 'agentId is invalid' });
      return;
    }
    const config = licenseService.getAgentFederation(agentId);
    if (!config) {
      res.status(404).json({
        error: 'No federation config found',
        agentId,
        message: 'This agent has no federation rules configured',
      });
      return;
    }
    res.json(config);
  });

  app.put('/federation/:agentId', requireScopes('federation:*'), (req: Request, res: Response) => {
    const agentId = req.params['agentId'];
    const body = (req.body ?? {}) as { primaryNamespace?: unknown; readableNamespaces?: unknown };
    if (!agentId) {
      res.status(400).json({ error: 'Agent ID is required' });
      return;
    }
    if (unsafeAgentId(agentId)) {
      res.status(400).json({ error: 'agentId is invalid' });
      return;
    }
    const existing = licenseService.getAgentFederation(agentId);
    const readable = body.readableNamespaces === undefined
      ? (existing?.readableNamespaces ?? [])
      : readableNames(body.readableNamespaces);
    const primary = body.primaryNamespace === undefined
      ? (existing?.primaryNamespace || 'default')
      : (isName(body.primaryNamespace) ? body.primaryNamespace.trim() : '');
    if (!primary || readable === null) {
      res.status(400).json({ error: 'primaryNamespace and readableNamespaces are invalid' });
      return;
    }
    const rule: FederationRule = {
      agentId,
      primaryNamespace: primary,
      readableNamespaces: readable,
    };
    const result = licenseService.setAgentFederation(rule);
    if (!result.success) {
      res.status(403).json({ error: result.message, upgradeRequired: true });
      return;
    }
    res.json({ success: true, message: result.message, config: rule });
  });

  app.delete('/federation/:agentId', requireScopes('federation:*'), (req: Request, res: Response) => {
    const agentId = req.params['agentId'];
    if (!agentId) {
      res.status(400).json({ error: 'Agent ID is required' });
      return;
    }
    if (unsafeAgentId(agentId)) {
      res.status(400).json({ error: 'agentId is invalid' });
      return;
    }
    const removed = licenseService.removeAgentFederation(agentId);
    if (!removed) {
      res.status(404).json({ error: 'No federation config found for this agent', agentId });
      return;
    }
    res.json({ success: true, message: `Federation config removed for agent ${agentId}` });
  });

  app.get('/federation/:agentId/namespaces', requireScopes('federation:*'), (req: Request, res: Response) => {
    const agentId = req.params['agentId'];
    if (!agentId) {
      res.status(400).json({ error: 'Agent ID is required' });
      return;
    }
    if (unsafeAgentId(agentId)) {
      res.status(400).json({ error: 'agentId is invalid' });
      return;
    }
    const fallback = req.auth?.namespaceClaim || 'default';
    res.json({
      agentId,
      primaryNamespace: licenseService.getPrimaryNamespace(agentId, fallback),
      readableNamespaces: licenseService.getReadableNamespaces(agentId, fallback),
      federationEnabled: licenseService.isFederationEnabled(),
    });
  });
}
