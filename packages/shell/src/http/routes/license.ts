import type { IRouter, Request, Response } from 'express';
import { requireScopes } from '../middleware/auth.js';
import type { LicenseService } from '../../services/license.js';

export function installLicenseRoute(app: IRouter, licenseService: LicenseService): void {
  app.get('/license', requireScopes('memories:read'), (_req: Request, res: Response) => {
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

  app.post('/license/activate', requireScopes('admin:*'), (req: Request, res: Response) => {
    try {
      const { key } = (req.body ?? {}) as { key?: string };
      if (!key) {
        res.status(400).json({ error: 'License key is required' });
        return;
      }
      const result = licenseService.activateKey(key);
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

  app.post('/license/validate', requireScopes('admin:*'), (req: Request, res: Response) => {
    const { key } = (req.body ?? {}) as { key?: string };
    res.json(licenseService.validateKey(key ?? ''));
  });
}
