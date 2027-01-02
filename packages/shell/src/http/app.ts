import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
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
import type { IntelligenceService } from '@novacortex/core';
import type { LicenseService } from '../services/license.js';
import { tierFeatures } from '../services/license-key.js';
import type { KnowledgeService } from '../services/knowledge.js';
import type { MemoryProcessor } from '../services/processor.js';
import type { MemoryRuntime } from '../services/memory-runtime.js';
import type { WebhookService } from '../services/webhooks.js';
import { createMcpRouter } from '../mcp/transport-http.js';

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
  /** Handler of the web UI, from `prepareWebUi`. Without it the shell serves the API only. */
  webUi?: express.RequestHandler;
}

const NOT_FOUND_BODY = '{"status":"not_found"}';
const LOCK_STALE_MS = 30_000;
const LOCK_BEAT_MS = 5_000;
const LOCK_POLL_MS = 100;
const LOCK_WAIT_MS = 120_000;

interface LockOwner {
  hostId: string;
  pid: number;
  token: string;
}

/** Tokens of the locks this process holds. A lock with this pid and another token is left over from an earlier process. */
const heldLocks = new Set<string>();

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function readLock(lock: string): Promise<{ owner: LockOwner; beatAt: number } | null> {
  try {
    const file = path.join(lock, 'owner.json');
    const [text, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
    return { owner: JSON.parse(text) as LockOwner, beatAt: info.mtimeMs };
  } catch {
    return null;
  }
}

/** The holder stopped touching the lock, or it ran on this host and its process is gone. */
function lockIsStale(owner: LockOwner, beatAt: number): boolean {
  if (Date.now() - beatAt > LOCK_STALE_MS) return true;
  if (owner.hostId !== hostname()) return false;
  return owner.pid === process.pid ? !heldLocks.has(owner.token) : !processAlive(owner.pid);
}

/** Removes the lock when `token` owns it. The rename is atomic, so one lock is never removed twice. */
async function removeLock(lock: string, token: string): Promise<void> {
  const tomb = `${lock}.${randomBytes(6).toString('hex')}`;
  try {
    await rename(lock, tomb);
  } catch {
    return;
  }
  if ((await readLock(tomb))?.owner.token !== token) await rename(tomb, lock).catch(() => {});
  await rm(tomb, { recursive: true, force: true });
}

/**
 * Runs `run` while holding an exclusive lock on the `.next` directory of `dir`,
 * so two shells never prepare the same web app at once. The lock is a directory
 * that is renamed into place with its owner record. `hostId` is the host name
 * alone: together with `pid` it tells a waiter on the same host that the holder is gone.
 */
export async function withPrepareLock<T>(dir: string, run: () => Promise<T>, waitMs = LOCK_WAIT_MS): Promise<T> {
  const lock = path.join(dir, '.next', 'prepare.lock');
  const token = randomBytes(8).toString('hex');
  const stage = `${lock}.${token}`;
  const ownerFile = path.join(stage, 'owner.json');
  const owner: LockOwner = { hostId: hostname(), pid: process.pid, token };
  const deadline = Date.now() + waitMs;
  await mkdir(stage, { recursive: true });
  heldLocks.add(token);
  try {
    for (;;) {
      await writeFile(ownerFile, JSON.stringify(owner));
      try {
        await rename(stage, lock);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error;
      }
      const held = await readLock(lock);
      if (held && lockIsStale(held.owner, held.beatAt)) await removeLock(lock, held.owner.token);
      else if (Date.now() > deadline) throw new Error('timed out waiting for the web UI prepare lock');
      else await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
    }
  } catch (error) {
    heldLocks.delete(token);
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
  const beat = setInterval(() => {
    const now = new Date();
    void utimes(path.join(lock, 'owner.json'), now, now).catch(() => {});
  }, LOCK_BEAT_MS);
  beat.unref();
  try {
    return await run();
  } finally {
    clearInterval(beat);
    await removeLock(lock, token);
    heldLocks.delete(token);
  }
}

export interface WebUiOptions {
  /** Directory of the Next.js app. It holds `.next`, and `next` is resolved from it. */
  dir: string;
  /** Runs `next dev` instead of the production build. */
  dev: boolean;
}

export interface WebUi {
  handler: express.RequestHandler;
  close: () => Promise<void>;
}

interface NextServer {
  prepare(): Promise<void>;
  getRequestHandler(): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  close(): Promise<void>;
}

type NextFactory = (options: { dev: boolean; dir: string }) => NextServer;

/** The Next.js app of this repository, next to the shell package. */
export function defaultWebDir(): string {
  return fileURLToPath(new URL('../../../web', import.meta.url));
}

/**
 * Loads the Next.js app in this process (Q-20): one process, one port. It
 * serves the production build and never starts `next dev` on its own. Every
 * call creates a new server, so a failed start leaves nothing to reuse.
 */
export async function prepareWebUi(options: WebUiOptions): Promise<WebUi> {
  const dir = path.resolve(options.dir);
  if (!options.dev && !existsSync(path.join(dir, '.next', 'BUILD_ID'))) {
    throw new Error(
      `web UI: no production build in ${dir}. Run "npm run build --workspace=packages/web", `
      + 'or set NOVACORTEX_WEB_DEV=1 for a development server.',
    );
  }
  // Resolved from the web app, so the server is the Next.js version that made the build.
  const loaded = createRequire(path.join(dir, 'package.json'))('next') as NextFactory & { default?: NextFactory };
  const server = (loaded.default ?? loaded)({ dev: options.dev, dir });
  try {
    await withPrepareLock(dir, () => server.prepare());
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
  const handle = server.getRequestHandler();
  return {
    handler: (req, res, next) => {
      handle(req, res).catch(next);
    },
    close: () => server.close(),
  };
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
      const reranker = memory?.service.getRerankProvider();
      const rerank = reranker && 'stats' in reranker && typeof reranker.stats === 'function'
        ? (reranker.stats as () => { amxDenied?: boolean })()
        : undefined;
      res.status(200).type('application/json').send(JSON.stringify({
        status: 'healthy',
        stats: {
          totalMemories: stats.totalMemories,
          ...(typeof rerank?.amxDenied === 'boolean' ? { rerankAmxDenied: rerank.amxDenied } : {}),
        },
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

export function createApp(options: AppOptions = {}): express.Express {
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

  // An unknown REST path ends here as JSON. It never reaches the web UI, which would answer with an HTML page.
  api.use((_req, res) => {
    res.status(404).type('application/json').send(NOT_FOUND_BODY);
  });

  app.use(REST_PREFIX, api);
  // MCP stays at the root, next to the REST prefix. Without a memory service there is nothing to serve.
  app.use('/mcp', memory ? createMcpRouter({ memory, license }) : express.Router());
  if (options.webUi) app.use(options.webUi);
  app.use((_req, res) => {
    res.status(404).type('application/json').send(NOT_FOUND_BODY);
  });
  app.use(errorHandler);
  return app;
}
