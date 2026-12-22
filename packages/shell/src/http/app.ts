import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

let sharedBoot: Promise<NextHandle> | undefined;
let sharedDir: string | undefined;

function lockHeldByLiveProcess(lockDir: string): boolean {
  const pidFile = path.join(lockDir, 'pid');
  if (!existsSync(pidFile)) return false;
  const pid = Number.parseInt(readFileSync(pidFile, 'utf8'), 10);
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function stealStalePrepareLock(lockDir: string): void {
  if (!existsSync(lockDir)) return;
  if (lockHeldByLiveProcess(lockDir)) return;
  const pidFile = path.join(lockDir, 'pid');
  if (!existsSync(pidFile)) {
    try {
      if (Date.now() - statSync(lockDir).mtimeMs < 30_000) return;
    } catch {
      // Unreadable lock metadata — remove and retry.
    }
  }
  rmSync(lockDir, { recursive: true, force: true });
}

async function withPrepareLock<T>(webDir: string, run: () => Promise<T>): Promise<T> {
  const lockDir = path.join(webDir, '.next', '.nc-prepare-lock');
  const parentDir = path.dirname(lockDir);
  const deadline = Date.now() + 300_000;
  let acquired = false;
  while (Date.now() < deadline) {
    stealStalePrepareLock(lockDir);
    try {
      mkdirSync(parentDir, { recursive: true });
      mkdirSync(lockDir);
      writeFileSync(path.join(lockDir, 'pid'), String(process.pid), 'utf8');
      acquired = true;
      break;
    } catch (error: unknown) {
      const code = error && typeof error === 'object' && 'code' in error
        ? String((error as NodeJS.ErrnoException).code)
        : '';
      if (code !== 'EEXIST') throw error;
      await new Promise((resolve) => {
        setTimeout(resolve, 200);
      });
    }
  }
  if (!acquired) throw new Error('timed out waiting for Next.js prepare lock');
  try {
    return await run();
  } finally {
    if (acquired) rmSync(lockDir, { recursive: true, force: true });
  }
}

async function bootNextUi(webDir: string): Promise<NextHandle> {
  const buildIdFile = path.join(webDir, '.next', 'BUILD_ID');
  const hasBuild = existsSync(buildIdFile);
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  if (nodeEnv === 'production' && !hasBuild) {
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
  const nextApp = createServer({ dev: !hasBuild, dir: webDir });
  await nextApp.prepare();
  const handle = nextApp.getRequestHandler();
  return (req, res) => {
    handle(req, res, parseUrl(req.url ?? '/', true));
  };
}

function sharedBootFor(webDir: string): Promise<NextHandle> {
  if (sharedBoot && sharedDir === webDir) return sharedBoot;
  sharedDir = webDir;
  sharedBoot = withPrepareLock(webDir, () => bootNextUi(webDir));
  return sharedBoot;
}

/** Wait until the Next.js handler is prepared (call before accepting traffic). */
export async function ensureWebUiReady(webDir: string): Promise<void> {
  await sharedBootFor(webDir);
}

/** Serves the Next.js UI on the same HTTP server as the shell API (Q-20). */
export function installWebUi(app: Express, webDir: string): void {
  app.use((req, res, next) => {
    void sharedBootFor(webDir).then((handler) => {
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

function webDirForUi(options: AppOptions): string | undefined {
  if (options.serveWeb !== true || process.env['NOVACORTEX_SERVE_WEB'] === '0') return undefined;
  if (options.webDir) return options.webDir;
  if (process.env['NOVACORTEX_WEB_DIR']) return process.env['NOVACORTEX_WEB_DIR'];
  const candidate = defaultWebDir();
  return existsSync(candidate) ? candidate : undefined;
}

export function createApp(options: AppOptions = {}): express.Express {
  const uiDir = webDirForUi(options);
  const app = express();
  app.disable('x-powered-by');
  const origins = options.corsOrigins ? [...options.corsOrigins] : originsFromEnv();
  app.use(corsMiddleware(origins));

  const health = healthHandler(options);
  app.get('/health', health);

  const { license, memory } = options;
  const api = express.Router();
  api.get('/health', health);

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
    installWebUi(app, uiDir);
  }
  app.use((_req, res) => {
    res.status(404).type('application/json').send('{"status":"not_found"}');
  });
  app.use(errorHandler);
  return app;
}
