import type {
  Memory,
  MemoryId,
  MemoryRelation,
  RelationType,
  CreateMemoryInput,
  MemoryUpdateResult,
  UpdateMemoryInput,
  SearchOptions,
  VectorSearchOptions,
  SearchResult,
  PortableMemory,
  PortableMemoryFormat,
  PMFMemoryEntry,
  PMFRelationEntry,
  PMFGraphMetadata,
} from '../types/memory.js';
import { SurrealDBAdapter, type SurrealDBConfig } from '../adapters/surrealdb.js';
import { VectorDimensionError, type JobSink, type MemoryVectorIndex } from '../adapters/vector-store.js';
import { SurrealMemoryIndex } from '../adapters/vector-surreal.js';
import { ConnectionManager, ConnectionState } from '../lib/connection-manager.js';
import { EmbeddingService, type EmbeddingServiceConfig } from './embedding-service.js';
import { RerankService, type RerankServiceConfig } from './rerank-service.js';
import { LocalRerankProvider, type LocalRerankOptions } from './recall/rerank-local.js';
import {
  rerankCandidates,
  rerankEnabled,
  rerankPoolSize,
  rerankSkipTrace,
  type RerankProvider,
} from './recall/rerank-stage.js';
import { linkedResults, planRelationExpansion, relationExpansionCount } from './recall/relation-expansion.js';
import { inTemporalWindow, parseTemporalQuery } from '../lib/temporal-parse.js';
import { createHash } from 'crypto';
import { MemoryType } from '../types/memory.js';

/** Selects the SurrealDB vector store: vectors and full-text index live next to the memories. */
export interface SurrealVectorStoreSelection {
  kind: 'surreal';
  /** Vector dimension as reported by the embedding probe. Never read from the environment. */
  dimension?: number;
  /** Receives the reindex job of a dimension change. */
  jobs?: JobSink;
}

export interface MemoryServiceConfig {
  surrealdb: SurrealDBConfig;
  /**
   * Settings of the vector store. The store lives in the same SurrealDB as
   * the memories; without this field it runs with its defaults.
   */
  vectorStore?: SurrealVectorStoreSelection;
  /** Maximum reconnection attempts (default: 10) */
  maxReconnectAttempts?: number;
  /** Health check interval in ms (default: 30000) */
  healthCheckIntervalMs?: number;
  /**
   * Optional embedding config. When provided (with an API key), text search via
   * `searchByText` will embed the query and run a true semantic vector search,
   * transparently falling back to substring search when embeddings are disabled.
   */
  embedding?: EmbeddingServiceConfig;
  /**
   * Optional reranker of the text search. When one is enabled, text-query
   * searches fetch a candidate pool and rerank it before the cut to the page.
   */
  rerank?: RerankSelection;
}

/**
 * The reranker of a service:
 * - the settings of a cross-encoder rerank endpoint (TEI-compatible /rerank);
 *   fields that are not set fall back to the process environment,
 * - `provider: 'http'` with the same settings,
 * - `provider: 'local'` with the options of the cross-encoder in this process,
 * - `provider: 'off'`: no reranker, whatever the process environment holds,
 * - or a provider of the caller.
 */
export type RerankSelection =
  | RerankServiceConfig
  | ({ provider: 'http' } & RerankServiceConfig)
  | ({ provider: 'local' } & LocalRerankOptions)
  | { provider: 'off' }
  | { provider: RerankProvider };

const RERANK_OFF: RerankProvider = {
  name: 'off',
  isEnabled: () => false,
  rerank: async () => null,
};

export interface ServiceHealth {
  connected: boolean;
  surrealdb: ConnectionState;
  /** State of the vector index. */
  vectorStore: ConnectionState;
  lastHealthCheck: Date | null;
}

export interface NamespaceQuota {
  limit: number;
  tier: string;
}

/** Thrown when creating a namespace would pass the active tier limit. */
export class NamespaceLimitError extends Error {
  readonly code = 'NAMESPACE_LIMIT_REACHED';
  readonly statusCode = 403;
  readonly limit: number;
  readonly current: number;
  readonly tier: string;

  constructor(limit: number, current: number, tier: string) {
    super(`Namespace limit reached (max ${limit} for ${tier} tier)`);
    this.name = 'NamespaceLimitError';
    this.limit = limit;
    this.current = current;
    this.tier = tier;
  }
}

export class MemoryService {
  private surrealdb: SurrealDBAdapter;
  private namespaceQuota: NamespaceQuota | null = null;
  private namespaceGate: Promise<void> = Promise.resolve();
  private persistedNamespaces = new Set<string>();
  private inFlightNamespaces = new Map<string, number>();
  private readonly vectorIndex: MemoryVectorIndex;
  private connected = false;
  private surrealdbManager: ConnectionManager;
  private vectorManager: ConnectionManager;
  private lastHealthCheck: Date | null = null;
  private embeddingService: EmbeddingService;
  private rerankService: RerankService;
  private rerankProvider: RerankProvider;
  private localRerank: LocalRerankProvider | undefined;

  constructor(config: MemoryServiceConfig) {
    this.surrealdb = new SurrealDBAdapter(config.surrealdb);
    const selection: SurrealVectorStoreSelection = config.vectorStore ?? { kind: 'surreal' };
    this.vectorIndex = new SurrealMemoryIndex({
      connection: config.surrealdb,
      ...(selection.dimension !== undefined ? { dimension: selection.dimension } : {}),
      ...(selection.jobs ? { jobs: selection.jobs } : {}),
    });
    const vectorName = 'vector-store';
    const vectorLabel = 'Vector store';
    this.embeddingService = new EmbeddingService(config.embedding ?? {});
    const rerank = config.rerank ?? {};
    const selected = 'provider' in rerank ? rerank.provider : undefined;
    if (selected === undefined || selected === 'http') {
      const { provider: _provider, ...settings } = rerank as { provider?: 'http' } & RerankServiceConfig;
      this.rerankService = new RerankService(settings);
      this.rerankProvider = this.rerankService;
    } else {
      this.rerankService = new RerankService({});
      if (selected === 'off') {
        this.rerankProvider = RERANK_OFF;
      } else if (selected === 'local') {
        const { provider: _provider, ...options } = rerank as { provider: 'local' } & LocalRerankOptions;
        this.localRerank = new LocalRerankProvider(options);
        this.rerankProvider = this.localRerank;
      } else {
        this.rerankProvider = selected;
      }
    }

    // Setup connection manager for SurrealDB
    this.surrealdbManager = new ConnectionManager(
      {
        name: 'surrealdb',
        maxReconnectAttempts: config.maxReconnectAttempts ?? 10,
        healthCheckIntervalMs: config.healthCheckIntervalMs ?? 30000,
      },
      {
        onConnected: () => console.log('[MemoryService] SurrealDB connected'),
        onDisconnected: () => console.log('[MemoryService] SurrealDB disconnected'),
        onReconnecting: (attempt, max) =>
          console.log(`[MemoryService] SurrealDB reconnecting (${attempt}/${max})`),
        onReconnectFailed: () =>
          console.error('[MemoryService] SurrealDB reconnection failed'),
      },
      {
        connect: () => this.surrealdb.connect(),
        disconnect: () => this.surrealdb.disconnect(),
        healthCheck: async () => {
          try {
            await this.surrealdb.countMemories();
            return true;
          } catch {
            return false;
          }
        },
      }
    );

    // Setup connection manager for the vector index
    this.vectorManager = new ConnectionManager(
      {
        name: vectorName,
        maxReconnectAttempts: config.maxReconnectAttempts ?? 10,
        healthCheckIntervalMs: config.healthCheckIntervalMs ?? 30000,
      },
      {
        onConnected: () => console.log(`[MemoryService] ${vectorLabel} connected`),
        onDisconnected: () => console.log(`[MemoryService] ${vectorLabel} disconnected`),
        onReconnecting: (attempt, max) =>
          console.log(`[MemoryService] ${vectorLabel} reconnecting (${attempt}/${max})`),
        onReconnectFailed: () =>
          console.error(`[MemoryService] ${vectorLabel} reconnection failed`),
      },
      {
        connect: () => this.vectorIndex.initialize(),
        // The index gives its connection back.
        disconnect: async () => { await this.vectorIndex.close?.(); },
        healthCheck: async () => {
          try {
            await this.vectorIndex.getCollectionInfo();
            return true;
          } catch {
            return false;
          }
        },
      }
    );
  }

  /**
   * Get health status of the service and its connections
   */
  getHealth(): ServiceHealth {
    return {
      connected: this.connected,
      surrealdb: this.surrealdbManager.getState(),
      vectorStore: this.vectorManager.getState(),
      lastHealthCheck: this.lastHealthCheck,
    };
  }

  /**
   * Check if the service is healthy
   */
  async isHealthy(): Promise<boolean> {
    try {
      const [surrealOk, vectorOk] = await Promise.all([
        this.surrealdb.countMemories().then(() => true).catch(() => false),
        Promise.resolve().then(() => this.vectorIndex.getCollectionInfo()).then(() => true).catch(() => false),
      ]);
      this.lastHealthCheck = new Date();
      return surrealOk && vectorOk;
    } catch {
      return false;
    }
  }

  async connect(): Promise<void> {
    if (this.connected) return;

    const results = await Promise.allSettled([
      this.surrealdbManager.connect(),
      this.vectorManager.connect(),
    ]);

    // Check for connection failures
    const failures = results.filter((r) => r.status === 'rejected');
    if (failures.length > 0) {
      const errors = failures.map((f) => (f as PromiseRejectedResult).reason);
      throw new Error(`Failed to connect to databases: ${errors.map(e => e.message).join(', ')}`);
    }

    this.connected = true;
  }

  async disconnect(): Promise<void> {
    await this.localRerank?.close();
    if (this.connected) {
      await Promise.allSettled([
        this.surrealdbManager.disconnect(),
        this.vectorManager.disconnect(),
      ]);
      this.connected = false;
    }
  }

  /**
   * Ensure connection is established before operations
   */
  private async ensureConnected(): Promise<void> {
    if (!this.connected) {
      await this.connect();
    }

    // Check if connections are still healthy
    if (!this.surrealdbManager.isConnected()) {
      await this.surrealdbManager.connect();
    }
    if (!this.vectorManager.isConnected()) {
      await this.vectorManager.connect();
    }
  }

  /** Active tier limit. `null` leaves creation unlimited, which the ported core tests rely on. */
  setNamespaceQuota(quota: NamespaceQuota | null): void {
    this.namespaceQuota = quota;
    this.persistedNamespaces.clear();
  }

  /**
   * Refuses a namespace that is not already stored once the quota is full.
   * An existing namespace, including `default`, does not count as a new one.
   */
  async ensureNamespaceWithinLimit(namespace: string): Promise<void> {
    const held = await this.holdNamespace(namespace);
    if (held) await this.releaseNamespace(namespace, false);
  }

  private occupiedNamespaceCount(): number {
    const names = new Set(this.persistedNamespaces);
    for (const name of this.inFlightNamespaces.keys()) names.add(name);
    return names.size;
  }

  /**
   * Reserves a new namespace under the gate. Known namespaces skip the gate.
   * The gate covers only this check, never embedding or the write.
   * The caller releases the reservation after the write or import finishes.
   */
  private async holdNamespace(namespace: string): Promise<boolean> {
    const quota = this.namespaceQuota;
    if (!quota) return false;
    // Known or already in-flight names are counted synchronously, without the gate.
    if (this.persistedNamespaces.has(namespace) || (this.inFlightNamespaces.get(namespace) ?? 0) > 0) {
      this.inFlightNamespaces.set(namespace, (this.inFlightNamespaces.get(namespace) ?? 0) + 1);
      return true;
    }
    return this.withNamespaceGate(async () => {
      await this.ensureConnected();
      // Union, never replace: a list that lags a finished write must not drop a slot.
      for (const name of await this.surrealdb.listNamespaces()) this.persistedNamespaces.add(name);
      const flying = this.inFlightNamespaces.get(namespace) ?? 0;
      if (this.persistedNamespaces.has(namespace) || flying > 0) {
        this.inFlightNamespaces.set(namespace, flying + 1);
        return true;
      }
      if (this.occupiedNamespaceCount() >= quota.limit) {
        throw new NamespaceLimitError(quota.limit, this.occupiedNamespaceCount(), quota.tier);
      }
      this.inFlightNamespaces.set(namespace, 1);
      return true;
    });
  }

  /**
   * Reserves every namespace in one pass of the gate, or none of them, and
   * runs `work` with the reservations held. An import uses this so that a
   * concurrent writer cannot take a slot between its first and last namespace.
   */
  async withNamespacesHeld<T>(namespaces: Iterable<string>, work: () => Promise<T>): Promise<T> {
    const names = [...new Set(namespaces)];
    const quota = this.namespaceQuota;
    if (!quota || names.length === 0) return work();
    const flying = (name: string): number => this.inFlightNamespaces.get(name) ?? 0;
    await this.withNamespaceGate(async () => {
      await this.ensureConnected();
      for (const name of await this.surrealdb.listNamespaces()) this.persistedNamespaces.add(name);
      const added = names.filter((name) => !this.persistedNamespaces.has(name) && flying(name) === 0);
      if (added.length > 0 && this.occupiedNamespaceCount() + added.length > quota.limit) {
        throw new NamespaceLimitError(quota.limit, this.occupiedNamespaceCount(), quota.tier);
      }
      for (const name of names) this.inFlightNamespaces.set(name, flying(name) + 1);
    });
    try {
      return await work();
    } finally {
      for (const name of names) await this.releaseNamespace(name, false);
    }
  }

  /** Drops the slot only when no hold remains and the store has no memory in that namespace. */
  private async releaseNamespace(namespace: string, stored: boolean): Promise<void> {
    await this.withNamespaceGate(async () => {
      const flying = this.inFlightNamespaces.get(namespace) ?? 0;
      if (flying > 1) {
        this.inFlightNamespaces.set(namespace, flying - 1);
        return;
      }
      this.inFlightNamespaces.delete(namespace);
      if (stored) {
        this.persistedNamespaces.add(namespace);
        return;
      }
      if ((await this.surrealdb.countMemories(namespace)) > 0) this.persistedNamespaces.add(namespace);
      else this.persistedNamespaces.delete(namespace);
    });
  }

  /** REST registration. Creates the namespace only when the quota allows it. */
  async registerNamespace(name: string): Promise<void> {
    const held = await this.holdNamespace(name);
    let stored = false;
    try {
      const existing = await this.surrealdb.listNamespaces();
      if (existing.includes(name)) return;
      await this.createMemory({
        content: `Namespace: ${name}`,
        memoryType: MemoryType.SEMANTIC,
        namespace: name,
        tags: ['_namespace_meta'],
        salience: 10,
      });
      stored = true;
    } finally {
      if (held) await this.releaseNamespace(name, stored);
    }
  }

  /** One admission at a time, so parallel creates cannot all pass the limit check. */
  private async withNamespaceGate<T>(work: () => Promise<T>): Promise<T> {
    let release = (): void => {};
    const previous = this.namespaceGate;
    this.namespaceGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }

  async createMemory(input: CreateMemoryInput): Promise<Memory> {
    await this.ensureConnected();
    const namespace = input.namespace || 'default';
    const held = await this.holdNamespace(namespace);
    let stored = false;
    try {
      const memory = await this.createMemoryAdmitted(input);
      this.persistedNamespaces.add(namespace);
      stored = true;
      return memory;
    } finally {
      if (held) await this.releaseNamespace(namespace, stored);
    }
  }

  private async createMemoryAdmitted(input: CreateMemoryInput): Promise<Memory> {

    const supplied = input.embedding;
    const dimension = await this.vectorDimension();
    const mismatch = !!(
      supplied && supplied.length > 0 && dimension !== undefined && supplied.length !== dimension
    );
    // A vector from another model is refused before a row exists.
    if (mismatch) throw new VectorDimensionError(dimension!, supplied!.length);

    // A caller-supplied vector of the store dimension wins. Otherwise the
    // configured embedder fills one, so every write path stores a vector
    // without the route doing it.
    let embedding = supplied;
    if ((!embedding || embedding.length === 0) && this.embeddingService.isEnabled()) {
      const vector = await this.embeddingService.embed(input.content, 'passage');
      if (vector && vector.length > 0) embedding = vector;
    }

    const memory = await this.surrealdb.create(
      embedding && embedding.length > 0 ? { ...input, embedding } : { ...input, embedding: undefined },
    );
    const stored: Memory = embedding && embedding.length > 0 ? { ...memory, embedding } : memory;
    if (stored.embedding && stored.embedding.length > 0) {
      await this.vectorIndex.upsert(stored);
    }
    return stored;
  }

  private async vectorDimension(): Promise<number | undefined> {
    if (this.vectorIndex instanceof SurrealMemoryIndex) return this.vectorIndex.store.dimension();
    return undefined;
  }

  /** Exact-duplicate lookup by content (SHA-256 hash, per namespace). */
  async findByContent(content: string, namespace: string): Promise<Memory | null> {
    await this.ensureConnected();
    const hash = createHash('sha256').update(content).digest('hex');
    return this.surrealdb.findByHash(hash, namespace);
  }

  async getMemory(id: MemoryId, includeRelations = false): Promise<Memory | null> {
    await this.ensureConnected();

    const memory = await this.surrealdb.findById(id);
    if (!memory) return null;

    if (includeRelations) {
      return this.surrealdb.loadRelations(memory);
    }

    return memory;
  }

  /**
   * Ids of one namespace that end with `suffix`. A caller that shows short
   * ids resolves them with this; two hits mean the suffix is ambiguous.
   */
  async findMemoryIdsBySuffix(namespace: string, suffix: string, limit = 2): Promise<string[]> {
    await this.ensureConnected();
    return this.surrealdb.findIdsBySuffix(namespace, suffix, limit);
  }

  /**
   * Whether the vector index holds an embedding for a memory.
   */
  async hasEmbedding(id: MemoryId): Promise<boolean> {
    await this.ensureConnected();
    return this.vectorIndex.pointExists(id);
  }

  async storeEmbedding(id: MemoryId, embedding: number[]): Promise<boolean> {
    await this.ensureConnected();
    const memory = await this.surrealdb.findById(id);
    if (!memory) return false;

    const memoryWithEmbedding: Memory = { ...memory, embedding };
    await this.vectorIndex.upsert(memoryWithEmbedding);
    return true;
  }

  async updateMemory(id: MemoryId, input: UpdateMemoryInput): Promise<MemoryUpdateResult | null> {
    await this.ensureConnected();

    // Only a content change re-embeds. Any other update must leave the index
    // vector alone: copying the row vector back would restore a stale one.
    let nextEmbedding: number[] | undefined;
    let embedFailed = false;
    if (input.content !== undefined && this.embeddingService.isEnabled()) {
      const vector = await this.embeddingService.embed(input.content, 'passage');
      if (vector && vector.length > 0) nextEmbedding = vector;
      else embedFailed = true;
    }

    const updated = await this.surrealdb.update(id, input);
    if (!updated) return null;

    let reEmbedded = false;
    if (nextEmbedding) {
      await this.surrealdb.writeEmbedding(id, nextEmbedding);
      reEmbedded = await this.storeEmbedding(id, nextEmbedding);
    } else if (embedFailed) {
      await this.surrealdb.writeEmbedding(id, null);
      await this.vectorIndex.delete(id).catch(() => {});
    } else {
      // Tags, salience, text and invalidation move with the row. The vector
      // stays: refresh does not read the row vector back into the index.
      await this.vectorIndex.refresh(updated).catch(() => {});
    }

    return { ...updated, ...(nextEmbedding ? { embedding: nextEmbedding } : {}), reEmbedded };
  }

  /**
   * Walk the supersedes chain from a memory to its CURRENT tip: if this fact
   * was superseded (possibly repeatedly), return the newest version, plus the
   * chain walked. Deterministic, zero LLM. Cycle-safe.
   */
  async getCurrentFact(id: MemoryId): Promise<{
    current: Memory;
    superseded: boolean;
    chain: Memory[];
  } | null> {
    await this.ensureConnected();

    const start = await this.surrealdb.findById(id);
    if (!start) return null;

    const chain: Memory[] = [start];
    const visited = new Set<string>([`${id.namespace}:${id.id}`]);
    let current = start;

    for (let hops = 0; hops < 50; hops++) {
      const relations = await this.surrealdb.findRelations(current.id);
      // Incoming supersedes edge: fromMemory is the successor of current.
      const successors = relations.filter(
        (r) =>
          r.relationType === ('supersedes' as RelationType) &&
          r.toMemory.id === current.id.id &&
          r.toMemory.namespace === current.id.namespace
      );
      if (successors.length === 0) break;

      // Multiple successors (rare): follow the newest edge.
      const next = successors.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]!;
      const key = `${next.fromMemory.namespace}:${next.fromMemory.id}`;
      if (visited.has(key)) break; // cycle guard
      visited.add(key);

      const nextMemory = await this.surrealdb.findById(next.fromMemory);
      if (!nextMemory) break;
      chain.push(nextMemory);
      current = nextMemory;
    }

    return { current, superseded: chain.length > 1, chain };
  }

  async deleteMemory(id: MemoryId): Promise<boolean> {
    await this.ensureConnected();

    // Delete the record and its vector tolerantly — a failed vector delete must not throw
    // (it would otherwise leave the caller thinking the delete failed); we report
    // the SurrealDB result and log a possible orphan vector for later reconcile.
    const [surreal, vector] = await Promise.allSettled([
      this.surrealdb.delete(id),
      this.vectorIndex.delete(id),
    ]);
    if (vector.status === 'rejected') {
      console.warn(
        `[MemoryService] Vector delete failed for ${id.namespace}:${id.id} (orphan vector may remain):`,
        vector.reason
      );
    }
    const deleted = surreal.status === 'fulfilled' ? surreal.value : false;
    // Without a limit there is no slot to free, and a table scan would grow with the store.
    if (!this.namespaceQuota) return deleted;
    const namespace = id.namespace;
    await this.withNamespaceGate(async () => {
      // A write still in flight keeps the slot. Only this namespace is rechecked.
      if ((this.inFlightNamespaces.get(namespace) ?? 0) > 0) return;
      if ((await this.surrealdb.countMemories(namespace)) > 0) this.persistedNamespaces.add(namespace);
      else this.persistedNamespaces.delete(namespace);
    });
    return deleted;
  }

  async searchMemories(options: SearchOptions): Promise<Memory[]> {
    await this.ensureConnected();
    return this.surrealdb.search(options);
  }

  /**
   * One keyset page of memories, ordered by id. Pass the last id as `afterId`
   * to read the next page. Salience and vector writes do not move the cursor.
   */
  async listMemoriesById(options: {
    namespace?: string;
    afterId?: string;
    limit?: number;
    includeInvalidated?: boolean;
  } = {}): Promise<Memory[]> {
    await this.ensureConnected();
    return this.surrealdb.listByMemoryId({
      namespace: options.namespace,
      afterMemoryId: options.afterId,
      limit: options.limit ?? 1000,
      includeInvalidated: options.includeInvalidated,
    });
  }

  /** Total number of memories matching the filters (ignoring limit/offset). */
  async countMemories(options: SearchOptions = {}): Promise<number> {
    await this.ensureConnected();
    return this.surrealdb.countSearch(options);
  }

  /**
   * Page through ALL memories of a namespace, so exports are never silently
   * capped (the previous single `limit: 100000` query dropped excess rows while
   * still passing integrity). The cursor is the immutable memory id: a decay
   * run, an update, an insert or a delete between two pages cannot make the
   * export skip or repeat a record. Ordered by memory id, ascending.
   */
  private async fetchAllForExport(
    options: Pick<SearchOptions, 'createdAfter' | 'includeRelations'> & { namespace: string },
  ): Promise<Memory[]> {
    const PAGE = 1000;
    const out: Memory[] = [];
    let afterMemoryId: string | undefined;
    for (;;) {
      // Exports must NEVER drop history: include invalidated (superseded)
      // memories regardless of the read-path default.
      const batch = await this.surrealdb.listByMemoryId({
        ...options,
        includeInvalidated: true,
        limit: PAGE,
        afterMemoryId,
      });
      out.push(...batch);
      if (batch.length < PAGE) return out;
      afterMemoryId = batch[batch.length - 1]!.id.id;
    }
  }

  /**
   * Differential export: memories created at/after `since` (for incremental
   * backups). The `since` filter is pushed down to the store; results newest-first.
   */
  async exportNamespaceDiff(
    namespace: string,
    since: Date
  ): Promise<{ namespace: string; since: string; count: number; memories: Memory[] }> {
    await this.ensureConnected();
    const all = await this.fetchAllForExport({ namespace, createdAfter: since });
    const memories = all.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return { namespace, since: since.toISOString(), count: memories.length, memories };
  }

  /** The shared embedding service (used to embed both stored memories and queries). */
  getEmbeddingService(): EmbeddingService {
    return this.embeddingService;
  }

  /**
   * Remove orphaned vectors that have no backing SurrealDB memory
   * (drift from failed deletes). Read-time search already filters these out;
   * this reclaims storage. Returns how many points were checked and removed.
   */
  async reconcileVectors(maxPoints = 5000): Promise<{ checked: number; orphansRemoved: number }> {
    await this.ensureConnected();
    const points = await this.vectorIndex.scrollAll(maxPoints);
    const candidates = points.filter((p) => p.memoryId && p.namespace);

    // Resolve existence in chunks to avoid one huge SurrealDB query.
    const existingKeys = new Set<string>();
    const CHUNK = 200;
    for (let i = 0; i < candidates.length; i += CHUNK) {
      const ids = candidates.slice(i, i + CHUNK).map((p) => ({ id: p.memoryId, namespace: p.namespace }));
      const existing = await this.surrealdb.findByIds(ids);
      for (const m of existing) existingKeys.add(`${m.id.namespace}:${m.id.id}`);
    }

    const orphans = candidates
      .filter((p) => !existingKeys.has(`${p.namespace}:${p.memoryId}`))
      .map((p) => p.pointId);

    // Delete orphans in batches.
    for (let i = 0; i < orphans.length; i += CHUNK) {
      await this.vectorIndex.deletePoints(orphans.slice(i, i + CHUNK));
    }
    return { checked: points.length, orphansRemoved: orphans.length };
  }

  /**
   * Text search — the headline retrieval path used by REST/MCP/CLI/SDKs.
   * With embeddings configured it runs HYBRID retrieval (dense semantic +
   * sparse BM25-style lexical, fused server-side with RRF) when the collection
   * supports it, plain semantic vector search otherwise, and transparently
   * falls back to substring search when embeddings are disabled.
   *
   * With an enabled rerank provider, on the first page, the steps run in this
   * order: candidate pool, candidate steps (load, time windows, graph boost,
   * recency blend, resolution to the current version), rerank, cut to `limit`,
   * neighbour turns, linked memories (`expandRelations`), relations. Without
   * one the search is not changed.
   *
   * The returned `mode` tells callers which path was taken.
   */
  async searchByText(
    query: string,
    options: Omit<VectorSearchOptions, 'vector'> = {}
  ): Promise<{ results: SearchResult[]; mode: 'hybrid' | 'semantic' | 'text' }> {
    await this.ensureConnected();

    let effOptions: Omit<VectorSearchOptions, 'vector'> = { ...options };
    let effQuery = query;

    // Deterministic temporal normalization (opt-in hard filter): "last week",
    // "3 days ago" → createdAfter filter. Explicit temporal options always
    // win. The reference instant is configurable for replayed history.
    const temporalReference = options.temporalReference ?? new Date();
    const parsedTemporal = parseTemporalQuery(query, temporalReference);
    if (options.parseTemporal && !options.createdAfter && !options.asOf) {
      if (parsedTemporal.createdAfter) {
        effOptions = {
          ...effOptions,
          createdAfter: parsedTemporal.createdAfter,
          ...(parsedTemporal.createdBefore ? { createdBefore: parsedTemporal.createdBefore } : {}),
        };
        effQuery = parsedTemporal.cleaned;
      }
    }

    // Soft temporal boost (default on): keep the original query, append the
    // resolved dates, and remember the window for a score boost after ranking.
    // Candidates outside the window stay eligible. Date tokens are appended
    // only on the embedded path: the substring fallback matches the query as
    // one string, and a date the memory does not contain would hide every hit.
    const wantTemporalBoost = options.temporalBoost !== false && !options.asOf;
    const dateTokens = parsedTemporal.dateTokens ?? [];
    if (wantTemporalBoost && parsedTemporal.createdAfter && !effOptions.createdAfter) {
      if (dateTokens.length > 0 && this.embeddingService.isEnabled()) {
        effQuery = `${effQuery} ${dateTokens.join(' ')}`.trim();
      }
      effOptions = {
        ...effOptions,
        temporalWindow: {
          createdAfter: parsedTemporal.createdAfter,
          ...(parsedTemporal.createdBefore ? { createdBefore: parsedTemporal.createdBefore } : {}),
        },
      };
    } else if (
      wantTemporalBoost &&
      parsedTemporal.createdAfter &&
      dateTokens.length > 0 &&
      this.embeddingService.isEnabled()
    ) {
      // Hard filter already applied: still expand the query with the dates.
      effQuery = `${effQuery} ${dateTokens.join(' ')}`.trim();
    }

    if (this.embeddingService.isEnabled() && effQuery.trim().length > 0) {
      const vector = await this.embeddingService.embed(effQuery);
      if (vector) {
        const baseLimit = effOptions.limit ?? 10;
        // Reranking needs a candidate pool beyond the final page; only
        // meaningful on the first page.
        const provider = this.rerankProvider;
        const wantRerank =
          effOptions.rerank !== false &&
          (effOptions.offset ?? 0) === 0 &&
          rerankEnabled(provider);
        const searchOptions: VectorSearchOptions = {
          ...effOptions,
          vector,
          ...(wantRerank ? { limit: rerankPoolSize(baseLimit, effOptions.rerankPool) } : {}),
        };

        const window = this.prepareSearchWindow(searchOptions);
        const { results: raw, hybrid } = await this.vectorIndex.hybridSearch(effQuery, window.qOptions);
        let results: SearchResult[];
        if (wantRerank) {
          const candidates = await this.rankCandidates(raw, searchOptions, window);
          const reranked = await rerankCandidates(provider, effQuery, candidates, !!effOptions.explain);
          const boosted = this.applyTemporalBoost(reranked.results, searchOptions);
          // Neighbour turns, linked memories and relations belong to the page,
          // not to the pool. `searchOptions.limit` is the pool size here.
          results = await this.expandPage(boosted.slice(0, baseLimit), searchOptions);
          if (reranked.skipped && effOptions.explain) {
            const line = rerankSkipTrace(provider.name, reranked.skipped);
            for (const r of results) {
              // A linked memory was not a candidate of the rerank.
              if (!r.via) r.trace = [...(r.trace ?? []), line];
            }
          }
        } else {
          results = await this.finalizeVectorResults(raw, searchOptions, window);
        }
        if (effOptions.explain) {
          const modeLabel = hybrid ? 'hybrid (dense + BM25, RRF fusion)' : 'semantic (dense vectors)';
          for (const r of results) {
            // A linked memory was reached over a relation, not retrieved by the index.
            if (!r.via) r.trace?.unshift(`retrieved via ${modeLabel}`);
          }
        }
        return { results, mode: hybrid ? 'hybrid' : 'semantic' };
      }
    }

    // Fallback: substring search via SurrealDB.
    const memories = await this.surrealdb.search({ ...effOptions, query: effQuery });
    return { results: memories.map((memory) => ({ memory })), mode: 'text' };
  }

  async vectorSearch(options: VectorSearchOptions): Promise<SearchResult[]> {
    await this.ensureConnected();
    const window = this.prepareSearchWindow(options);
    const vectorResults = await this.vectorIndex.search(window.qOptions);
    return this.finalizeVectorResults(vectorResults, options, window);
  }

  /**
   * Over-fetch a candidate pool from offset 0 whenever ranking/filtering
   * happens after enrichment (recency re-ranking, asOf/createdAfter windows,
   * graph boost — none of which the index can apply); otherwise let the index
   * apply limit/offset directly.
   */
  private prepareSearchWindow(options: VectorSearchOptions): {
    qOptions: VectorSearchOptions;
    postProcess: boolean;
    recencyWeight: number;
    limit: number;
    offset: number;
  } {
    const recencyWeight =
      options.recencyWeight && options.recencyWeight > 0 ? Math.min(1, options.recencyWeight) : 0;
    const limit = options.limit ?? 10;
    const offset = options.offset ?? 0;
    const postProcess =
      recencyWeight > 0 ||
      !!options.asOf ||
      !!options.createdAfter ||
      !!options.createdBefore ||
      !!options.temporalWindow ||
      !!options.graphBoost;
    const qOptions: VectorSearchOptions = postProcess
      ? { ...options, offset: 0, limit: Math.max((offset + limit) * 4, 20) }
      : options;
    return { qOptions, postProcess, recencyWeight, limit, offset };
  }

  /** Candidate steps, then neighbour turns, linked memories and relations of what they return. */
  private async finalizeVectorResults(
    vectorResults: SearchResult[],
    options: VectorSearchOptions,
    window: { postProcess: boolean; recencyWeight: number; limit: number; offset: number }
  ): Promise<SearchResult[]> {
    const ranked = await this.rankCandidates(vectorResults, options, window);
    return this.expandPage(ranked, options);
  }

  /**
   * Candidate steps: enrich raw index hits from SurrealDB truth, filter,
   * re-rank, paginate, resolve to the current version.
   */
  private async rankCandidates(
    vectorResults: SearchResult[],
    options: VectorSearchOptions,
    window: { postProcess: boolean; recencyWeight: number; limit: number; offset: number }
  ): Promise<SearchResult[]> {
    if (vectorResults.length === 0) {
      return [];
    }

    // OPTIMIZATION: Batch fetch all memories in a single query instead of N+1
    const memoryIds = vectorResults.map(r => r.memory.id);
    const fullMemories = await this.surrealdb.findByIds(memoryIds);

    // Create lookup map for O(1) access
    const memoryMap = new Map(
      fullMemories.map(m => [`${m.id.namespace}:${m.id.id}`, m])
    );

    // Enrich with full data from SurrealDB, dropping orphaned vectors (index
    // points with no backing SurrealDB record). Previously these surfaced as
    // incomplete stub "memories" in search results; now stale drift is filtered.
    let enrichedResults: SearchResult[] = [];
    for (const result of vectorResults) {
      const key = `${result.memory.id.namespace}:${result.memory.id.id}`;
      const full = memoryMap.get(key);
      if (!full) continue; // orphaned vector — skip
      enrichedResults.push({
        memory: full,
        score: result.score,
        ...(options.explain
          ? {
              trace: [
                `index match ${(result.score ?? 0).toFixed(3)}`,
                `salience ${full.metadata.effectiveSalience.toFixed(1)} (base ${full.metadata.salience})`,
                ...(full.invalidatedAt
                  ? [`superseded ${full.invalidatedAt.toISOString().slice(0, 10)} — history result`]
                  : []),
              ],
            }
          : {}),
      });
    }

    // Temporal filtering on SurrealDB truth (the flag in the index payload may be
    // stale for points written before the mirror existed): default excludes
    // invalidated facts; asOf reconstructs what was believed at that instant.
    if (options.asOf) {
      const asOfMs = options.asOf.getTime();
      enrichedResults = enrichedResults.filter(
        (r) =>
          r.memory.createdAt.getTime() <= asOfMs &&
          (!r.memory.invalidatedAt || r.memory.invalidatedAt.getTime() > asOfMs)
      );
    } else if (!options.includeInvalidated) {
      enrichedResults = enrichedResults.filter((r) => !r.memory.invalidatedAt);
    }
    if (options.createdAfter) {
      const afterMs = options.createdAfter.getTime();
      enrichedResults = enrichedResults.filter((r) => this.memoryEventTime(r.memory).getTime() >= afterMs);
    }
    if (options.createdBefore) {
      const beforeMs = options.createdBefore.getTime();
      enrichedResults = enrichedResults.filter((r) => this.memoryEventTime(r.memory).getTime() < beforeMs);
    }

    // Optional LLM-free graph boost: hubs in the typed relation graph rank
    // slightly higher (log-scaled edge degree, capped) — cheap because the
    // relation table is indexed by endpoint and the relations of all
    // candidates are read together.
    if (options.graphBoost && enrichedResults.length > 0) {
      const degrees = await this.relationDegrees(enrichedResults);
      enrichedResults.forEach((r, i) => {
        const boost = 1 + 0.08 * Math.log2(1 + Math.min(degrees[i]!, 8));
        r.score = (r.score ?? 0) * boost;
        if (options.explain && degrees[i]! > 0) {
          r.trace?.push(`graph boost ×${boost.toFixed(2)} (${degrees[i]} typed edges)`);
        }
      });
      enrichedResults.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    }

    // Optional recency weighting: blend an ABSOLUTE recency score (exponential
    // decay, 30-day half-life — stable across requests/pages) with the relevance
    // score (clamped to 0..1) and re-rank, then page in JS. This lets the current
    // fact outrank an older, equally-similar one without breaking pagination.
    if (window.recencyWeight > 0) {
      const now = Date.now();
      const HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000;
      for (const r of enrichedResults) {
        const ageMs = Math.max(0, now - r.memory.createdAt.getTime());
        const recency = Math.pow(0.5, ageMs / HALF_LIFE_MS);
        const relevance = Math.max(0, Math.min(1, r.score ?? 0));
        r.score = relevance * (1 - window.recencyWeight) + recency * window.recencyWeight;
        if (options.explain) {
          r.trace?.push(
            `recency blend w=${window.recencyWeight}: relevance ${relevance.toFixed(3)} + recency ${recency.toFixed(3)} → ${r.score.toFixed(3)}`
          );
        }
      }
      enrichedResults.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    }
    enrichedResults = this.applyTemporalBoost(enrichedResults, options);
    if (window.postProcess) {
      enrichedResults = enrichedResults.slice(window.offset, window.offset + window.limit);
    }

    // Resolve superseded results to their current version: a result carrying
    // an incoming supersedes edge is replaced by the tip of its chain. Catches
    // results that predate invalidation stamping or were requested with
    // includeInvalidated — the reader should see the CURRENT value.
    if (options.resolveToCurrent && enrichedResults.length > 0) {
      const resolved = await Promise.all(
        enrichedResults.map(async (r) => {
          const current = await this.getCurrentFact(r.memory.id).catch(() => null);
          if (current && current.superseded) {
            return {
              ...r,
              memory: current.current,
              ...(options.explain
                ? { trace: [...(r.trace ?? []), `superseded ×${current.chain.length - 1} → resolved to current version`] }
                : {}),
            };
          }
          return r;
        })
      );
      // Chain tips can collide (old and new version both retrieved) — dedupe.
      const seenIds = new Set<string>();
      enrichedResults = resolved.filter((r) => {
        const key = `${r.memory.id.namespace}:${r.memory.id.id}`;
        if (seenIds.has(key)) return false;
        seenIds.add(key);
        return true;
      });
    }

    return enrichedResults;
  }

  /**
   * The number of typed relations of each result, aligned by index: what
   * `findRelations` returns for it, read with one query per namespace
   * instead of one per result. A failed read counts as no relations.
   */
  private async relationDegrees(results: SearchResult[]): Promise<number[]> {
    const idsByNamespace = new Map<string, string[]>();
    for (const r of results) {
      const ids = idsByNamespace.get(r.memory.id.namespace);
      if (ids) ids.push(r.memory.id.id);
      else idsByNamespace.set(r.memory.id.namespace, [r.memory.id.id]);
    }
    const relations = new Map<string, Map<string, MemoryRelation[]>>();
    await Promise.all(
      [...idsByNamespace].map(async ([namespace, ids]) => {
        const ofNamespace = await this.surrealdb
          .findRelationsByIds(namespace, ids)
          .catch(() => new Map<string, MemoryRelation[]>());
        relations.set(namespace, ofNamespace);
      })
    );
    return results.map((r) => relations.get(r.memory.id.namespace)?.get(r.memory.id.id)?.length ?? 0);
  }

  /**
   * Event time of a memory: the source time when the caller stored one that
   * differs from the create time, otherwise the create time. Replayed history
   * keeps the time the event happened in `source.timestamp`.
   */
  private memoryEventTime(memory: Memory): Date {
    const source = memory.metadata.source.timestamp;
    if (source && source.getTime() !== memory.createdAt.getTime()) return source;
    return memory.createdAt;
  }

  /**
   * Raise the score of candidates whose event time falls in the resolved
   * window. The boost is a fraction of the score span so it works for both
   * reciprocal-rank scores and cross-encoder logits. Candidates outside the
   * window keep their score.
   */
  private applyTemporalBoost(
    results: SearchResult[],
    options: Pick<VectorSearchOptions, 'temporalWindow' | 'explain'>,
  ): SearchResult[] {
    const window = options.temporalWindow;
    if (!window?.createdAfter || results.length === 0) return results;
    const scores = results.map((result) => result.score ?? 0);
    const span = Math.max(...scores) - Math.min(...scores);
    const boost = (span > 0 ? span : 1) * 0.2;
    const boosted = results.map((result) => {
      if (!inTemporalWindow(this.memoryEventTime(result.memory), window)) return result;
      return {
        ...result,
        score: (result.score ?? 0) + boost,
        ...(options.explain
          ? { trace: [...(result.trace ?? []), `temporal boost +${boost.toFixed(3)}`] }
          : {}),
      };
    });
    boosted.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    return boosted;
  }

  /**
   * Neighbour turns (`expandTurns`), linked memories (`expandRelations`) and
   * relations (`includeRelations`) of a ranked page. `page` is the cut page:
   * on the rerank path `options.limit` holds the pool size and is not read here.
   */
  private async expandPage(page: SearchResult[], options: VectorSearchOptions): Promise<SearchResult[]> {
    let enrichedResults = page;

    // Neighbor-turn context expansion: append the surrounding turns of each
    // hit's session (chronological) after the ranked page. Session-level
    // retrieval is usually right even when the exact answer-bearing turn is
    // not in the page — this closes that gap.
    const expandTurns = Math.min(Math.max(options.expandTurns ?? 0, 0), 3);
    if (expandTurns > 0 && enrichedResults.length > 0) {
      const inResults = new Set(enrichedResults.map((r) => `${r.memory.id.namespace}:${r.memory.id.id}`));
      const sessionCache = new Map<string, Memory[]>();
      const neighbors: SearchResult[] = [];
      for (const r of enrichedResults) {
        const sessionId = r.memory.metadata.source.sessionId;
        if (!sessionId) continue;
        const cacheKey = `${r.memory.id.namespace}:${sessionId}`;
        let session = sessionCache.get(cacheKey);
        if (!session) {
          session = await this.surrealdb.findBySession(r.memory.id.namespace, sessionId);
          sessionCache.set(cacheKey, session);
        }
        const idx = session.findIndex((m) => m.id.id === r.memory.id.id);
        if (idx < 0) continue;
        for (const neighbor of session.slice(Math.max(0, idx - expandTurns), idx + expandTurns + 1)) {
          const key = `${neighbor.id.namespace}:${neighbor.id.id}`;
          if (inResults.has(key)) continue;
          if (neighbor.invalidatedAt && !options.includeInvalidated && !options.asOf) continue;
          inResults.add(key);
          neighbors.push({
            memory: neighbor,
            ...(options.explain ? { trace: [`neighbor turn (±${expandTurns}) of a hit in session ${sessionId}`] } : {}),
          });
        }
      }
      enrichedResults = [...enrichedResults, ...neighbors];
    }

    // Adjacent chunk of a retrieved long turn only. Pulling every chunk of a
    // long turn would rebuild the uncut turn and inflate the reader context.
    // The matching chunk is independently searchable, so a fact past the first
    // 2,000 characters can land without the rest of the turn.
    if (enrichedResults.length > 0) {
      const inResults = new Set(enrichedResults.map((r) => `${r.memory.id.namespace}:${r.memory.id.id}`));
      const sessionCache = new Map<string, Memory[]>();
      const siblings: SearchResult[] = [];
      for (const r of enrichedResults) {
        const turnTag = r.memory.metadata.tags.find((tag) => tag.startsWith('turn:'));
        const sessionId = r.memory.metadata.source.sessionId;
        if (!turnTag || !sessionId) continue;
        const cacheKey = `${r.memory.id.namespace}:${sessionId}`;
        let session = sessionCache.get(cacheKey);
        if (!session) {
          session = await this.surrealdb.findBySession(r.memory.id.namespace, sessionId);
          sessionCache.set(cacheKey, session);
        }
        const idx = session.findIndex((m) => m.id.id === r.memory.id.id);
        if (idx < 0) continue;
        for (const sibling of [session[idx - 1], session[idx + 1]]) {
          if (!sibling || !sibling.metadata.tags.includes(turnTag)) continue;
          const key = `${sibling.id.namespace}:${sibling.id.id}`;
          if (inResults.has(key)) continue;
          if (sibling.invalidatedAt && !options.includeInvalidated && !options.asOf) continue;
          inResults.add(key);
          siblings.push({
            memory: sibling,
            ...(options.explain ? { trace: [`adjacent chunk of a hit in session ${sessionId}`] } : {}),
          });
        }
      }
      if (siblings.length > 0) enrichedResults = [...enrichedResults, ...siblings];
    }

    // One-hop expansion over typed relations: append the memories that a
    // relation links to a ranked hit. The seeds are the hits of the page, not
    // the neighbour turns. Only the searched namespace is read: a hit that
    // `resolveToCurrent` replaced with a memory of another namespace is no
    // seed, and a relation is followed only when both ends are in the
    // searched namespace.
    const perSeed = relationExpansionCount(options.expandRelations);
    if (perSeed > 0 && page.length > 0) {
      const namespace = options.namespace || 'default';
      const inNamespace = (r: SearchResult): boolean => r.memory.id.namespace === namespace;
      const seedIds = page.filter(inNamespace).map((r) => r.memory.id.id);
      if (seedIds.length > 0) {
        const relations = await this.surrealdb.findRelationsByIds(namespace, seedIds);
        const present = new Set(enrichedResults.filter(inNamespace).map((r) => r.memory.id.id));
        const plan = planRelationExpansion(namespace, seedIds, relations, present, perSeed);
        if (plan.load.length > 0) {
          const loaded = await this.surrealdb.findByIds(plan.load.map((id) => ({ id, namespace })));
          const linked = linkedResults(namespace, plan, loaded, {
            perSeed,
            includeInvalidated: options.includeInvalidated,
            asOf: options.asOf,
            explain: options.explain,
          });
          enrichedResults = [...enrichedResults, ...linked];
        }
      }
    }

    // Optional relation hydration so callers can detect conflicts/supersessions
    // on the returned results (e.g. a contradicts/supersedes edge). Parallelized
    // to avoid an N+1 of serial round-trips.
    if (options.includeRelations) {
      const rels = await Promise.all(enrichedResults.map((r) => this.getRelations(r.memory.id)));
      enrichedResults.forEach((r, i) => {
        r.memory = { ...r.memory, relations: rels[i]! };
      });
    }

    const cap = options.maxContextTokens === undefined ? 6000 : options.maxContextTokens;
    return this.trimToContextBudget(enrichedResults, cap);
  }

  /**
   * Drop context until the approximate token count is within budget.
   * The longest unranked neighbour or adjacent chunk goes first, so short
   * answer turns stay. Ranked hits are dropped only after every unranked
   * result is gone. At least one result stays when the input was non-empty.
   * A non-positive cap leaves the list unchanged.
   */
  private trimToContextBudget(results: SearchResult[], maxContextTokens?: number): SearchResult[] {
    if (typeof maxContextTokens !== 'number' || !Number.isFinite(maxContextTokens) || maxContextTokens <= 0) {
      return results;
    }
    const tokensOf = (list: SearchResult[]): number =>
      Math.round(list.reduce((sum, result) => sum + result.memory.content.length, 0) / 4);
    const kept = [...results];
    const sessionOf = (result: SearchResult): string | undefined => result.memory.metadata.source.sessionId;
    while (kept.length > 1 && tokensOf(kept) > maxContextTokens) {
      const sessions = new Map<string, number>();
      for (const result of kept) {
        const session = sessionOf(result);
        if (session) sessions.set(session, (sessions.get(session) ?? 0) + 1);
      }
      const pick = (unrankedOnly: boolean, minLength: number): number => {
        let drop = -1;
        let longest = minLength - 1;
        for (let i = 0; i < kept.length; i += 1) {
          if (unrankedOnly && typeof kept[i]!.score === 'number') continue;
          if (!unrankedOnly) {
            const session = sessionOf(kept[i]!);
            if (session && (sessions.get(session) ?? 0) <= 1) continue;
          }
          const length = kept[i]!.memory.content.length;
          if (length > longest) {
            longest = length;
            drop = i;
          }
        }
        return drop;
      };
      // Long neighbours go first. A short neighbour stays while a long ranked
      // hit can be dropped, and one turn of each session stays until the end.
      let drop = pick(true, 900);
      if (drop < 0) drop = pick(false, 900);
      if (drop < 0) drop = pick(true, 0);
      if (drop < 0) drop = pick(false, 0);
      if (drop < 0) drop = kept.length - 1;
      kept.splice(drop, 1);
    }
    return kept;
  }

  /** The HTTP rerank service (diagnostics). It is the provider of the search unless another one was selected. */
  getRerankService(): RerankService {
    return this.rerankService;
  }

  /** The rerank provider of the text search. */
  getRerankProvider(): RerankProvider {
    return this.rerankProvider;
  }

  /**
   * One-time migration to hybrid search for collections created before the
   * sparse lexical leg existed. See MemoryVectorIndex.migrateToSparse.
   */
  async migrateToHybrid(): Promise<{ migrated: number; alreadyHybrid: boolean }> {
    await this.ensureConnected();
    return this.vectorIndex.migrateToSparse();
  }

  /** Whether the vector collection supports hybrid (dense+sparse) retrieval. */
  isHybridEnabled(): boolean {
    return this.vectorIndex.isSparseEnabled();
  }

  async hybridSearch(
    query: string,
    vector: number[],
    options: Omit<VectorSearchOptions, 'vector'> = {}
  ): Promise<SearchResult[]> {
    await this.ensureConnected();

    // Get vector search results
    const vectorResults = await this.vectorIndex.search({
      ...options,
      vector,
      limit: (options.limit ?? 10) * 2, // Get more for fusion
    });

    // Get text search results from SurrealDB. The query MUST be forwarded here:
    // without it the "text leg" degenerates into a top-effective-salience browse
    // and the fusion silently stops being hybrid.
    const textResults = await this.surrealdb.search({
      ...options,
      query,
      limit: (options.limit ?? 10) * 2,
    });

    // Simple rank fusion
    const scoreMap = new Map<string, { memory: Memory; score: number }>();

    // Add vector results with their scores
    for (const result of vectorResults) {
      const key = `${result.memory.id.namespace}:${result.memory.id.id}`;
      scoreMap.set(key, {
        memory: result.memory,
        score: (result.score ?? 0) * 0.7, // Vector weight
      });
    }

    // Add/merge text results
    for (let i = 0; i < textResults.length; i++) {
      const memory = textResults[i]!;
      const key = `${memory.id.namespace}:${memory.id.id}`;
      const textScore = 1 - i / textResults.length; // Rank-based score

      const existing = scoreMap.get(key);
      if (existing) {
        existing.score += textScore * 0.3; // Text weight
        existing.memory = memory; // Use full memory from SurrealDB
      } else {
        scoreMap.set(key, {
          memory,
          score: textScore * 0.3,
        });
      }
    }

    // Sort by combined score and limit
    const results = Array.from(scoreMap.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, options.limit ?? 10);

    return results;
  }

  async createRelation(
    fromMemory: MemoryId,
    toMemory: MemoryId,
    relationType: RelationType,
    strength = 1.0,
    bidirectional = false,
    metadata: Record<string, unknown> = {}
  ): Promise<MemoryRelation> {
    await this.ensureConnected();
    return this.surrealdb.createRelation(
      fromMemory,
      toMemory,
      relationType,
      strength,
      bidirectional,
      metadata
    );
  }

  async getRelations(memoryId: MemoryId): Promise<MemoryRelation[]> {
    await this.ensureConnected();
    return this.surrealdb.findRelations(memoryId);
  }

  async deleteRelation(relationId: string): Promise<boolean> {
    await this.ensureConnected();
    return this.surrealdb.deleteRelation(relationId);
  }

  async findSimilar(
    memoryId: MemoryId,
    limit = 10,
    namespace?: string
  ): Promise<SearchResult[]> {
    await this.ensureConnected();

    const results = await this.vectorIndex.searchSimilar(memoryId, limit, namespace);

    if (results.length === 0) {
      return [];
    }

    // OPTIMIZATION: Batch fetch all memories in a single query instead of N+1
    const memoryIds = results.map(r => r.memory.id);
    const fullMemories = await this.surrealdb.findByIds(memoryIds);

    // Create lookup map for O(1) access
    const memoryMap = new Map(
      fullMemories.map(m => [`${m.id.namespace}:${m.id.id}`, m])
    );

    // Enrich with full data from SurrealDB
    const enrichedResults = results.map((result) => {
      const key = `${result.memory.id.namespace}:${result.memory.id.id}`;
      return {
        memory: memoryMap.get(key) || result.memory,
        score: result.score,
      };
    });

    return enrichedResults;
  }

  async exportNamespace(namespace: string): Promise<PortableMemory> {
    await this.ensureConnected();

    const memories = await this.fetchAllForExport({ namespace, includeRelations: true });

    // Collect all relations
    const relationSet = new Map<string, MemoryRelation>();
    for (const memory of memories) {
      for (const relation of memory.relations) {
        relationSet.set(relation.id, relation);
      }
    }

    const relations = Array.from(relationSet.values());

    // Create checksum
    const checksum = this.createExportChecksum(memories, relations);

    return {
      formatVersion: '1.0',
      exportedAt: new Date(),
      memories,
      relations,
      checksum,
    };
  }

  async importMemories(portable: PortableMemory): Promise<{
    imported: number;
    skipped: number;
    errors: string[];
  }> {
    await this.ensureConnected();

    // Verify checksum
    const expectedChecksum = this.createExportChecksum(
      portable.memories as Memory[],
      portable.relations as MemoryRelation[]
    );

    if (expectedChecksum !== portable.checksum) {
      return {
        imported: 0,
        skipped: 0,
        errors: ['Checksum mismatch - data may be corrupted'],
      };
    }

    let imported = 0;
    let skipped = 0;
    const errors: string[] = [];

    // Import memories
    for (const memory of portable.memories) {
      try {
        const existing = await this.surrealdb.findById(memory.id);
        if (existing) {
          skipped++;
          continue;
        }

        await this.createMemory({
          content: memory.content,
          memoryType: memory.memoryType,
          namespace: memory.id.namespace,
          tags: [...memory.metadata.tags],
          entities: [...memory.metadata.entities],
          signals: [...memory.metadata.signals],
          source: { ...memory.metadata.source },
          confidence: memory.metadata.confidence,
          salience: memory.metadata.salience,
          decayRate: memory.metadata.decayRate,
          embedding: memory.embedding ? [...memory.embedding] : undefined,
        });

        imported++;
      } catch (error) {
        errors.push(`Failed to import memory ${memory.id.id}: ${error}`);
      }
    }

    // Import relations
    for (const relation of portable.relations) {
      try {
        await this.createRelation(
          relation.fromMemory,
          relation.toMemory,
          relation.relationType,
          relation.strength,
          relation.bidirectional,
          { ...relation.metadata }
        );
      } catch (error) {
        errors.push(`Failed to import relation ${relation.id}: ${error}`);
      }
    }

    return { imported, skipped, errors };
  }

  async getStats(namespace?: string): Promise<{
    totalMemories: number;
    totalVectors: number;
    namespaces: string[];
  }> {
    await this.ensureConnected();

    const [memoryCount, vectorInfo, namespaces] = await Promise.all([
      this.surrealdb.countMemories(namespace),
      this.vectorIndex.getCollectionInfo(),
      this.surrealdb.listNamespaces(),
    ]);

    return {
      totalMemories: memoryCount,
      totalVectors: vectorInfo.pointsCount,
      namespaces,
    };
  }

  private createExportChecksum(
    memories: readonly Memory[],
    relations: readonly MemoryRelation[]
  ): string {
    const data = JSON.stringify({
      memoryIds: memories.map((m) => m.id.id).sort(),
      relationIds: relations.map((r) => r.id).sort(),
      memoryCount: memories.length,
      relationCount: relations.length,
    });

    return createHash('sha256').update(data).digest('hex');
  }

  /**
   * Canonical, encoding-independent PMF checksum input. Built from stable string
   * fields so it survives a binary (MessagePack) round-trip — JSON.stringify of the
   * full objects does not (key/format differences). Covers content hash, type,
   * the salient metadata, the embedding (by hash), and relation attributes, so
   * corruption of any of these is detected (not just identity, as in v1.1.0).
   */
  private pmfChecksumPayload(
    memories: ReadonlyArray<PMFMemoryEntry>,
    relations: ReadonlyArray<PMFRelationEntry>
  ): string {
    return JSON.stringify({
      memories: memories
        .map((m) => {
          const md = m.metadata;
          const meta = md
            ? `${md.confidence},${md.salience},${md.decayRate},${[...md.tags].sort().join(',')}`
            : '';
          const emb = m.embedding && m.embedding.length > 0
            ? createHash('sha256').update(JSON.stringify(m.embedding)).digest('hex')
            : '';
          return `${m.contentHash}|${m.memoryType}|${meta}|${emb}`;
        })
        .sort(),
      relations: relations
        .map((r) => `${r.fromNs}:${r.from}->${r.toNs}:${r.to}:${r.type}:${r.strength}:${r.bidirectional}`)
        .sort(),
    });
  }

  /**
   * PMF v1.1 checksum payload — extends the v1.1.x formula with the per-memory
   * `invalidated` timestamp so append-only supersession history is integrity-
   * covered ("provable memory"). The older formulas stay accepted on import.
   */
  private pmfChecksumPayloadV13(
    memories: ReadonlyArray<PMFMemoryEntry>,
    relations: ReadonlyArray<PMFRelationEntry>
  ): string {
    return JSON.stringify({
      memories: memories
        .map((m) => {
          const md = m.metadata;
          const meta = md
            ? `${md.confidence},${md.salience},${md.decayRate},${[...md.tags].sort().join(',')}`
            : '';
          const emb = m.embedding && m.embedding.length > 0
            ? createHash('sha256').update(JSON.stringify(m.embedding)).digest('hex')
            : '';
          return `${m.contentHash}|${m.memoryType}|${meta}|${emb}|${m.invalidated ?? ''}`;
        })
        .sort(),
      relations: relations
        .map((r) => `${r.fromNs}:${r.from}->${r.toNs}:${r.to}:${r.type}:${r.strength}:${r.bidirectional}`)
        .sort(),
    });
  }

  /** The v1.1.0 (narrow, identity-only) checksum payload — kept for import compat. */
  private pmfChecksumPayloadV110(
    memories: ReadonlyArray<{ contentHash: string }>,
    relations: ReadonlyArray<{ from: string; fromNs: string; to: string; toNs: string; type: string }>
  ): string {
    return JSON.stringify({
      memories: memories.map((m) => m.contentHash).sort(),
      relations: relations.map((r) => `${r.fromNs}:${r.from}->${r.toNs}:${r.to}:${r.type}`).sort(),
    });
  }

  /**
   * Export namespace in PMF (Portable Memory Format)
   * Includes full graph metadata, embeddings, and Merkle integrity
   */
  async exportNamespacePMF(
    namespace: string,
    options: { includeEmbeddings?: boolean; nodeId?: string; exportedBy?: string } = {}
  ): Promise<PortableMemoryFormat> {
    await this.ensureConnected();

    const memories = await this.fetchAllForExport({ namespace, includeRelations: true });

    // Collect relations
    const relationSet = new Map<string, MemoryRelation>();
    for (const memory of memories) {
      for (const relation of memory.relations) {
        relationSet.set(relation.id, relation);
      }
    }
    const relations = Array.from(relationSet.values());

    // Convert to PMF entries
    const pmfMemories: PMFMemoryEntry[] = memories.map((m) => ({
      id: m.id.id,
      namespace: m.id.namespace,
      content: m.content,
      contentHash: m.contentHash,
      memoryType: m.memoryType,
      created: m.createdAt.toISOString(),
      accessed: m.accessedAt.toISOString(),
      version: m.version,
      ...(m.invalidatedAt ? { invalidated: m.invalidatedAt.toISOString() } : {}),
      metadata: {
        confidence: m.metadata.confidence,
        salience: m.metadata.salience,
        decayRate: m.metadata.decayRate,
        effectiveSalience: m.metadata.effectiveSalience,
        tags: m.metadata.tags,
        entities: m.metadata.entities,
        signals: m.metadata.signals,
        source: m.metadata.source,
      },
      embedding: options.includeEmbeddings ? m.embedding : undefined,
    }));

    const pmfRelations: PMFRelationEntry[] = relations.map((r) => ({
      id: r.id,
      from: r.fromMemory.id,
      fromNs: r.fromMemory.namespace,
      to: r.toMemory.id,
      toNs: r.toMemory.namespace,
      type: r.relationType,
      strength: r.strength,
      bidirectional: r.bidirectional,
      metadata: r.metadata,
      created: r.createdAt.toISOString(),
    }));

    // Calculate graph metadata
    const graph = this.calculateGraphMetadata(pmfMemories, pmfRelations);

    // Create Merkle root from sorted content hashes
    const sortedHashes = pmfMemories.map((m) => m.contentHash).sort();
    const merkleRoot = createHash('sha256')
      .update(sortedHashes.join(''))
      .digest('hex');

    // Create full payload checksum (canonical, binary-round-trip-safe,
    // v1.1: covers the invalidation history)
    const payload = this.pmfChecksumPayloadV13(pmfMemories, pmfRelations);
    const checksum = this.crc32(payload).toString(16).padStart(8, '0');

    // Detect embedding dimension
    const embeddingDim = pmfMemories.find((m) => m.embedding)?.embedding?.length ?? 0;

    return {
      header: {
        magic: 'NCPMF',
        version: '1.1',
        created: new Date(),
        source: {
          namespace,
          nodeId: options.nodeId,
          exportedBy: options.exportedBy,
        },
        integrity: {
          memoryCount: pmfMemories.length,
          relationCount: pmfRelations.length,
          embeddingDim,
          merkleRoot,
          checksum,
        },
      },
      graph,
      memories: pmfMemories,
      relations: pmfRelations,
    };
  }

  /**
   * Import from PMF format with integrity verification
   */
  async importFromPMF(
    pmf: PortableMemoryFormat,
    options: { targetNamespace?: string } = {}
  ): Promise<{
    imported: number;
    skipped: number;
    relationsImported: number;
    errors: string[];
    importedIds: MemoryId[];
  }> {
    await this.ensureConnected();
    // Only the namespaces the import writes to are reserved, all of them or none.
    // The source namespace in the header says where the file came from, not where it goes.
    const written = options.targetNamespace !== undefined
      ? [options.targetNamespace]
      : (pmf.memories ?? []).map((entry) => entry.namespace || 'default');
    return this.withNamespacesHeld(
      written.filter((name) => name.length > 0),
      () => this.importFromPMFHeld(pmf, options),
    );
  }

  private async importFromPMFHeld(
    pmf: PortableMemoryFormat,
    options: { targetNamespace?: string },
  ): Promise<{
    imported: number;
    skipped: number;
    relationsImported: number;
    errors: string[];
    importedIds: MemoryId[];
  }> {
    // Verify magic
    if (pmf.header.magic !== 'NCPMF') {
      return { imported: 0, skipped: 0, relationsImported: 0, importedIds: [], errors: ['Invalid PMF format: magic mismatch'] };
    }

    // Verify Merkle root
    const sortedHashes = pmf.memories.map((m) => m.contentHash).sort();
    const expectedMerkle = createHash('sha256')
      .update(sortedHashes.join(''))
      .digest('hex');

    if (expectedMerkle !== pmf.header.integrity.merkleRoot) {
      return { imported: 0, skipped: 0, relationsImported: 0, importedIds: [], errors: ['Integrity check failed: Merkle root mismatch'] };
    }

    // Verify checksum. Accept the current v1.1 canonical checksum plus all
    // historical formulas (v1.1.x broad, v1.1.0 narrow, v1.0.x JSON.stringify)
    // for backward compat.
    const crc = (s: string) => this.crc32(s).toString(16).padStart(8, '0');
    const candidates = [
      crc(this.pmfChecksumPayloadV13(pmf.memories, pmf.relations)),
      crc(this.pmfChecksumPayload(pmf.memories, pmf.relations)),
      crc(this.pmfChecksumPayloadV110(pmf.memories, pmf.relations)),
      crc(JSON.stringify({ memories: pmf.memories, relations: pmf.relations })),
    ];
    if (!candidates.includes(pmf.header.integrity.checksum)) {
      return { imported: 0, skipped: 0, relationsImported: 0, importedIds: [], errors: ['Integrity check failed: checksum mismatch'] };
    }

    // Bind each memory's content to its declared contentHash. Without this, the
    // Merkle root / checksum are computed over the SELF-REPORTED contentHash, so
    // tampered or corrupted content with an intact hash would import silently
    // (and createMemory re-hashes content, discarding the declared hash). Reject
    // any entry whose content does not hash to its declared contentHash.
    for (const entry of pmf.memories) {
      const actual = createHash('sha256').update(entry.content).digest('hex');
      if (actual !== entry.contentHash) {
        return {
          imported: 0,
          skipped: 0,
          relationsImported: 0,
          importedIds: [],
          errors: [`Integrity check failed: content hash mismatch for memory ${entry.id}`],
        };
      }
    }

    let imported = 0;
    let skipped = 0;
    let relationsImported = 0;
    const errors: string[] = [];
    const importedIds: MemoryId[] = [];

    // Map each source (namespace:id) to the resulting memory id so relations can be
    // re-pointed after import (createMemory assigns fresh ids). Supports importing
    // into a different target namespace without breaking the graph.
    const idMap = new Map<string, MemoryId>();
    const key = (ns: string, id: string) => `${ns}:${id}`;

    // Import memories
    for (const entry of pmf.memories) {
      const targetNs = options.targetNamespace ?? entry.namespace;
      try {
        // Skip only when importing back into the same namespace and the row exists;
        // still map it so relations link to the existing memory.
        if (!options.targetNamespace) {
          const existing = await this.surrealdb.findById({ id: entry.id, namespace: entry.namespace });
          if (existing) {
            idMap.set(key(entry.namespace, entry.id), existing.id);
            skipped++;
            continue;
          }
        }

        const created = await this.createMemory({
          content: entry.content,
          memoryType: entry.memoryType,
          namespace: targetNs,
          tags: [...entry.metadata.tags],
          entities: [...entry.metadata.entities],
          signals: [...entry.metadata.signals],
          source: { ...entry.metadata.source },
          confidence: entry.metadata.confidence,
          salience: entry.metadata.salience,
          decayRate: entry.metadata.decayRate,
          embedding: entry.embedding ? [...entry.embedding] : undefined,
        });

        // PMF v1.1: restore the append-only supersession marker.
        if (entry.invalidated) {
          await this.updateMemory(created.id, { invalidatedAt: new Date(entry.invalidated) });
        }

        idMap.set(key(entry.namespace, entry.id), created.id);
        importedIds.push(created.id);
        imported++;
      } catch (error) {
        errors.push(`Failed to import memory ${entry.id}: ${error}`);
      }
    }

    // Import relations, re-pointing endpoints through the id map.
    for (const rel of pmf.relations) {
      const from = idMap.get(key(rel.fromNs, rel.from));
      const to = idMap.get(key(rel.toNs, rel.to));
      if (!from || !to) {
        errors.push(`Skipped relation ${rel.id}: endpoint not found in import set`);
        continue;
      }
      try {
        await this.createRelation(from, to, rel.type, rel.strength, rel.bidirectional, rel.metadata ?? {});
        relationsImported++;
      } catch (error) {
        errors.push(`Failed to import relation ${rel.id}: ${error}`);
      }
    }

    return { imported, skipped, relationsImported, errors, importedIds };
  }

  private calculateGraphMetadata(
    memories: PMFMemoryEntry[],
    relations: PMFRelationEntry[]
  ): PMFGraphMetadata {
    const nodes = memories.length;
    const edges = relations.length;

    // Calculate degree per node
    const degreeMap = new Map<string, number>();
    for (const rel of relations) {
      degreeMap.set(rel.from, (degreeMap.get(rel.from) ?? 0) + 1);
      degreeMap.set(rel.to, (degreeMap.get(rel.to) ?? 0) + 1);
    }

    const degrees = Array.from(degreeMap.values());
    const avgDegree = degrees.length > 0
      ? degrees.reduce((a, b) => a + b, 0) / degrees.length
      : 0;

    // Find hub nodes (top 5 by degree)
    const sortedByDegree = Array.from(degreeMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([id]) => id);

    // Simple component count via union-find
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      if (!parent.has(x)) parent.set(x, x);
      if (parent.get(x) !== x) parent.set(x, find(parent.get(x)!));
      return parent.get(x)!;
    };
    const union = (a: string, b: string) => {
      parent.set(find(a), find(b));
    };

    for (const m of memories) {
      find(m.id);
    }
    for (const r of relations) {
      union(r.from, r.to);
    }

    const roots = new Set<string>();
    for (const m of memories) {
      roots.add(find(m.id));
    }

    // Graph density
    const maxEdges = nodes * (nodes - 1);
    const density = maxEdges > 0 ? edges / maxEdges : 0;

    return {
      nodes,
      edges,
      density,
      components: roots.size,
      avgDegree,
      hubNodes: sortedByDegree,
    };
  }

  private crc32(str: string): number {
    const table = this.getCrc32Table();
    let crc = 0xFFFFFFFF;

    for (let i = 0; i < str.length; i++) {
      crc = (crc >>> 8) ^ table[(crc ^ str.charCodeAt(i)) & 0xFF]!;
    }

    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  private crc32Table: number[] | null = null;
  private getCrc32Table(): number[] {
    if (this.crc32Table) return this.crc32Table;

    const table: number[] = [];
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c;
    }

    this.crc32Table = table;
    return table;
  }
}
