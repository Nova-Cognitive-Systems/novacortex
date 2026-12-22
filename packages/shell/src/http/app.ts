import { existsSync } from 'node:fs';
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

import { randomBytes } from 'node:crypto';
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { readFileSync, readlinkSync } from 'node:fs';

const HEARTBEAT_STALE_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 300_000;

interface LockOwner {
  pid?: number;
  bootId?: string;
  hostId?: string;
  pidNs?: string;
  token?: string;
  startedAt?: number;
  heartbeatAt?: number;
  expiresAt?: number;
}

let cachedBootId: string | undefined;
let cachedHostId: string | undefined;
let cachedPidNs: string | undefined;

function machineBootId(): string {
  if (cachedBootId !== undefined) return cachedBootId;
  try {
    const raw = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').replace(/-/g, '').slice(0, 16).toLowerCase();
    if (/^[0-9a-f]{16}$/.test(raw)) {
      cachedBootId = raw;
      return raw;
    }
  } catch {
    // Fall through when the kernel boot id is unreadable.
  }
  cachedBootId = randomBytes(8).toString('hex');
  return cachedBootId;
}

function hostId(): string {
  if (cachedHostId !== undefined) return cachedHostId;
  cachedHostId = `${process.env['HOSTNAME'] ?? 'unknown'}:${process.pid}`;
  return cachedHostId;
}

function pidNamespace(): string {
  if (cachedPidNs !== undefined) return cachedPidNs;
  try {
    cachedPidNs = readlinkSync('/proc/self/ns/pid');
  } catch {
    cachedPidNs = '';
  }
  return cachedPidNs;
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function sameMachine(parsed: LockOwner): boolean {
  return typeof parsed.hostId !== 'string' || parsed.hostId.length === 0 || parsed.hostId === hostId();
}

function samePidNamespace(parsed: LockOwner): boolean {
  const local = pidNamespace();
  if (!local) return true;
  if (typeof parsed.pidNs !== 'string' || parsed.pidNs.length === 0) return true;
  return parsed.pidNs === local;
}

function lockGeneration(parsed: LockOwner | null): string {
  if (!parsed) return 'missing';
  if (typeof parsed.token === 'string' && parsed.token.length > 0) return `token:${parsed.token}`;
  return [
    'legacy',
    parsed.pid ?? '',
    parsed.bootId ?? '',
    parsed.hostId ?? '',
    parsed.pidNs ?? '',
    parsed.heartbeatAt ?? '',
    parsed.startedAt ?? '',
  ].join(':');
}

function retryableLockError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTEMPTY';
}

async function readOwner(lockDir: string): Promise<LockOwner | null> {
  try {
    return JSON.parse(await readFile(path.join(lockDir, 'owner.json'), 'utf8')) as LockOwner;
  } catch {
    return null;
  }
}

async function lockIsStale(lock: string, now: number): Promise<boolean> {
  const ownerPath = path.join(lock, 'owner.json');
  try {
    const parsed = JSON.parse(await readFile(ownerPath, 'utf8')) as LockOwner;
    const local = sameMachine(parsed) && samePidNamespace(parsed);
    if (local && typeof parsed.bootId === 'string' && parsed.bootId !== machineBootId()) return true;
    if (local && typeof parsed.pid === 'number' && parsed.pid === process.pid && parsed.bootId && parsed.bootId !== machineBootId()) {
      return true;
    }
    if (local && typeof parsed.pid === 'number' && !pidAlive(parsed.pid)) return true;
    const heartbeat = typeof parsed.heartbeatAt === 'number'
      ? parsed.heartbeatAt
      : (typeof parsed.startedAt === 'number' ? parsed.startedAt : 0);
    if (now - heartbeat > HEARTBEAT_STALE_MS) return true;
    if (typeof parsed.expiresAt === 'number' && now > parsed.expiresAt) return true;
    return false;
  } catch {
    try {
      const info = await stat(ownerPath);
      return now - info.mtimeMs > HEARTBEAT_STALE_MS;
    } catch {
      try {
        const info = await stat(lock);
        return now - info.mtimeMs > HEARTBEAT_STALE_MS;
      } catch {
        return false;
      }
    }
  }
}

function lockHeld(current: LockOwner | null, token: string): boolean {
  return current !== null && current.token === token;
}

async function publishLockDirectory(parentDir: string, dest: string, payload: LockOwner): Promise<boolean> {
  try {
    await stat(dest);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const stage = path.join(parentDir, `${path.basename(dest)}.stage.${randomBytes(6).toString('hex')}`);
  await mkdir(stage);
  try {
    await writeFile(path.join(stage, 'owner.json'), JSON.stringify(payload));
    try {
      await rename(stage, dest);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'ENOTEMPTY' || code === 'EISDIR') return false;
      throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function retireStaleLock(target: string, judged: string, nowMs: number): Promise<boolean> {
  const current = lockGeneration(await readOwner(target));
  if (current !== judged || !(await lockIsStale(target, nowMs))) return false;
  const tomb = `${target}.${randomBytes(6).toString('hex')}.tomb`;
  try {
    await rename(target, tomb);
  } catch (error) {
    if (retryableLockError(error)) return false;
    throw error;
  }
  const moved = lockGeneration(await readOwner(tomb));
  if (moved !== judged || !(await lockIsStale(tomb, nowMs))) {
    try {
      await rename(tomb, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'ENOENT') throw error;
    }
    return false;
  }
  await rm(tomb, { recursive: true, force: true });
  return true;
}

async function writeOwnerHeartbeat(ownerPath: string, owner: LockOwner, token: string): Promise<boolean> {
  try {
    const current = JSON.parse(await readFile(ownerPath, 'utf8')) as LockOwner;
    if (current.token !== token) return false;
    await writeFile(ownerPath, JSON.stringify(owner));
    return true;
  } catch {
    return false;
  }
}

async function releaseIfHeld(lockDir: string, token: string): Promise<void> {
  const owner = await readOwner(lockDir);
  if (!lockHeld(owner, token)) return;
  const tomb = `${lockDir}.${randomBytes(6).toString('hex')}.tomb`;
  try {
    await rename(lockDir, tomb);
    await rm(tomb, { recursive: true, force: true });
  } catch {
  }
}

/** Exclusive Next.js prepare lock (same acquisition pattern as embedding model download). */
async function withNextPrepareLock<T>(
  webDir: string,
  run: () => Promise<T>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const parentDir = path.join(webDir, '.next');
  const lockDir = path.join(parentDir, '.nc-prepare-lock');
  const deadline = Date.now() + timeoutMs;
  const token = randomBytes(8).toString('hex');
  const startedAt = Date.now();
  const expiresAt = startedAt + timeoutMs;
  const owner = (heartbeatAt: number): LockOwner => ({
    pid: process.pid,
    bootId: machineBootId(),
    hostId: hostId(),
    pidNs: pidNamespace(),
    token,
    startedAt,
    heartbeatAt,
    expiresAt,
  });

  let publishedOnce = false;
  for (;;) {
    if (Date.now() > deadline) throw new Error('timed out waiting for Next.js prepare lock');
    if (publishedOnce && lockHeld(await readOwner(lockDir), token)) break;
    let published = false;
    try {
      await mkdir(parentDir, { recursive: true });
      published = await publishLockDirectory(parentDir, lockDir, owner(Date.now()));
    } catch (error) {
      if (!retryableLockError(error)) throw error;
      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
      continue;
    }
    if (published) {
      publishedOnce = true;
      if (lockHeld(await readOwner(lockDir), token)) break;
      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
      continue;
    }
    try {
      await stat(lockDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
        continue;
      }
      throw error;
    }
    const judgedAt = Date.now();
    const judged = lockGeneration(await readOwner(lockDir));
    if (!(await lockIsStale(lockDir, judgedAt))) {
      await new Promise((resolve) => {
        setTimeout(resolve, 200);
      });
      continue;
    }
    await retireStaleLock(lockDir, judged, judgedAt);
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }

  const ownerPath = path.join(lockDir, 'owner.json');
  let stopped = false;
  const beat = setInterval(() => {
    void writeOwnerHeartbeat(ownerPath, owner(Date.now()), token).then((held) => {
      if (!held) {
        stopped = true;
        clearInterval(beat);
      }
    });
  }, 1000);
  beat.unref();
  try {
    return await run();
  } finally {
    stopped = true;
    clearInterval(beat);
    await releaseIfHeld(lockDir, token);
  }
}

type NextHandle = (req: Request, res: Response) => void;

let sharedBoot: Promise<NextHandle> | undefined;
let sharedDir: string | undefined;

async function bootNextUi(webDir: string): Promise<NextHandle> {
  const buildIdFile = path.join(webDir, '.next', 'BUILD_ID');
  const hasBuild = existsSync(buildIdFile);
  const devMode = process.env['NOVACORTEX_WEB_DEV'] === '1';
  if (!hasBuild && !devMode) {
    throw new Error(
      `Next.js production build missing under ${path.join(webDir, '.next')} (expected BUILD_ID). `
      + 'Run `npm run build` in packages/web, or set NOVACORTEX_WEB_DEV=1 to use next dev.',
    );
  }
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
  const nextApp = createServer({ dev: devMode && !hasBuild, dir: webDir });
  await nextApp.prepare();
  const handle = nextApp.getRequestHandler();
  return (req, res) => {
    handle(req, res, parseUrl(req.url ?? '/', true));
  };
}

function sharedBootFor(webDir: string): Promise<NextHandle> {
  if (sharedBoot && sharedDir === webDir) return sharedBoot;
  sharedDir = webDir;
  sharedBoot = withNextPrepareLock(webDir, () => bootNextUi(webDir));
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
  if (options.serveWeb !== true) return undefined;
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

