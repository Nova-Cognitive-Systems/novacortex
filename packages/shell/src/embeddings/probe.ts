/**
 * Dimension recorded at start. A change enqueues one reindex job. The sink is
 * in memory and idempotent by key, so a repeated start does not add a second
 * job. After a process restart the sink is empty and the same key is enqueued
 * again.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { redactSecrets } from '@memory-stack/core';

function loggedProbeError(error: string, secret?: string): string {
  const pieces = (secret ?? '').split(/[\u0000-\u001F\u007F]+/).filter((piece) => piece.length > 0);
  if (pieces.some((piece) => error.includes(piece))) return 'configuration';
  return redactSecrets(error);
}

export interface DimensionRecord {
  modelId: string;
  dimension: number;
  reindexKey: string | null;
}

export interface ReindexJob {
  kind: 'reindex';
  key: string;
  payload: {
    modelId: string;
    dimension: number;
    previousModelId: string;
    previousDimension: number;
  };
}

type ProbeStatus =
  | { status: 'disabled' }
  | { status: 'unreachable'; error: string }
  | { status: 'ok'; dimension: number };

export class InMemoryJobSink {
  private readonly jobs = new Map<string, ReindexJob>();

  enqueue(job: ReindexJob): { created: boolean } {
    if (this.jobs.has(job.key)) return { created: false };
    this.jobs.set(job.key, job);
    return { created: true };
  }

  list(): ReindexJob[] {
    return [...this.jobs.values()];
  }
}

const processSink = new InMemoryJobSink();

export function openDimensionSchema(dataDir: string): {
  read: () => DimensionRecord | null;
  write: (record: DimensionRecord) => void;
} {
  const file = path.join(dataDir, 'embedding-schema.json');
  return {
    read() {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<DimensionRecord>;
        if (typeof parsed.modelId !== 'string' || typeof parsed.dimension !== 'number') return null;
        return {
          modelId: parsed.modelId,
          dimension: parsed.dimension,
          reindexKey: typeof parsed.reindexKey === 'string' ? parsed.reindexKey : null,
        };
      } catch {
        return null;
      }
    },
    write(record) {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    },
  };
}

export async function reconcileEmbeddingDimension(input: {
  modelId: string;
  probe: () => Promise<ProbeStatus>;
  schema: { read: () => DimensionRecord | null; write: (record: DimensionRecord) => void };
  jobs: InMemoryJobSink;
  log?: (line: string) => void;
}): Promise<
  | { status: 'ok'; dimension: number; reindex: { created: boolean } | null }
  | { status: 'unreachable'; error: string }
  | { status: 'disabled' }
> {
  let probed: ProbeStatus;
  try {
    probed = await input.probe();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: 'unreachable', error: message };
  }
  if (probed.status !== 'ok') return probed;
  const previous = input.schema.read();
  const changed = previous !== null
    && (previous.modelId !== input.modelId || previous.dimension !== probed.dimension);
  if (changed && previous) {
    const key = `${input.modelId}:${probed.dimension}`;
    const reindex = input.jobs.enqueue({
      kind: 'reindex',
      key,
      payload: {
        modelId: input.modelId,
        dimension: probed.dimension,
        previousModelId: previous.modelId,
        previousDimension: previous.dimension,
      },
    });
    input.schema.write({ modelId: input.modelId, dimension: probed.dimension, reindexKey: key });
    input.log?.(`embedding dimension changed from ${previous.dimension} to ${probed.dimension}; reindex queued`);
    return { status: 'ok', dimension: probed.dimension, reindex };
  }
  if (previous?.reindexKey) {
    const reindex = input.jobs.enqueue({
      kind: 'reindex',
      key: previous.reindexKey,
      payload: {
        modelId: input.modelId,
        dimension: probed.dimension,
        previousModelId: previous.modelId,
        previousDimension: previous.dimension,
      },
    });
    return { status: 'ok', dimension: probed.dimension, reindex };
  }
  input.schema.write({
    modelId: input.modelId,
    dimension: probed.dimension,
    reindexKey: null,
  });
  return { status: 'ok', dimension: probed.dimension, reindex: null };
}

export async function reportEmbeddingDimension(input: {
  dataDir: string;
  model: string;
  embeddingUrl?: string;
  embeddingApiKey?: string;
  downloadIfMissing?: boolean;
  embeddingWorkerModule?: string;
  log: (line: string) => void;
}): Promise<
  | { status: 'ok' }
  | { status: 'unreachable'; error: string }
  | { status: 'disabled' }
> {
  try {
    const core = await import('@memory-stack/core');
    const remote = Boolean(input.embeddingUrl);
    const modelId = remote
      ? (input.model && input.model !== 'builtin:local' ? input.model : 'text-embedding-3-small')
      : core.resolveLocalModelId(input.model);
    const result = await reconcileEmbeddingDimension({
      modelId,
      schema: openDimensionSchema(input.dataDir),
      jobs: processSink,
      log: input.log,
      probe: () => {
        if (remote) {
          const service = new core.EmbeddingService({
            provider: 'openai-compatible',
            apiKey: input.embeddingApiKey,
            baseUrl: input.embeddingUrl,
            model: modelId,
            useEnvFallback: false,
          });
          return service.probe();
        }
        return core.probeLocal({
          modelId,
          dataDir: input.dataDir,
          downloadIfMissing: input.downloadIfMissing,
          workerModule: input.embeddingWorkerModule,
          log: input.log,
        });
      },
    });
    if (result.status === 'ok') input.log(`embedding dimension ${result.dimension}`);
    if (result.status === 'unreachable') {
      const error = loggedProbeError(result.error, input.embeddingApiKey);
      input.log(`embedding probe unreachable: ${error}`);
      return { status: 'unreachable', error };
    }
    if (result.status === 'disabled') input.log('embedding probe disabled');
    return result.status === 'disabled' ? { status: 'disabled' } : { status: 'ok' };
  } catch (error) {
    const message = loggedProbeError(
      error instanceof Error ? error.message : 'embedding probe failed',
      input.embeddingApiKey,
    );
    input.log(`embedding probe unreachable: ${message}`);
    return { status: 'unreachable', error: message };
  }
}
