import express from 'express';
import { corsMiddleware, originsFromEnv } from './middleware/cors.js';
import { errorHandler } from './middleware/error-handler.js';
import { extractToken, tokenService } from './middleware/auth.js';
import { installAuthRoute } from './routes/auth.js';
import { installFederationRoute } from './routes/federation.js';
import { installLicenseRoute } from './routes/license.js';
import { installSetupRoute } from './routes/setup.js';
import { installStatsRoute, type StatsReader } from './routes/stats.js';
import { installApiKeyTombstones, installTokensRoute } from './routes/tokens.js';
import type { LicenseService } from '../services/license.js';

const HEALTH_BODY = '{"status":"healthy"}';
const UNAVAILABLE_BODY = '{"status":"unavailable"}';

export interface HealthStats {
  totalMemories: number;
}

export interface AppOptions {
  /** `unavailable` when the local embedding worker cannot start. */
  embeddingRuntime?: 'ok' | 'unavailable';
  /** Allowlist. When omitted, `CORS_ORIGINS` is read. Empty means no CORS header. */
  corsOrigins?: readonly string[];
  /**
   * Counters for a token that has memories:read.
   * The function receives the token, never a namespace from the request.
   */
  statsFor?: (auth: { namespaceClaim?: string }) => Promise<HealthStats>;
  license?: LicenseService;
  stats?: StatsReader;
}

export function createApp(options: AppOptions = {}): express.Express {
  const app = express();
  app.disable('x-powered-by');
  const origins = options.corsOrigins ? [...options.corsOrigins] : originsFromEnv();
  app.use(corsMiddleware(origins));

  const unavailable = options.embeddingRuntime === 'unavailable';
  app.get('/health', async (req, res) => {
    if (unavailable) {
      res.status(503).type('application/json').send(UNAVAILABLE_BODY);
      return;
    }
    const cleartext = extractToken(req);
    if (!cleartext) {
      res.status(200).type('application/json').send(HEALTH_BODY);
      return;
    }
    const record = await tokenService.validate(cleartext);
    if (!record || !tokenService.hasScope(record, 'memories:read')) {
      res.status(200).type('application/json').send(HEALTH_BODY);
      return;
    }
    const stats = options.statsFor
      ? await options.statsFor({ namespaceClaim: record.namespaceClaim })
      : { totalMemories: 0 };
    res.status(200).type('application/json').send(JSON.stringify({
      status: 'healthy',
      stats: { totalMemories: stats.totalMemories },
    }));
  });

  const api = express.Router();
  api.use(express.json({ limit: '1mb' }));
  installSetupRoute(api);
  installAuthRoute(api);
  installTokensRoute(api);
  installApiKeyTombstones(api);
  if (options.license) {
    installLicenseRoute(api, options.license);
    installFederationRoute(api, options.license);
  }
  installStatsRoute(api, options.stats);
  app.use('/api/v1', api);
  app.use('/mcp', express.Router());
  app.use((_req, res) => {
    res.status(404).type('application/json').send('{"status":"not_found"}');
  });
  app.use(errorHandler);
  return app;
}
