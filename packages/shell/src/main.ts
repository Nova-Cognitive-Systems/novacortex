import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { bootstrapSecrets } from './bootstrap/secrets.js';
import { parseConfig } from './config.js';
import { reportEmbeddingDimension } from './embeddings/probe.js';
import { createApp } from './http/app.js';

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

export async function startShell(options: StartOptions): Promise<RunningShell> {
  const env = options.env ?? process.env;
  const log = options.log ?? ((line: string) => {
    console.log(line);
  });
  const { config, warnings } = parseConfig(env);
  for (const warning of warnings) log(warning);
  const boot = bootstrapSecrets(config.NOVACORTEX_DATA_DIR, config.NOVACORTEX_ADMIN_TOKEN);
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

  const server = createServer(createApp({ embeddingRuntime }));
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once('error', onError);
    server.listen(config.NOVACORTEX_PORT, '0.0.0.0', () => {
      server.off('error', onError);
      resolve();
    });
  });
  return {
    port: config.NOVACORTEX_PORT,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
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
  const mode = modeFromArgv(process.argv);
  startShell({ mode, env: process.env }).then((running) => {
    const stop = () => requestShutdown(running.close);
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    if (mode === 'worker') setInterval(() => {}, 60_000);
  }).catch(async (error: unknown) => {
    const { redactSecrets } = await import('@memory-stack/core');
    const message = error instanceof Error ? error.message : 'start failed';
    console.error(redactSecrets(message));
    process.exit(1);
  });
}
