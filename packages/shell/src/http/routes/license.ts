import type { IRouter, Request, Response } from 'express';
import { rateLimit, requireScopes } from '../middleware/auth.js';
import type { LicenseService } from '../../services/license.js';

export function installLicenseRoute(app: IRouter, licenseService: LicenseService): void {
  app.get('/license', rateLimit({ perMinute: 60 }), requireScopes('memories:read'), (_req: Request, res: Response) => {
    const tier = licenseService.getCurrentTier();
    const license = licenseService.getCurrentLicense();
    res.json({
      tier: tier.tier,
      maxNamespaces: tier.maxNamespaces,
      valid: tier.valid,
      hasLicense: !!license,
      key: license?.key || null,
      email: license?.email || null,
      features: license?.features || {
        maxNamespaces: licenseService.getNamespaceLimit(),
        priority_support: false,
        api_rate_limit: licenseService.getApiRateLimit(),
        federation: false,
      },
    });
  });

  app.post('/license/activate', rateLimit({ perMinute: 20 }), requireScopes('admin:*'), (req: Request, res: Response) => {
    try {
      const key = (req.body ?? {}) as { key?: unknown };
      if (typeof key.key !== 'string' || key.key.trim() === '') {
        res.status(400).json({ error: 'License key is required' });
        return;
      }
      const result = licenseService.activateKey(key.key);
      if (!result.success || !result.license) {
        res.status(400).json({
          error: 'Invalid license key',
          message: result.message,
        });
        return;
      }
      res.json({
        success: true,
        tier: result.license.tier,
        maxNamespaces: result.license.features.maxNamespaces,
        message: `License activated. Namespace limit is now ${result.license.features.maxNamespaces}.`,
      });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  app.post('/license/validate', rateLimit({ perMinute: 20 }), requireScopes('admin:*'), (req: Request, res: Response) => {
    const key = (req.body ?? {}) as { key?: unknown };
    if (key.key !== undefined && typeof key.key !== 'string') {
      res.status(400).json({ error: 'bad_request', message: 'key must be a string' });
      return;
    }
    res.json(licenseService.validateKey(typeof key.key === 'string' ? key.key : ''));
  });
}
