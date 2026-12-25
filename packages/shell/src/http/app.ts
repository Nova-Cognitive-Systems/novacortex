import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseUrl } from 'node:url';
import express, { type Express, type Request, type Response } from 'express';
import swaggerUi from 'swagger-ui-express';
import { corsMiddleware, originsFromEnv } from './middleware/cors.js';
import { errorHandler, timeoutMiddleware } from './middleware/error-handler.js';
import { extractToken, tierRateLimit, tokenService } from './middleware/auth.js';
import { generateOpenApiSpec } from './openapi/spec.js';
import { installAdminRoute } from './routes/admin.js';
import { installAuthRoute } from './routes/auth.js';
import { installBucketsRoutes, type BucketDocuments } from './routes/buckets.js';
import { installFederationRoute } from './routes/federation.js';
import { installLicenseRoute } from './routes/license.js';
import { installIngestRoutes } from './routes/ingest.js';
import { createBucketDocumentsAdapter, installKnowledgeRoutes } from './routes/knowledge.js';
import { installMemoriesRoutes } from './routes/memories.js';
import { installProcessorRoutes } from './routes/processor.js';
import { installWebhookRoutes } from './routes/webhooks.js';
import { installNamespacesRoutes } from './routes/namespaces.js';
import { installPmfRoutes } from './routes/pmf.js';
import { installSearchRoutes } from './routes/search.js';
import { installSetupRoute } from './routes/setup.js';
import { installStatsRoute, type StatsReader } from './routes/stats.js';
import { installApiKeyTombstones, installTokensRoute } from './routes/tokens.js';
import type { IntelligenceService } from '@memory-stack/core';
import type { LicenseService } from '../services/license.js';
import { tierFeatures } from '../services/license-key.js';
import type { KnowledgeService } from '../services/knowledge.js';
import type { MemoryProcessor } from '../services/processor.js';
import type { MemoryRuntime } from '../services/memory-runtime.js';
import type { WebhookService } from '../services/webhooks.js';
import { createMcpRouter } from '../mcp/transport-http.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Default location of the Next.js app in this monorepo. */
export function defaultWebDir(): string {
  return path.resolve(here, '../../../web');
}

type NextHandle = (req: Request, res: Response) => void;

export interface WebUiOptions {
  webDir: string;
  webDev: boolean;
  nodeEnv?: string;
}

let sharedBoot: Promise<NextHandle> | undefined;
let sharedDir: string | undefined;

async function bootNextUi(options: WebUiOptions): Promise<NextHandle> {
  const { webDir, webDev, nodeEnv } = options;
  const buildIdFile = path.join(webDir, '.next', 'BUILD_ID');
  const hasBuild = existsSync(buildIdFile);
  if (!hasBuild && !webDev) {
    throw new Error(
      `Next.js production build missing under ${path.join(webDir, '.next')} (expected BUILD_ID). `
      + 'Run `npm run build` in packages/web, or set NOVACORTEX_WEB_DEV=1 to use next dev.',
    );
  }
  const effectiveNodeEnv = nodeEnv ?? process.env.NODE_ENV ?? 'development';
  if (effectiveNodeEnv === 'production' && !hasBuild) {
    throw new Error(
      `Next.js production build missing under ${path.join(webDir, '.next')} (expected BUILD_ID)`,
    );
  }
  const nextModule = await import('next');
  const createServer = nextModule.default as unknown as (
    options: { dev: boolean; dir: string },
  ) => {
    prepare(): Promise<void>;
    getRequestHandler(): (req: Request, res: Response, parsedUrl: ReturnType<typeof parseUrl>) => void;
  };
  const nextApp = createServer({ dev: webDev && !hasBuild, dir: webDir });
  await nextApp.prepare();
  const handle = nextApp.getRequestHandler();
  return (req, res) => {
    handle(req, res, parseUrl(req.url ?? '/', true));
  };
}

async function withWebPrepareLock<T>(webDir: string, run: () => Promise<T>): Promise<T> {
  const lockPath = path.join(webDir, 'shell-next-prepare-lock.js');
  const mod = await import(pathToFileURL(lockPath).href) as {
    withNextPrepareLock: (dir: string, fn: () => Promise<T>) => Promise<T>;
  };
  return mod.withNextPrepareLock(webDir, run);
}

function resetSharedBoot(): void {
  sharedBoot = undefined;
  sharedDir = undefined;
}

function sharedBootFor(options: WebUiOptions): Promise<NextHandle> {
  if (sharedBoot && sharedDir === options.webDir) return sharedBoot;
  sharedDir = options.webDir;
  sharedBoot = withWebPrepareLock(options.webDir, () => bootNextUi(options)).catch((error) => {
    resetSharedBoot();
    throw error;
  });
  return sharedBoot;
}

/** Wait until the Next.js handler is prepared (call before accepting traffic). */
export async function ensureWebUiReady(ui: WebUiOptions): Promise<void> {
  await sharedBootFor(ui);
}

/** Serves the Next.js UI on the same HTTP server as the shell API (Q-20). */
export function installWebUi(app: Express, ui: WebUiOptions): void {
  app.use((req, res, next) => {
    void sharedBootFor(ui).then((handler) => {
      handler(req, res);
    }).catch(next);
  });
}

const HEALTH_BODY = '{"status":"healthy"}';
const UNAVAILABLE_BODY = '{"status":"unavailable"}';

/** REST routes are mounted under this prefix. `/health` is also served at the root. */
export const REST_PREFIX = '/api/v1';

/** Routes that carry memory data: a large JSON limit and raw bodies for binary PMF. */
const DATA_PATHS = ['/memories', '/search', '/namespaces', '/buckets'];
/** Counted against the request limit of the license tier. */
const TIER_LIMITED_PATHS = ['/memories', '/knowledge', '/buckets', '/processor'];
/** Imports run longer than other requests. */
const LONG_PATHS = ['/memories/import', '/knowledge/upload', '/memories/ingest', '/agent/knowledge/upload'];
const REQUEST_TIMEOUT_MS = 60_000;
const LONG_REQUEST_TIMEOUT_MS = 300_000;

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
  /**
   * The memory service of this process. With it the memory, search,
   * namespace and bucket routes and the API document are served.
   */
  memory?: MemoryRuntime;
  /** Stores and lists bucket documents. Supplied by the knowledge service. */
  documents?: BucketDocuments;
  intelligence?: IntelligenceService;
  knowledge?: KnowledgeService;
  webhooks?: WebhookService;
  processor?: MemoryProcessor;
  /** When true, Next.js UI routes are served after the API router. */
  serveWeb?: boolean;
  /** Web app root; used only when {@link AppOptions.serveWeb} is true. */
  webDir?: string;
  /** When true, allow Next.js dev mode without a production build. */
  webDev?: boolean;
  /** Shell listen port (used for same-origin API_INTERNAL_URL). */
  shellPort?: number;
  /** Process NODE_ENV passthrough for Next boot checks. */
  nodeEnv?: string;
}

function under(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function healthHandler(options: AppOptions): express.RequestHandler {
  const unavailable = options.embeddingRuntime === 'unavailable';
  const memory = options.memory;
  const statsFor = options.statsFor ?? (async (auth: { namespaceClaim?: string }) => ({
    totalMemories: memory ? (await memory.service.getStats(auth.namespaceClaim)).totalMemories : 0,
  }));
  return (req, res, next) => {
    void (async () => {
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
      const stats = await statsFor({ namespaceClaim: record.namespaceClaim });
      res.status(200).type('application/json').send(JSON.stringify({
        status: 'healthy',
        stats: { totalMemories: stats.totalMemories },
      }));
    })().catch(next);
  };
}

/** 1 MB for the token and license routes, 50 MB and binary bodies for the data routes. */
function bodyParsers(): express.RequestHandler {
  const small = express.json({ limit: '1mb' });
  const large = express.json({ limit: '50mb', type: 'application/json' });
  const binary = express.raw({ type: ['application/x-msgpack', 'application/octet-stream'], limit: '50mb' });
  return (req, res, next) => {
    if (!under(req.path, DATA_PATHS)) {
      small(req, res, next);
      return;
    }
    large(req, res, (error?: unknown) => {
      if (error) next(error);
      else binary(req, res, next);
    });
  };
}

function resolveWebDir(options: AppOptions): string | undefined {
  if (!options.serveWeb) return undefined;
  if (options.webDir) return options.webDir;
  const candidate = defaultWebDir();
  return existsSync(candidate) ? candidate : undefined;
}

function webUiOptions(options: AppOptions, webDir: string): WebUiOptions {
  return {
    webDir,
    webDev: options.webDev === true,
    nodeEnv: options.nodeEnv,
  };
}

export function createApp(options: AppOptions = {}): express.Express {
  const uiDir = resolveWebDir(options);
  const shellPort = options.shellPort ?? 3001;
  if (uiDir) {
    process.env.API_INTERNAL_URL = `http://127.0.0.1:${shellPort}${REST_PREFIX}`;
  }
  const app = express();
  app.disable('x-powered-by');
  const origins = options.corsOrigins ? [...options.corsOrigins] : originsFromEnv();
  app.use(corsMiddleware(origins));

  const health = healthHandler(options);
  app.get('/health', health);

  const { license, memory } = options;
  const api = express.Router();
  api.get('/health', health);

  if (process.env['NOVACORTEX_INTERNAL_TEST_UNCAUGHT'] === '1') {
    api.get('/internal-test/trigger-uncaught', (_req, res) => {
      res.status(200).type('text/plain').send('ok');
      setImmediate(() => {
        throw new Error('deliberate uncaught for shell regression tests');
      });
    });
  }

  const standard = timeoutMiddleware(REQUEST_TIMEOUT_MS);
  const long = timeoutMiddleware(LONG_REQUEST_TIMEOUT_MS);
  api.use((req, res, next) => {
    (under(req.path, LONG_PATHS) ? long : standard)(req, res, next);
  });
  // Per token, per address without one. Without a license service the unregistered budget applies.
  api.use(TIER_LIMITED_PATHS, tierRateLimit(() => (
    license ? license.getApiRateLimit() : tierFeatures('unregistered').api_rate_limit
  )));
  api.use(bodyParsers());

  if (memory) {
    // Public, like the document of v1.3.2: a client can read it before it has a token.
    const document = generateOpenApiSpec(REST_PREFIX);
    api.get('/openapi.json', (_req, res) => {
      res.json(document);
    });
    api.use('/docs', swaggerUi.serve, swaggerUi.setup(document, {
      customSiteTitle: 'NovaCortex API Docs',
      swaggerOptions: { persistAuthorization: true },
    }));
    api.use((_req, _res, next) => {
      memory.quota();
      next();
    });
  }

  installSetupRoute(api);
  installAuthRoute(api);
  installTokensRoute(api);
  installApiKeyTombstones(api);
  if (license) {
    installLicenseRoute(api, license);
    installFederationRoute(api, license);
  }
  installStatsRoute(api, options.stats ?? memory?.service);
  installAdminRoute(api);
  if (memory) {
    if (options.intelligence) installIngestRoutes(api, options.intelligence);
    installPmfRoutes(api, memory);
    installMemoriesRoutes(api, memory);
    installSearchRoutes(api, memory.service);
    installNamespacesRoutes(api, memory);
    const documents = options.documents ?? (options.knowledge
      ? createBucketDocumentsAdapter(options.knowledge, memory.buckets, memory.service, memory.events)
      : undefined);
    installBucketsRoutes(api, memory.buckets, documents);
    if (options.knowledge && license) {
      installKnowledgeRoutes(api, { knowledge: options.knowledge, license, memory });
    }
    if (options.processor) {
      installProcessorRoutes(api, options.processor, memory.service);
    }
    if (options.webhooks ?? memory.webhooks) {
      installWebhookRoutes(api, options.webhooks ?? memory.webhooks);
    }
  }

  api.use((_req, res) => {
    res.status(404).type('application/json').send('{"status":"not_found"}');
  });

  app.use(REST_PREFIX, api);
  // MCP stays at the root, next to the REST prefix. Without a memory service there is nothing to serve.
  app.use('/mcp', memory ? createMcpRouter({ memory, license }) : express.Router());
  if (uiDir) {
    installWebUi(app, webUiOptions(options, uiDir));
  }
  app.use((_req, res) => {
    res.status(404).type('application/json').send('{"status":"not_found"}');
  });
  app.use(errorHandler);
  return app;
}