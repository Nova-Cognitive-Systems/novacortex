import type { IRouter, Request, Response } from 'express';
import { rateLimit, requireScopes } from '../middleware/auth.js';
import type { FederationRule, LicenseService } from '../../services/license.js';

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
      agentId?: string;
      primaryNamespace?: string;
      readableNamespaces?: string[];
    };
    if (!body.agentId || !body.primaryNamespace) {
      res.status(400).json({ error: 'agentId and primaryNamespace are required' });
      return;
    }
    const rule: FederationRule = {
      agentId: body.agentId,
      primaryNamespace: body.primaryNamespace,
      readableNamespaces: body.readableNamespaces || [],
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
    const body = (req.body ?? {}) as { primaryNamespace?: string; readableNamespaces?: string[] };
    if (!agentId) {
      res.status(400).json({ error: 'Agent ID is required' });
      return;
    }
    const existing = licenseService.getAgentFederation(agentId);
    const rule: FederationRule = {
      agentId,
      primaryNamespace: body.primaryNamespace || existing?.primaryNamespace || 'default',
      readableNamespaces: body.readableNamespaces || existing?.readableNamespaces || [],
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
    const fallback = req.auth?.namespaceClaim || 'default';
    res.json({
      agentId,
      primaryNamespace: licenseService.getPrimaryNamespace(agentId, fallback),
      readableNamespaces: licenseService.getReadableNamespaces(agentId, fallback),
      federationEnabled: licenseService.isFederationEnabled(),
    });
  });
}
