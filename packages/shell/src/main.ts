import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  IntelligenceService,
  LLMService,
  embeddedSurrealUrl,
  resolveLocalModelId,
  type EmbeddingServiceConfig,
} from '@memory-stack/core';
import { bootstrapSecrets } from './bootstrap/secrets.js';
import { buildLlmServiceConfig, parseConfig } from './config.js';
import { reportEmbeddingDimension } from './embeddings/probe.js';
import { createApp, defaultWebDir, ensureWebUiReady, REST_PREFIX } from './http/app.js';
import { existsSync } from 'node:fs';
import { LicenseService } from './services/license.js';
import { KnowledgeService } from './services/knowledge.js';
import { MemoryProcessor, setProcessorInstance } from './services/processor.js';
import { openMemoryRuntime, type MemoryRuntime } from './services/memory-runtime.js';
import { tokenService } from './services/token-service.js';

const SHUTDOWN_GRACE_MS = 1_000;
const WEBHOOK_DRAIN_MS = 5_000;

export type ShellMode = 'serve' | 'worker';

export interface StartOptions {
  mode: ShellMode;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  /** Test hook. A worker module that cannot start makes /health unavailable. */
  embeddingWorkerModule?: string;
}

export interface RunningShell {
  close: () => Promise<void>;
  port?: number;
}

/**
 * The embedder of the memory service, from the same settings as the probe at
 * start. A request never downloads the model: the probe has done that.
 */
function embeddingConfig(config: {
  NOVACORTEX_DATA_DIR: string;
  EMBEDDING_MODEL: string;
  EMBEDDING_URL?: string;
  EMBEDDING_API_KEY?: string;
}): EmbeddingServiceConfig {
  if (config.EMBEDDING_URL) {
    return {
      provider: 'openai-compatible',
      apiKey: config.EMBEDDING_API_KEY,
      baseUrl: config.EMBEDDING_URL,
      model: config.EMBEDDING_MODEL !== 'builtin:local' ? config.EMBEDDING_MODEL : 'text-embedding-3-small',
      useEnvFallback: false,
    };
  }
  return {
    provider: 'local-onnx',
    dataDir: config.NOVACORTEX_DATA_DIR,
    model: resolveLocalModelId(config.EMBEDDING_MODEL),
    useEnvFallback: false,
  };
}

export async function startShell(options: StartOptions): Promise<RunningShell> {
  const env = options.env ?? process.env;
  const log = options.log ?? ((line: string) => {
    console.log(line);
  });
  const { config, warnings } = parseConfig(env);
  for (const warning of warnings) log(warning);
  const boot = bootstrapSecrets(config.NOVACORTEX_DATA_DIR, config.NOVACORTEX_ADMIN_TOKEN, env);
  for (const line of boot.lines) log(line);
  const embedding = await reportEmbeddingDimension({
    dataDir: config.NOVACORTEX_DATA_DIR,
    model: config.EMBEDDING_MODEL,
    embeddingUrl: config.EMBEDDING_URL,
    embeddingApiKey: config.EMBEDDING_API_KEY,
    downloadIfMissing: config.NODE_ENV === 'production',
    embeddingWorkerModule: options.embeddingWorkerModule,
    log,
  });
  const embeddingRuntime = !config.EMBEDDING_URL
    && embedding.status === 'unreachable'
    && /embedding worker failed/i.test(embedding.error)
    ? 'unavailable'
    : 'ok';

  if (options.mode === 'worker') {
    log('worker mode: idle');
    return { close: async () => {} };
  }

  const license = new LicenseService(path.join(config.NOVACORTEX_DATA_DIR, 'license.json'));
  await tokenService.connect({
    url: embeddedSurrealUrl(config.NOVACORTEX_DATA_DIR),
    user: 'root',
    pass: 'root',
    namespace: 'novacortex',
    database: 'main',
  });
  let memory: MemoryRuntime;
  let knowledge: KnowledgeService;
  let intelligence: IntelligenceService;
  let processor: MemoryProcessor;
  try {
    await tokenService.registerAdminToken(boot.adminToken);
    memory = await openMemoryRuntime({
      dataDir: config.NOVACORTEX_DATA_DIR,
      embedding: embeddingConfig(config),
      license,
    });
    knowledge = new KnowledgeService(memory.db);
    await knowledge.init();
    const llmService = new LLMService(buildLlmServiceConfig(config));
    intelligence = new IntelligenceService(memory.service, llmService);
    processor = new MemoryProcessor(memory.service, memory.jobs);
    setProcessorInstance(processor);
    if (config.NOVACORTEX_RUN_PROCESSOR) {
      processor.start();
      log('memory processor started');
    }
  } catch (error) {
    await tokenService.close();
    throw error;
  }
  const closeStores = async () => {
    await processor.stop();
    await Promise.race([
      memory.webhooks.drain(),
      new Promise<void>((resolve) => {
        setTimeout(resolve, WEBHOOK_DRAIN_MS);
      }),
    ]);
    await memory.close();
    await tokenService.close();
  };

  const loopback = `http://127.0.0.1:${config.NOVACORTEX_PORT}`;
  env.API_INTERNAL_URL = `${loopback}${REST_PREFIX}`;
  process.env.API_INTERNAL_URL = env.API_INTERNAL_URL;

  const webDir = env.NOVACORTEX_WEB_DIR ?? defaultWebDir();
  const serveWeb = env.NOVACORTEX_SERVE_WEB === '1' && existsSync(webDir);
  if (serveWeb) {
    await ensureWebUiReady(webDir);
  }

  const server = createServer(createApp({
    embeddingRuntime,
    corsOrigins: config.CORS_ORIGINS,
    license,
    memory,
    intelligence,
    knowledge,
    processor,
    webhooks: memory.webhooks,
    serveWeb,
    webDir: serveWeb ? webDir : undefined,
    statsFor: async (auth) => ({
      totalMemories: await tokenService.countMemories(auth.namespaceClaim),
    }),
  }));
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error);
      server.once('error', onError);
      server.listen(config.NOVACORTEX_PORT, '0.0.0.0', () => {
        server.off('error', onError);
        resolve();
      });
    });
  } catch (error) {
    await closeStores();
    throw error;
  }
  let closed: Promise<void> | undefined;
  return {
    port: config.NOVACORTEX_PORT,
    close: () => {
      if (!closed) {
        closed = shutdownServer(server).finally(closeStores);
      }
      return closed;
    },
  };
}

function shutdownServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      server.closeAllConnections();
    }, SHUTDOWN_GRACE_MS);
    server.close((error) => finish(error ?? null));
  });
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

export function requestShutdown(
  close: () => Promise<void>,
  exit: (code: number) => void = (code) => {
    process.exit(code);
  },
): void {
  close().then(() => {
    exit(0);
  }, () => {
    exit(1);
  });
}

function modeFromArgv(argv: string[]): ShellMode {
  const mode = argv[2] ?? 'serve';
  if (mode === 'serve' || mode === 'worker') return mode;
  throw new Error(`unknown mode ${mode}`);
}

if (invokedDirectly()) {
  process.on('unhandledRejection', (reason) => {
    const message = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
    console.error('unhandledRejection:', message);
  });
  const mode = modeFromArgv(process.argv);
  startShell({ mode, env: process.env }).then((running) => {
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      requestShutdown(running.close);
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    if (mode === 'worker') setInterval(() => {}, 60_000);
  }).catch(async (error: unknown) => {
    const { redactSecrets } = await import('@memory-stack/core');
    const message = error instanceof Error ? error.message : 'start failed';
    console.error(redactSecrets(message));
    process.exit(1);
  });
}
