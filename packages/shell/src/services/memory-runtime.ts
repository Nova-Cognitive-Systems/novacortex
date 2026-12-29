/**
 * The one memory service of a shell process and what the REST routes need
 * next to it. Everything works on the shared connection of the data directory.
 */
import {
  InMemoryJobSink,
  LocalRerankProvider,
  MemoryService,
  acquireSurrealHandle,
  embeddedSurrealUrl,
  type EmbeddingServiceConfig,
  type JobSink,
  type NamespaceQuota,
  type RerankSelection,
} from '@novacortex/core';
import { SessionService } from '../sessions/session-context.js';
import { SessionStore, type SessionStoreOptions } from '../sessions/session-store.js';
import { BucketService, type BucketDatabase } from './buckets.js';
import { WebhookService, type WebhookEvent, setWebhookService } from './webhooks.js';

/** Applies when no license is active or the license cannot be read. */
export const UNREGISTERED_QUOTA: NamespaceQuota = { limit: 3, tier: 'unregistered' };

export type MemoryEventName = 'memory.created' | 'memory.updated' | 'memory.deleted';

/** Receives memory events. Wired to {@link WebhookService} when webhooks are enabled. */
export interface MemoryEvents {
  emit(event: MemoryEventName, payload: unknown): void;
}

export interface RelationEnds {
  fromNamespace: string;
  toNamespace: string;
}

export interface MemoryRuntime {
  readonly service: MemoryService;
  readonly db: BucketDatabase;
  readonly buckets: BucketService;
  readonly sessions: SessionService;
  readonly webhooks: WebhookService;
  readonly jobs: JobSink;
  readonly events: MemoryEvents;
  quota(): NamespaceQuota;
  relationEnds(relationId: string): Promise<RelationEnds | null>;
  background(work: Promise<unknown>): void;
  close(): Promise<void>;
}

export interface MemoryRuntimeOptions {
  dataDir: string;
  embedding?: EmbeddingServiceConfig;
  /** Reranker of the text search. Without it there is none, whatever the process environment holds. */
  rerank?: RerankSelection;
  events?: MemoryEvents;
  license?: QuotaSource;
  session?: SessionStoreOptions;
}

export interface QuotaSource {
  getCurrentTier(): { valid: boolean; tier: string; maxNamespaces: number };
}

const CLOSE_WAIT_MS = 2_000;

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
    rerank: options.rerank ?? { provider: 'off' },
  });
  let quota = UNREGISTERED_QUOTA;
  service.setNamespaceQuota(quota);
  await service.connect();
  // The files of the local reranker are checked, and loaded when they are
  // missing, next to the start. Until then a search keeps its fused order.
  const reranker = service.getRerankProvider();
  if (reranker instanceof LocalRerankProvider) void reranker.prepare();

  let handle;
  try {
    handle = await acquireSurrealHandle(connection);
  } catch (error) {
    await service.disconnect().catch(() => {});
    throw error;
  }
  const db = handle.db as unknown as BucketDatabase;
  const buckets = new BucketService(db);
  const sessionStore = new SessionStore(db, options.session ?? {});
  const sessions = new SessionService(service, sessionStore);
  const webhooks = new WebhookService(db);
  setWebhookService(webhooks);
  try {
    await buckets.init();
    await sessionStore.init((session) => sessions.onSessionExpired(session));
    await webhooks.connect(connection);
  } catch (error) {
    await handle.release().catch(() => {});
    await service.disconnect().catch(() => {});
    throw error;
  }

  const webhookMemoryEvents: MemoryEvents = {
    emit(event: MemoryEventName, payload: unknown) {
      void webhooks.emit(event as WebhookEvent, payload);
    },
  };
  const events = options.events ?? webhookMemoryEvents;

  const pending = new Set<Promise<unknown>>();
  let closed: Promise<void> | undefined;

  return {
    service,
    db,
    buckets,
    sessions,
    webhooks,
    jobs: new InMemoryJobSink(),
    events,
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
          let timer: NodeJS.Timeout | undefined;
          await Promise.race([
            Promise.allSettled([...pending]),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, CLOSE_WAIT_MS);
            }),
          ]);
          clearTimeout(timer);
          sessionStore.close();
          await handle.release().catch(() => {});
          await service.disconnect().catch(() => {});
        })();
      }
      return closed;
    },
  };
}