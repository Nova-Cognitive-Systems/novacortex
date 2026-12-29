import { Table, DateTime, type SurrealSession } from 'surrealdb';
import { ulid } from 'ulid';
import { createHash } from 'crypto';
import { acquireSurrealHandle, type SurrealHandle } from '../lib/connection-manager.js';
import type {
  Memory,
  MemoryId,
  MemoryType,
  MemoryRelation,
  RelationType,
  CreateMemoryInput,
  UpdateMemoryInput,
  SearchOptions,
} from '../types/memory.js';

export interface SurrealDBConfig {
  /**
   * URL of a SurrealDB server (http or ws), or `surrealkv://<path>` for the
   * embedded engine (see `embeddedSurrealUrl`).
   */
  url: string;
  user: string;
  pass: string;
  namespace: string;
  database: string;
}

interface SurrealMemoryRecord {
  id?: unknown;
  memoryId: string;
  namespace: string;
  content: string;
  contentHash: string;
  memoryType: string;
  createdAt: string | DateTime;
  accessedAt: string | DateTime;
  version: number;
  invalidatedAt?: string | DateTime | null;
  metadata: {
    source: {
      type: string;
      sessionId?: string;
      documentId?: string;
      agentId?: string;
      timestamp: string | DateTime;
    };
    confidence: number;
    salience: number;
    decayRate: number;
    lastDecayCalculation: string | DateTime;
    effectiveSalience: number;
    tags: string[];
    entities: Array<{ name: string; type: string; confidence: number }>;
    signals: Array<{ keyword: string; weight: number; extractedAt: string | DateTime }>;
  };
  embedding?: number[];
  [key: string]: unknown;
}

interface SurrealRelationRecord {
  id?: unknown;
  relationId: string;
  fromMemoryId: string;
  fromNamespace: string;
  toMemoryId: string;
  toNamespace: string;
  relationType: string;
  strength: number;
  bidirectional: boolean;
  metadata: Record<string, unknown>;
  createdAt: string;
  [key: string]: unknown;
}

/**
 * Ids per lookup statement in findByIds. Each id adds one condition to the
 * statement. Engine 4.1 rejects a statement with more than 120 of them
 * ("Exceeded expression recursion depth limit"), server 2.2 one with more
 * than 112 ("Reached excessive computation depth").
 */
const FIND_BY_IDS_CHUNK = 100;
/** Memory ids per statement of findRelationsByIds. */
const FIND_RELATIONS_CHUNK = 100;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class SurrealDBAdapter {
  private handle: SurrealHandle | null = null;
  private connecting: Promise<void> | null = null;
  private config: SurrealDBConfig;
  private connected = false;
  private readonly bumps = new Set<Promise<void>>();

  constructor(config: SurrealDBConfig) {
    this.config = config;
  }

  /** The session of the shared connection; the connection manager owns the connection. */
  private get db(): SurrealSession {
    if (!this.handle) throw new Error('SurrealDB adapter is not connected');
    return this.handle.db;
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    this.connecting ??= this.open().finally(() => {
      this.connecting = null;
    });
    await this.connecting;
  }

  private async open(): Promise<void> {
    // Embedded (`surrealkv://`) and remote URLs both resolve to one shared
    // connection per endpoint; a remote http URL becomes ws with /rpc.
    const handle = await acquireSurrealHandle(this.config);
    this.handle = handle;
    try {
      await this.initializeSchema();
    } catch (error) {
      this.handle = null;
      await handle.release();
      throw error;
    }
    this.connected = true;
  }

  private async initializeSchema(): Promise<void> {
    // Create memories table with indexes - SCHEMALESS to allow nested metadata
    // OPTIMIZATION: Added composite indexes for common query patterns
    await this.db.query(`
      DEFINE TABLE IF NOT EXISTS memories SCHEMALESS;
      DEFINE INDEX IF NOT EXISTS idx_memory_namespace ON TABLE memories COLUMNS namespace;
      DEFINE INDEX IF NOT EXISTS idx_memory_type ON TABLE memories COLUMNS memoryType;
      DEFINE INDEX IF NOT EXISTS idx_memory_hash ON TABLE memories COLUMNS contentHash;
      DEFINE INDEX IF NOT EXISTS idx_memory_id_ns ON TABLE memories COLUMNS memoryId, namespace UNIQUE;
      DEFINE INDEX IF NOT EXISTS idx_memory_ns_type ON TABLE memories COLUMNS namespace, memoryType;
      DEFINE INDEX IF NOT EXISTS idx_memory_ns_salience ON TABLE memories COLUMNS namespace, metadata.effectiveSalience;
      DEFINE INDEX IF NOT EXISTS idx_memory_ns_session ON TABLE memories COLUMNS namespace, metadata.source.sessionId;
    `);

    // Create relations table
    await this.db.query(`
      DEFINE TABLE IF NOT EXISTS memory_relations SCHEMALESS;
      DEFINE INDEX IF NOT EXISTS idx_relation_from ON TABLE memory_relations COLUMNS fromMemoryId, fromNamespace;
      DEFINE INDEX IF NOT EXISTS idx_relation_to ON TABLE memory_relations COLUMNS toMemoryId, toNamespace;
      DEFINE INDEX IF NOT EXISTS idx_relation_type ON TABLE memory_relations COLUMNS relationType;
    `);
  }

  async disconnect(): Promise<void> {
    if (this.connected) {
      this.connected = false;
      const handle = this.handle;
      // The embedded engine must not be closed under a write that is still in flight.
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled([...this.bumps]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 2_000);
        }),
      ]);
      clearTimeout(timer);
      if (this.handle === handle) this.handle = null;
      await handle?.release();
    }
  }

  /** Accessed-time bump that no read waits for. A read must never fail because this write lost a conflict. */
  private bumpAccessed(write: () => Promise<unknown>): void {
    const bump: Promise<void> = this.withConflictRetry(write).then(
      () => {},
      () => {},
    ).finally(() => {
      this.bumps.delete(bump);
    });
    this.bumps.add(bump);
  }

  private computeHash(content: string): string {
    return createHash('sha256').update(content).digest('hex');
  }

  private calculateEffectiveSalience(
    baseSalience: number,
    decayRate: number,
    lastCalculation: Date
  ): number {
    const now = new Date();
    const daysPassed =
      (now.getTime() - lastCalculation.getTime()) / (1000 * 60 * 60 * 24);
    const halfLives = daysPassed / decayRate;
    return baseSalience * Math.pow(0.5, halfLives);
  }

  private toDate(value: string | DateTime | Date): Date {
    if (value instanceof Date) return value;
    if (value instanceof DateTime) return value.toDate();
    return new Date(value);
  }

  private recordToMemory(record: SurrealMemoryRecord): Memory {
    return {
      id: {
        id: record.memoryId,
        namespace: record.namespace,
      },
      content: record.content,
      contentHash: record.contentHash,
      memoryType: record.memoryType as MemoryType,
      createdAt: this.toDate(record.createdAt),
      accessedAt: this.toDate(record.accessedAt),
      version: record.version,
      ...(record.invalidatedAt ? { invalidatedAt: this.toDate(record.invalidatedAt) } : {}),
      metadata: {
        source: {
          type: record.metadata.source.type as
            | 'conversation'
            | 'document'
            | 'api'
            | 'extraction',
          sessionId: record.metadata.source.sessionId,
          documentId: record.metadata.source.documentId,
          agentId: record.metadata.source.agentId,
          timestamp: this.toDate(record.metadata.source.timestamp),
        },
        confidence: record.metadata.confidence,
        salience: record.metadata.salience,
        decayRate: record.metadata.decayRate,
        lastDecayCalculation: this.toDate(record.metadata.lastDecayCalculation),
        effectiveSalience: record.metadata.effectiveSalience,
        tags: record.metadata.tags,
        entities: record.metadata.entities.map((e) => ({
          name: e.name,
          type: e.type as
            | 'person'
            | 'organization'
            | 'location'
            | 'concept'
            | 'event',
          confidence: e.confidence,
        })),
        signals: record.metadata.signals.map((s) => ({
          keyword: s.keyword,
          weight: s.weight,
          extractedAt: this.toDate(s.extractedAt),
        })),
      },
      embedding: record.embedding,
      relations: [],
    };
  }

  private relationRecordToRelation(record: SurrealRelationRecord): MemoryRelation {
    return {
      id: record.relationId,
      fromMemory: {
        id: record.fromMemoryId,
        namespace: record.fromNamespace,
      },
      toMemory: {
        id: record.toMemoryId,
        namespace: record.toNamespace,
      },
      relationType: record.relationType as RelationType,
      strength: record.strength,
      bidirectional: record.bidirectional,
      metadata: record.metadata,
      createdAt: new Date(record.createdAt),
    };
  }

  /**
   * Retry a write when SurrealDB reports a transient transaction conflict
   * ("Failed to commit transaction due to a read or write conflict ... can be
   * retried"), which happens under concurrent writes. Read paths are unaffected.
   */
  private async withConflictRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
    let lastErr: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (i < attempts - 1 && /conflict|can be retried|failed transaction/i.test(msg)) {
          lastErr = e;
          await new Promise((r) => setTimeout(r, 25 * 2 ** i + Math.floor(Math.random() * 25)));
          continue;
        }
        throw e;
      }
    }
    throw lastErr;
  }

  async create(input: CreateMemoryInput): Promise<Memory> {
    await this.connect();

    const memoryId = ulid();
    const namespace = input.namespace || 'default';
    const now = new Date();
    const contentHash = this.computeHash(input.content);

    // Check for duplicates
    const existing = await this.findByHash(contentHash, namespace);
    if (existing) {
      return existing;
    }

    const salience = input.salience ?? 5.0;
    const decayRate = input.decayRate ?? 30;

    // Use raw query with time::now() for proper datetime handling
    const hasEmbedding = input.embedding && input.embedding.length > 0;
    const embeddingClause = hasEmbedding ? ', embedding: $embedding' : '';

    // A source time of the caller is stored when it is a Date, or a string
    // that parses to one, inside the range of the datetime type of the store
    // (years -262143 to 262142; a Date reaches further). Every other value
    // counts as not supplied, and the statement writes time::now().
    const givenSourceTime: unknown = input.source?.timestamp;
    const sourceTimeMs =
      givenSourceTime instanceof Date || typeof givenSourceTime === 'string'
        ? new Date(givenSourceTime).getTime()
        : Number.NaN;
    const hasSourceTime =
      sourceTimeMs >= Date.UTC(-262143, 0, 1) &&
      sourceTimeMs <= Date.UTC(262142, 11, 31, 23, 59, 59, 999);
    const sourceTimeClause = hasSourceTime ? '<datetime> $sourceTimestamp' : 'time::now()';

    const params: Record<string, unknown> = {
      memoryId,
      namespace,
      content: input.content,
      contentHash,
      memoryType: input.memoryType,
      sourceType: input.source?.type || 'api',
      sessionId: input.source?.sessionId || null,
      documentId: input.source?.documentId || null,
      agentId: input.source?.agentId || null,
      confidence: input.confidence ?? 1.0,
      salience,
      decayRate,
      tags: input.tags || [],
      entities: (input.entities || []).map((e) => ({
        name: e.name,
        type: e.type,
        confidence: e.confidence,
      })),
      signals: (input.signals || []).map((s) => ({
        keyword: s.keyword,
        weight: s.weight,
        extractedAt: s.extractedAt.toISOString(),
      })),
    };

    if (hasEmbedding) {
      params['embedding'] = Array.from(input.embedding!);
    }
    if (hasSourceTime) {
      params['sourceTimestamp'] = new Date(sourceTimeMs).toISOString();
    }

    const result = await this.withConflictRetry(() => this.db.query<[SurrealMemoryRecord[]]>(`
      CREATE memories CONTENT {
        memoryId: $memoryId,
        namespace: $namespace,
        content: $content,
        contentHash: $contentHash,
        memoryType: $memoryType,
        createdAt: time::now(),
        accessedAt: time::now(),
        version: 1,
        metadata: {
          source: {
            type: $sourceType,
            sessionId: $sessionId,
            documentId: $documentId,
            agentId: $agentId,
            timestamp: ${sourceTimeClause}
          },
          confidence: $confidence,
          salience: $salience,
          decayRate: $decayRate,
          lastDecayCalculation: time::now(),
          effectiveSalience: $salience,
          tags: $tags,
          entities: $entities,
          signals: $signals
        }${embeddingClause}
      }
    `, params));

    const createdArray = result[0] || [];

    if (!createdArray[0]) {
      throw new Error('Failed to create memory');
    }

    return this.recordToMemory(createdArray[0] as SurrealMemoryRecord);
  }

  async findById(id: MemoryId): Promise<Memory | null> {
    await this.connect();

    const result = await this.db.query<[SurrealMemoryRecord[]]>(
      `SELECT * FROM memories WHERE memoryId = $memoryId AND namespace = $namespace LIMIT 1`,
      { memoryId: id.id, namespace: id.namespace }
    );

    const records = result[0];
    if (!records || records.length === 0) {
      return null;
    }

    const memory = this.recordToMemory(records[0]!);

    this.bumpAccessed(() => this.db.query(
      `UPDATE memories SET accessedAt = $now WHERE memoryId = $memoryId AND namespace = $namespace`,
      { now: new DateTime(new Date()), memoryId: id.id, namespace: id.namespace }
    ));

    return memory;
  }

  /**
   * OPTIMIZATION: Batch fetch multiple memories instead of one query per id.
   * Eliminates the N+1 query problem in vectorSearch and findSimilar.
   *
   * A memory comes back once, also when its id is repeated in the request;
   * ids without a record are left out.
   */
  async findByIds(ids: MemoryId[]): Promise<Memory[]> {
    await this.connect();

    if (ids.length === 0) {
      return [];
    }

    // Each key once, so that a repeated id cannot come back from two chunks.
    const unique = [
      ...new Map(ids.map((id) => [JSON.stringify([id.namespace, id.id]), id])).values(),
    ];
    if (unique.length > FIND_BY_IDS_CHUNK) {
      // The engine returns the rows of one statement in the order of the
      // (memoryId, namespace) index. Chunks cut along that order line up to the
      // order one statement over all ids would give.
      unique.sort(
        (a, b) => compareText(a.id, b.id) || compareText(a.namespace, b.namespace)
      );
    }

    const memories: Memory[] = [];
    for (let start = 0; start < unique.length; start += FIND_BY_IDS_CHUNK) {
      const chunk = unique.slice(start, start + FIND_BY_IDS_CHUNK);

      const conditions = chunk.map((_, i) =>
        `(memoryId = $memoryId${i} AND namespace = $namespace${i})`
      ).join(' OR ');

      const params: Record<string, string> = {};
      chunk.forEach((id, i) => {
        params[`memoryId${i}`] = id.id;
        params[`namespace${i}`] = id.namespace;
      });

      const result = await this.db.query<[SurrealMemoryRecord[]]>(
        `SELECT * FROM memories WHERE ${conditions}`,
        params
      );

      const records = result[0] || [];
      if (records.length === 0) continue;
      for (const record of records) memories.push(this.recordToMemory(record));

      const now = new DateTime(new Date());
      this.bumpAccessed(() => this.db.query(
        `UPDATE memories SET accessedAt = $now WHERE ${conditions}`,
        { ...params, now }
      ));
    }

    return memories;
  }

  /** Ids of one namespace that end with `suffix`, at most `limit` of them. */
  async findIdsBySuffix(namespace: string, suffix: string, limit: number): Promise<string[]> {
    await this.connect();
    const result = await this.db.query<[{ memoryId: string }[]]>(
      `SELECT memoryId FROM memories WHERE namespace = $namespace AND string::ends_with(memoryId, $suffix) LIMIT $limit`,
      { namespace, suffix, limit }
    );
    return (result[0] ?? []).map((row) => row.memoryId);
  }

  async findByHash(hash: string, namespace: string): Promise<Memory | null> {
    await this.connect();

    const result = await this.db.query<[SurrealMemoryRecord[]]>(
      `SELECT * FROM memories WHERE contentHash = $hash AND namespace = $namespace LIMIT 1`,
      { hash, namespace }
    );

    const records = result[0];
    if (!records || records.length === 0) {
      return null;
    }

    return this.recordToMemory(records[0]!);
  }

  async update(id: MemoryId, input: UpdateMemoryInput): Promise<Memory | null> {
    await this.connect();

    const existing = await this.findById(id);
    if (!existing) {
      return null;
    }

    const now = new Date();
    const updates: Record<string, unknown> = {
      accessedAt: new DateTime(now),
      version: existing.version + 1,
    };

    if (input.content !== undefined) {
      updates['content'] = input.content;
      updates['contentHash'] = this.computeHash(input.content);
    }

    if (input.tags !== undefined) {
      updates['metadata.tags'] = input.tags;
    }

    if (input.entities !== undefined) {
      updates['metadata.entities'] = input.entities.map((e) => ({
        name: e.name,
        type: e.type,
        confidence: e.confidence,
      }));
    }

    if (input.signals !== undefined) {
      updates['metadata.signals'] = input.signals.map((s) => ({
        keyword: s.keyword,
        weight: s.weight,
        extractedAt: new DateTime(s.extractedAt),
      }));
    }

    if (input.invalidatedAt !== undefined) {
      updates['invalidatedAt'] = input.invalidatedAt ? new DateTime(input.invalidatedAt) : null;
    }

    if (input.salience !== undefined) {
      updates['metadata.salience'] = input.salience;
      updates['metadata.lastDecayCalculation'] = new DateTime(now);
      updates['metadata.effectiveSalience'] = input.salience;
    } else {
      // Decay processor path: persist the decayed value without resetting base salience.
      if (input.effectiveSalience !== undefined) {
        updates['metadata.effectiveSalience'] = input.effectiveSalience;
      }
      if (input.lastDecayCalculation !== undefined) {
        updates['metadata.lastDecayCalculation'] = new DateTime(input.lastDecayCalculation);
      }
    }

    const setClause = Object.entries(updates)
      .map(([key]) => `${key} = $${key.replace(/\./g, '_')}`)
      .join(', ');

    const params: Record<string, unknown> = {
      memoryId: id.id,
      namespace: id.namespace,
    };
    for (const [key, value] of Object.entries(updates)) {
      params[key.replace(/\./g, '_')] = value;
    }

    await this.withConflictRetry(() => this.db.query(
      `UPDATE memories SET ${setClause} WHERE memoryId = $memoryId AND namespace = $namespace`,
      params
    ));

    return this.findById(id);
  }

  /**
   * Writes or clears the row vector. Not part of the public update input:
   * only a content re-embed inside the memory service calls this.
   */
  async writeEmbedding(id: MemoryId, embedding: number[] | null): Promise<void> {
    await this.connect();
    await this.withConflictRetry(() => this.db.query(
      'UPDATE memories SET embedding = $embedding WHERE memoryId = $memoryId AND namespace = $namespace',
      {
        memoryId: id.id,
        namespace: id.namespace,
        embedding: embedding && embedding.length > 0 ? embedding : null,
      },
    ));
  }

  async delete(id: MemoryId): Promise<boolean> {
    await this.connect();

    // Delete relations and the memory atomically: a single transaction rolls back
    // both if either fails, so a partial failure can't leave a memory with its
    // relations silently removed (or vice versa). RETURN BEFORE on the memory
    // delete tells us whether a row existed.
    const result = await this.withConflictRetry(() => this.db.query<unknown[]>(
      `BEGIN TRANSACTION;
       DELETE FROM memory_relations WHERE (fromMemoryId = $memoryId AND fromNamespace = $namespace) OR (toMemoryId = $memoryId AND toNamespace = $namespace);
       DELETE FROM memories WHERE memoryId = $memoryId AND namespace = $namespace RETURN BEFORE;
       COMMIT TRANSACTION;`,
      { memoryId: id.id, namespace: id.namespace }
    ));

    // The embedded engine also returns a slot for BEGIN and COMMIT, a server
    // does not. The rows of the memory delete are the last list in either shape.
    const lists = result.filter((entry): entry is unknown[] => Array.isArray(entry));
    return (lists[lists.length - 1]?.length ?? 0) > 0;
  }

  /** Build the shared WHERE clause + params for search/count (keeps them in sync). */
  private buildSearchWhere(options: SearchOptions): { whereClause: string; params: Record<string, unknown> } {
    const conditions: string[] = [];
    const params: Record<string, unknown> = {};

    if (options.namespace) {
      conditions.push('namespace = $namespace');
      params['namespace'] = options.namespace;
    }
    if (options.memoryTypes && options.memoryTypes.length > 0) {
      conditions.push('memoryType IN $memoryTypes');
      params['memoryTypes'] = options.memoryTypes;
    }
    if (options.tags && options.tags.length > 0) {
      conditions.push('metadata.tags CONTAINSANY $tags');
      params['tags'] = options.tags;
    }
    if (options.minSalience !== undefined) {
      conditions.push('metadata.effectiveSalience >= $minSalience');
      params['minSalience'] = options.minSalience;
    }
    if (options.query) {
      conditions.push('string::contains(string::lowercase(content), string::lowercase($query))');
      params['query'] = options.query;
    }
    if (options.createdAfter) {
      conditions.push('createdAt >= $createdAfter');
      params['createdAfter'] = new DateTime(options.createdAfter);
    }
    if (options.asOf) {
      // Point-in-time: rows that existed AND were still current at `asOf`.
      conditions.push('createdAt <= $asOf');
      conditions.push('(invalidatedAt = NONE OR invalidatedAt = NULL OR invalidatedAt > $asOf)');
      params['asOf'] = new DateTime(options.asOf);
    } else if (!options.includeInvalidated) {
      // Default: only CURRENT facts — superseded memories stay stored (append-
      // only) but no longer surface in search.
      conditions.push('(invalidatedAt = NONE OR invalidatedAt = NULL)');
    }

    return { whereClause: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '', params };
  }

  /** Count memories matching the same filters as search() (ignoring limit/offset). */
  async countSearch(options: SearchOptions): Promise<number> {
    await this.connect();
    const { whereClause, params } = this.buildSearchWhere(options);
    const result = await this.db.query<[{ total: number }[]]>(
      `SELECT count() AS total FROM memories ${whereClause} GROUP ALL`,
      params
    );
    return result[0]?.[0]?.total ?? 0;
  }

  async search(options: SearchOptions): Promise<Memory[]> {
    await this.connect();

    const { whereClause, params } = this.buildSearchWhere(options);
    const limit = options.limit ?? 100;
    const offset = options.offset ?? 0;

    // Stable total order: secondary sort by id so offset/limit paging does not
    // drift when many rows share the same effectiveSalience (e.g. bulk inserts).
    const result = await this.db.query<[SurrealMemoryRecord[]]>(
      `SELECT * FROM memories ${whereClause} ORDER BY metadata.effectiveSalience DESC, id ASC LIMIT $limit START $offset`,
      { ...params, limit, offset }
    );

    const records = result[0] || [];
    const memories = records.map((r: SurrealMemoryRecord) => this.recordToMemory(r));

    if (options.includeRelations) {
      return Promise.all(memories.map((m: Memory) => this.loadRelations(m)));
    }

    return memories;
  }

  /**
   * Keyset page ordered by memory id. Writing salience or a vector does not
   * move a row across this cursor, so a full scan cannot skip or repeat rows.
   * The filters are the ones of search().
   */
  async listByMemoryId(options: {
    namespace?: string;
    afterMemoryId?: string;
    limit: number;
    includeInvalidated?: boolean;
    createdAfter?: Date;
    includeRelations?: boolean;
  }): Promise<Memory[]> {
    await this.connect();
    const { afterMemoryId, limit, includeRelations, ...filters } = options;
    const { whereClause, params } = this.buildSearchWhere(filters);
    const cursor = afterMemoryId ? `${whereClause ? 'AND' : 'WHERE'} memoryId > $afterMemoryId` : '';
    const result = await this.db.query<[SurrealMemoryRecord[]]>(
      `SELECT * FROM memories ${whereClause} ${cursor} ORDER BY memoryId ASC LIMIT $limit`,
      { ...params, ...(afterMemoryId ? { afterMemoryId } : {}), limit },
    );
    const memories = (result[0] || []).map((record) => this.recordToMemory(record));
    return includeRelations ? Promise.all(memories.map((memory) => this.loadRelations(memory))) : memories;
  }

  /**
   * All memories of one conversation/session (same source.sessionId) in
   * chronological order — the substrate for neighbor-turn context expansion.
   */
  async findBySession(namespace: string, sessionId: string, limit = 500): Promise<Memory[]> {
    await this.connect();
    const result = await this.db.query<[SurrealMemoryRecord[]]>(
      `SELECT * FROM memories WHERE namespace = $namespace AND metadata.source.sessionId = $sessionId ORDER BY createdAt ASC, id ASC LIMIT $limit`,
      { namespace, sessionId, limit }
    );
    return (result[0] || []).map((r) => this.recordToMemory(r));
  }

  async loadRelations(memory: Memory): Promise<Memory> {
    const result = await this.db.query<[SurrealRelationRecord[]]>(
      `SELECT * FROM memory_relations WHERE (fromMemoryId = $memoryId AND fromNamespace = $namespace) OR (toMemoryId = $memoryId AND toNamespace = $namespace)`,
      { memoryId: memory.id.id, namespace: memory.id.namespace }
    );

    const relations = (result[0] || []).map((r: SurrealRelationRecord) =>
      this.relationRecordToRelation(r)
    );

    return {
      ...memory,
      relations,
    };
  }

  async createRelation(
    fromMemory: MemoryId,
    toMemory: MemoryId,
    relationType: RelationType,
    strength: number = 1.0,
    bidirectional: boolean = false,
    metadata: Record<string, unknown> = {}
  ): Promise<MemoryRelation> {
    await this.connect();

    const relationId = ulid();
    const now = new Date();

    const record = {
      relationId,
      fromMemoryId: fromMemory.id,
      fromNamespace: fromMemory.namespace,
      toMemoryId: toMemory.id,
      toNamespace: toMemory.namespace,
      relationType,
      strength,
      bidirectional,
      metadata,
      createdAt: new DateTime(now),
    };

    await this.withConflictRetry(() => this.db.create(new Table('memory_relations')).content(record));

    return {
      id: relationId,
      fromMemory,
      toMemory,
      relationType,
      strength,
      bidirectional,
      metadata,
      createdAt: now,
    };
  }

  async findRelations(memoryId: MemoryId): Promise<MemoryRelation[]> {
    await this.connect();

    const result = await this.db.query<[SurrealRelationRecord[]]>(
      `SELECT * FROM memory_relations WHERE (fromMemoryId = $memoryId AND fromNamespace = $namespace) OR (toMemoryId = $memoryId AND toNamespace = $namespace)`,
      { memoryId: memoryId.id, namespace: memoryId.namespace }
    );

    return (result[0] || []).map((r: SurrealRelationRecord) => this.relationRecordToRelation(r));
  }

  /**
   * The relations of a list of memories of one namespace, per memory id: what
   * `findRelations` returns for each of them, read with one statement for up
   * to FIND_RELATIONS_CHUNK ids instead of one statement per id.
   *
   * Every requested id has an entry, empty when the memory has no relation. A
   * relation between two requested memories is listed under both. The other
   * end of a relation can be in another namespace; the caller decides whether
   * to follow it.
   */
  async findRelationsByIds(namespace: string, memoryIds: string[]): Promise<Map<string, MemoryRelation[]>> {
    await this.connect();

    const byId = new Map<string, MemoryRelation[]>();
    for (const id of memoryIds) byId.set(id, []);
    const ids = [...byId.keys()];

    const seen = new Set<string>();
    for (let start = 0; start < ids.length; start += FIND_RELATIONS_CHUNK) {
      // One subquery per end of a relation: each one filters a list of ids on
      // one indexed field, and a relation found at both ends is dropped below.
      const result = await this.db.query<[SurrealRelationRecord[]]>(
        `SELECT * FROM (SELECT * FROM memory_relations WHERE fromMemoryId IN $ids AND fromNamespace = $namespace), (SELECT * FROM memory_relations WHERE toMemoryId IN $ids AND toNamespace = $namespace)`,
        { ids: ids.slice(start, start + FIND_RELATIONS_CHUNK), namespace }
      );

      for (const record of result[0] || []) {
        // A relation with both ends in the list comes back from both subqueries, and from two chunks.
        if (seen.has(record.relationId)) continue;
        seen.add(record.relationId);
        const relation = this.relationRecordToRelation(record);
        const fromList = record.fromNamespace === namespace ? byId.get(record.fromMemoryId) : undefined;
        const toList = record.toNamespace === namespace ? byId.get(record.toMemoryId) : undefined;
        fromList?.push(relation);
        if (toList && toList !== fromList) toList.push(relation);
      }
    }

    return byId;
  }

  async deleteRelation(relationId: string): Promise<boolean> {
    await this.connect();

    const result = await this.db.query<[{ count: number }[]]>(
      `DELETE FROM memory_relations WHERE relationId = $relationId RETURN BEFORE`,
      { relationId }
    );

    return (result[0]?.length ?? 0) > 0;
  }

  async listNamespaces(): Promise<string[]> {
    await this.connect();

    const result = await this.db.query<[{ namespace: string }[]]>(
      `SELECT namespace FROM memories GROUP BY namespace`
    );

    return (result[0] || [])
      .map((r: { namespace: string }) => r.namespace)
      .filter((n): n is string => !!n)
      .sort();
  }

  async countMemories(namespace?: string): Promise<number> {
    await this.connect();

    const query = namespace
      ? `SELECT count() AS total FROM memories WHERE namespace = $namespace GROUP ALL`
      : `SELECT count() AS total FROM memories GROUP ALL`;

    const result = await this.db.query<[{ total: number }[]]>(
      query,
      namespace ? { namespace } : {}
    );

    return result[0]?.[0]?.total ?? 0;
  }
}
