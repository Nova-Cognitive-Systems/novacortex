/**
 * The one memory service of a shell process and what the REST routes need
 * next to it. Everything works on the shared connection of the data directory.
 */
import {
  InMemoryJobSink,
  MemoryService,
  acquireSurrealHandle,
  embeddedSurrealUrl,
  type EmbeddingServiceConfig,
  type JobSink,
  type NamespaceQuota,
} from '@memory-stack/core';
import { BucketService, type BucketDatabase } from './buckets.js';

/** Applies when no license is active or the license cannot be read. */
export const UNREGISTERED_QUOTA: NamespaceQuota = { limit: 3, tier: 'unregistered' };

export type MemoryEventName = 'memory.created' | 'memory.updated' | 'memory.deleted';

/** Receives memory events. The webhook emitter of a later ticket plugs in here. */
export interface MemoryEvents {
  emit(event: MemoryEventName, payload: unknown): void;
}

export interface RelationEnds {
  fromNamespace: string;
  toNamespace: string;
}

export interface MemoryRuntime {
  readonly service: MemoryService;
  readonly buckets: BucketService;
  readonly jobs: JobSink;
  readonly events: MemoryEvents;
  /**
   * Reads the quota of the active license and applies it to the service.
   * Called at the start of every request, so an activated or expired license
   * takes effect on the next call. The service is only touched on a change.
   */
  quota(): NamespaceQuota;
  /** Namespaces of both ends of a relation, or null when it does not exist. */
  relationEnds(relationId: string): Promise<RelationEnds | null>;
  /** Tracks work that outlives its request. `close` waits for it. */
  background(work: Promise<unknown>): void;
  close(): Promise<void>;
}

export interface MemoryRuntimeOptions {
  dataDir: string;
  /** Default: the built-in local model under the data directory. */
  embedding?: EmbeddingServiceConfig;
  events?: MemoryEvents;
  /** Source of the namespace quota. Without it the unregistered quota applies. */
  license?: QuotaSource;
}

/** The part of the license service the quota is read from. */
export interface QuotaSource {
  getCurrentTier(): { valid: boolean; tier: string; maxNamespaces: number };
}

const NO_EVENTS: MemoryEvents = { emit: () => {} };
const CLOSE_WAIT_MS = 2_000;

/** A license that is missing, invalid or unreadable gives the unregistered quota. */
export function licenseQuota(license?: QuotaSource): NamespaceQuota {
  if (!license) return UNREGISTERED_QUOTA;
  try {
    const tier = license.getCurrentTier();
    if (!tier.valid || !Number.isInteger(tier.maxNamespaces) || tier.maxNamespaces < 1) return UNREGISTERED_QUOTA;
    return { limit: tier.maxNamespaces, tier: tier.tier };
  } catch {
    return UNREGISTERED_QUOTA;
  }
}

export async function openMemoryRuntime(options: MemoryRuntimeOptions): Promise<MemoryRuntime> {
  const connection = {
    url: embeddedSurrealUrl(options.dataDir),
    user: 'root',
    pass: 'root',
    namespace: 'novacortex',
    database: 'main',
  };
  const service = new MemoryService({
    surrealdb: connection,
    vectorStore: { kind: 'surreal' },
    embedding: options.embedding ?? {
      provider: 'local-onnx',
      dataDir: options.dataDir,
      useEnvFallback: false,
    },
  });
  // Closed until a license says otherwise.
  let quota = UNREGISTERED_QUOTA;
  service.setNamespaceQuota(quota);
  await service.connect();

  let handle;
  try {
    handle = await acquireSurrealHandle(connection);
  } catch (error) {
    await service.disconnect().catch(() => {});
    throw error;
  }
  const db = handle.db as unknown as BucketDatabase;
  const buckets = new BucketService(db);
  try {
    await buckets.init();
  } catch (error) {
    await handle.release().catch(() => {});
    await service.disconnect().catch(() => {});
    throw error;
  }

  const pending = new Set<Promise<unknown>>();
  let closed: Promise<void> | undefined;

  return {
    service,
    buckets,
    jobs: new InMemoryJobSink(),
    events: options.events ?? NO_EVENTS,
    quota() {
      const next = licenseQuota(options.license);
      if (next.limit !== quota.limit || next.tier !== quota.tier) {
        quota = { limit: next.limit, tier: next.tier };
        service.setNamespaceQuota(quota);
      }
      return quota;
    },
    async relationEnds(relationId) {
      const result = await db.query<[Array<{ fromNamespace?: unknown; toNamespace?: unknown }>]>(
        'SELECT fromNamespace, toNamespace FROM memory_relations WHERE relationId = $relationId LIMIT 1',
        { relationId },
      );
      const row = result[0]?.[0];
      if (!row) return null;
      // A row without both namespaces is treated as foreign by the caller.
      return {
        fromNamespace: typeof row.fromNamespace === 'string' ? row.fromNamespace : '',
        toNamespace: typeof row.toNamespace === 'string' ? row.toNamespace : '',
      };
    },
    background(work) {
      const tracked = work.catch(() => {}).finally(() => {
        pending.delete(tracked);
      });
      pending.add(tracked);
    },
    close() {
      if (!closed) {
        closed = (async () => {
          // Background work gets a moment to finish. What is left fails on the closed connection.
          let timer: NodeJS.Timeout | undefined;
          await Promise.race([
            Promise.allSettled([...pending]),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, CLOSE_WAIT_MS);
            }),
          ]);
          clearTimeout(timer);
          await handle.release().catch(() => {});
          await service.disconnect().catch(() => {});
        })();
      }
      return closed;
    },
  };
}
