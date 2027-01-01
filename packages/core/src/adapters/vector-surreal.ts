/**
 * VectorStore on SurrealDB: an HNSW index for the dense leg and a BM25
 * full-text index for the lexical leg, in one table next to the memories.
 *
 * Runs on the embedded engine (`surrealkv://<path>`) and against a remote
 * server. The connection comes from the connection manager, which owns it.
 */
import { RecordId, type SurrealSession } from 'surrealdb';
import {
  acquireSurrealHandle,
  type SurrealConnectionOptions,
  type SurrealHandle,
} from '../lib/connection-manager.js';
import { lexicalIndexText, lexicalQueryTerms } from '../lib/sparse-text.js';
import type { Memory, MemoryId, MemoryType, SearchResult, VectorSearchOptions } from '../types/memory.js';
import {
  InMemoryJobSink,
  VectorDimensionError,
  type DenseQuery,
  type Filter,
  type FilterCondition,
  type FilterScalar,
  type Hit,
  type JobSink,
  type LexicalQuery,
  type MemorySearchScope,
  type MemoryVectorIndex,
  type ReindexOptions,
  type ReindexResult,
  type TimeQuery,
  type VectorItem,
  type VectorStore,
} from './vector-store.js';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DEFAULT_TABLE = 'vector_entries';
const ANALYZER = 'nc_tokens';
const HNSW_M = 16;
const HNSW_EFC = 200;
const DEFAULT_SEARCH_EF = 256;
const UPSERT_CHUNK = 200;
const HIT_FIELDS = 'id, namespace, text, meta, createdAt';

export interface SurrealVectorStoreOptions {
  connection: SurrealConnectionOptions;
  /**
   * Vector dimension as reported by the embedding probe. Without it the store
   * uses the dimension of its existing index, or that of the first vector written.
   */
  dimension?: number;
  /** Table of this store (default `vector_entries`). */
  table?: string;
  /** `false` sets a new store up without the full-text index (dense leg only). */
  lexical?: boolean;
  /** Receives the reindex job of a dimension change. Default: an in-memory sink. */
  jobs?: JobSink;
  /** Candidate list size of a dense search (default 256). Higher is more exact and slower. */
  searchEf?: number;
}

interface EntryRow {
  id: RecordId;
  namespace: string;
  text: string;
  meta?: Record<string, unknown>;
  createdAt: number;
  dist?: number;
  score?: number;
  vector?: number[];
}

export interface StoredEntry extends Hit {
  vector?: number[];
}

function isCondition(value: FilterScalar | FilterCondition): value is FilterCondition {
  return typeof value === 'object' && value !== null;
}

function entryTime(meta: Record<string, unknown>): number | undefined {
  const raw = meta['createdAt'];
  if (raw instanceof Date) return raw.getTime();
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return undefined;
}

function plainMeta(meta: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(meta ?? {})) as Record<string, unknown>;
}

function isRetryable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /conflict|can be retried|failed transaction/i.test(message);
}

export class SurrealVectorStore implements VectorStore {
  readonly jobs: JobSink;
  private readonly options: SurrealVectorStoreOptions;
  private readonly table: string;
  private handle: SurrealHandle | null = null;
  private opening: Promise<void> | null = null;
  private dim: number | undefined;
  private lexical = false;

  constructor(options: SurrealVectorStoreOptions) {
    const table = options.table ?? DEFAULT_TABLE;
    if (!IDENTIFIER.test(table)) throw new Error(`invalid vector table name: ${table}`);
    if (options.dimension !== undefined) assertDimension(options.dimension);
    this.options = options;
    this.table = table;
    this.jobs = options.jobs ?? new InMemoryJobSink();
  }

  /** The dimension of the dense index, or undefined while no vector was ever written. */
  dimension(): number | undefined {
    return this.dim;
  }

  /** Whether the lexical leg exists (the full-text index). */
  hasLexicalIndex(): boolean {
    return this.lexical;
  }

  async connect(): Promise<void> {
    if (this.handle) return;
    this.opening ??= this.open().finally(() => {
      this.opening = null;
    });
    await this.opening;
  }

  private async open(): Promise<void> {
    const handle = await acquireSurrealHandle(this.options.connection);
    try {
      await this.initialize(handle.db);
    } catch (error) {
      await handle.release();
      throw error;
    }
    this.handle = handle;
  }

  async close(): Promise<void> {
    const handle = this.handle;
    this.handle = null;
    await handle?.release();
  }

  private get db(): SurrealSession {
    if (!this.handle) throw new Error('vector store is not connected');
    return this.handle.db;
  }

  private async initialize(db: SurrealSession): Promise<void> {
    const t = this.table;
    let indexes = await this.readIndexes(db);
    if (indexes === null) {
      // A new store gets both legs. An existing one keeps what it has, so a
      // store without the lexical leg stays dense-only until `reindex`.
      await db.query(
        `DEFINE TABLE IF NOT EXISTS ${t} SCHEMALESS; `
        + `DEFINE INDEX IF NOT EXISTS ${t}_namespace ON TABLE ${t} COLUMNS namespace;`,
      );
      if (this.options.lexical !== false) await this.defineLexicalIndex(db);
      indexes = (await this.readIndexes(db)) ?? {};
    }
    this.lexical = `${t}_text` in indexes;
    const dense = indexes[`${t}_vector`];
    const match = typeof dense === 'string' ? /HNSW\s+DIMENSION\s+(\d+)/i.exec(dense) : null;
    this.dim = match ? Number(match[1]) : undefined;

    const wanted = this.options.dimension;
    if (wanted !== undefined && wanted !== this.dim) {
      if (this.dim === undefined) await this.defineDenseIndex(db, wanted);
      else await this.changeDimension(db, wanted);
    }
  }

  /** Index definitions of the table by name, or null when the table does not exist. */
  private async readIndexes(db: SurrealSession): Promise<Record<string, unknown> | null> {
    const [info] = await db.query<[{ tables?: Record<string, unknown> }]>('INFO FOR DB');
    if (!info?.tables || !(this.table in info.tables)) return null;
    const [table] = await db.query<[{ indexes?: Record<string, unknown> }]>(`INFO FOR TABLE ${this.table}`);
    return table?.indexes ?? {};
  }

  private async defineLexicalIndex(db: SurrealSession): Promise<void> {
    const t = this.table;
    await db.query(`DEFINE ANALYZER IF NOT EXISTS ${ANALYZER} TOKENIZERS blank;`);
    const define = (keyword: string): string =>
      `DEFINE INDEX IF NOT EXISTS ${t}_text ON TABLE ${t} FIELDS tokens ${keyword} ANALYZER ${ANALYZER} BM25(1.2, 0.75);`;
    try {
      await db.query(define('FULLTEXT'));
    } catch {
      // Servers of the 2.x line call the same index SEARCH.
      await db.query(define('SEARCH'));
    }
    this.lexical = true;
  }

  private async defineDenseIndex(db: SurrealSession, dimension: number): Promise<void> {
    const t = this.table;
    await db.query(
      `DEFINE INDEX IF NOT EXISTS ${t}_vector ON TABLE ${t} FIELDS vector `
      + `HNSW DIMENSION ${dimension} DIST COSINE TYPE F32 EFC ${HNSW_EFC} M ${HNSW_M};`,
    );
    this.dim = dimension;
  }

  private async changeDimension(db: SurrealSession, dimension: number): Promise<{ created: boolean }> {
    const t = this.table;
    const from = this.dim;
    const entries = await this.countWith(db);
    await db.query(`REMOVE INDEX IF EXISTS ${t}_vector ON TABLE ${t};`);
    await db.query(`UPDATE ${t} SET vector = NONE WHERE vector != NONE RETURN NONE;`);
    this.dim = undefined;
    await this.defineDenseIndex(db, dimension);
    return this.jobs.enqueue({
      kind: 'reindex',
      key: `reindex:${t}:${from}:${dimension}`,
      payload: { table: t, fromDimension: from, toDimension: dimension, entries },
    });
  }

  async upsert(items: VectorItem[]): Promise<void> {
    if (items.length === 0) return;
    const db = this.db;

    let dimension = this.dim;
    for (const item of items) {
      if (typeof item.id !== 'string' || item.id.length === 0) throw new Error('vector entry needs an id');
      if (typeof item.namespace !== 'string' || item.namespace.length === 0) {
        throw new Error('vector entry needs a namespace');
      }
      if (item.vector.length === 0) continue;
      if (!item.vector.every((value) => typeof value === 'number' && Number.isFinite(value))) {
        throw new Error(`vector of entry ${item.id} has a non-finite value`);
      }
      dimension ??= item.vector.length;
      if (item.vector.length !== dimension) throw new VectorDimensionError(dimension, item.vector.length);
    }
    if (dimension !== undefined && this.dim === undefined) await this.defineDenseIndex(db, dimension);

    const now = Date.now();
    const rows = items.map((item) => ({
      id: new RecordId(this.table, item.id),
      namespace: item.namespace,
      text: item.text,
      tokens: lexicalIndexText(item.text),
      meta: plainMeta(item.meta),
      vector: item.vector.length > 0 ? item.vector : undefined,
      createdAt: entryTime(item.meta),
    }));
    for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
      const chunk = rows.slice(i, i + UPSERT_CHUNK);
      await this.withRetry(() => db.query(
        `FOR $r IN $rows { UPSERT $r.id SET namespace = $r.namespace, text = $r.text, tokens = $r.tokens, `
        + `meta = $r.meta, vector = $r.vector, createdAt = $r.createdAt ?? createdAt ?? $now, updatedAt = $now; };`,
        { rows: chunk, now },
      ));
    }
  }

  async delete(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const db = this.db;
    const records = ids.map((id) => new RecordId(this.table, id));
    await this.withRetry(() => db.query('FOR $id IN $ids { DELETE $id; };', { ids: records }));
  }

  async denseSearch(q: DenseQuery): Promise<Hit[]> {
    const db = this.db;
    const limit = Math.floor(q.limit);
    if (limit <= 0) return [];
    if (this.dim === undefined) return [];
    if (q.vector.length !== this.dim) throw new VectorDimensionError(this.dim, q.vector.length);

    const { clauses, params } = this.where(q.namespace, q.filter);
    const ef = Math.max(this.options.searchEf ?? DEFAULT_SEARCH_EF, limit * 2);
    const [rows] = await db.query<[EntryRow[]]>(
      `SELECT ${HIT_FIELDS}, vector::distance::knn() AS dist FROM ${this.table} `
      + `WHERE ${clauses.join(' AND ')} AND vector <|${limit},${ef}|> $q ORDER BY dist`,
      { ...params, q: q.vector },
    );
    const hits = (rows ?? []).map((row) => this.toHit(row, 1 - (row.dist ?? 1)));
    if (hits.length >= limit) return hits.slice(0, limit);

    // Fewer than `limit` from the index: either the namespace or filter holds
    // fewer entries, or the index filtered after the nearest-neighbour step.
    // The exact scan over the filtered entries settles it.
    const [exact] = await db.query<[EntryRow[]]>(
      `SELECT ${HIT_FIELDS}, vector::similarity::cosine(vector, $q) AS score FROM ${this.table} `
      + `WHERE ${clauses.join(' AND ')} AND vector != NONE ORDER BY score DESC LIMIT $limit`,
      { ...params, q: q.vector, limit },
    );
    return (exact ?? []).map((row) => this.toHit(row, row.score ?? 0));
  }

  async lexicalSearch(q: LexicalQuery): Promise<Hit[]> {
    const db = this.db;
    const limit = Math.floor(q.limit);
    const terms = lexicalQueryTerms(q.text);
    if (limit <= 0 || !this.lexical || terms.length === 0) return [];

    const { clauses, params } = this.where(q.namespace, q.filter);
    // Any term may match; the score adds up the BM25 score of each term.
    const matches = terms.map((_, i) => `tokens @${i}@ $t${i}`).join(' OR ');
    const score = terms.map((_, i) => `search::score(${i})`).join(' + ');
    terms.forEach((term, i) => {
      params[`t${i}`] = term;
    });
    const [rows] = await db.query<[EntryRow[]]>(
      `SELECT ${HIT_FIELDS}, (${score}) AS score FROM ${this.table} `
      + `WHERE ${clauses.join(' AND ')} AND (${matches}) ORDER BY score DESC LIMIT $limit`,
      { ...params, limit },
    );
    return (rows ?? []).map((row) => this.toHit(row, row.score ?? 0));
  }

  async count(namespace?: string): Promise<number> {
    return this.countWith(this.db, namespace);
  }

  private async countWith(db: SurrealSession, namespace?: string): Promise<number> {
    const [rows] = await db.query<[{ total: number }[]]>(
      namespace === undefined
        ? `SELECT count() AS total FROM ${this.table} GROUP ALL`
        : `SELECT count() AS total FROM ${this.table} WHERE namespace = $ns GROUP ALL`,
      namespace === undefined ? {} : { ns: namespace },
    );
    return Number(rows?.[0]?.total ?? 0);
  }

  async filterByTime(q: TimeQuery): Promise<Hit[]> {
    const db = this.db;
    const limit = Math.floor(q.limit);
    if (limit <= 0) return [];
    const { clauses, params } = this.where(q.namespace, q.filter);
    if (q.from) {
      clauses.push('createdAt >= $from');
      params['from'] = q.from.getTime();
    }
    if (q.to) {
      clauses.push('createdAt <= $to');
      params['to'] = q.to.getTime();
    }
    const [rows] = await db.query<[EntryRow[]]>(
      `SELECT ${HIT_FIELDS} FROM ${this.table} WHERE ${clauses.join(' AND ')} `
      + `ORDER BY createdAt DESC, id DESC LIMIT $limit`,
      { ...params, limit },
    );
    return (rows ?? []).map((row) => this.toHit(row, 0));
  }

  async reindex(options: ReindexOptions = {}): Promise<ReindexResult> {
    const db = this.db;
    const t = this.table;
    let job: { created: boolean } | undefined;
    let dimensionChanged = false;

    if (options.dimension !== undefined && options.dimension !== this.dim) {
      assertDimension(options.dimension);
      if (this.dim === undefined) {
        await this.defineDenseIndex(db, options.dimension);
      } else {
        job = await this.changeDimension(db, options.dimension);
        dimensionChanged = true;
      }
    } else if (this.dim !== undefined) {
      await db.query(`REBUILD INDEX IF EXISTS ${t}_vector ON TABLE ${t};`);
    }

    if (this.lexical) {
      await db.query(`REBUILD INDEX IF EXISTS ${t}_text ON TABLE ${t};`);
    } else if (options.lexical) {
      await this.defineLexicalIndex(db);
    }

    return {
      entries: await this.countWith(db),
      dimension: this.dim,
      dimensionChanged,
      ...(job ? { job } : {}),
    };
  }

  /** Entries by id; ids that do not exist are left out. */
  async get(ids: string[], options: { withVector?: boolean } = {}): Promise<StoredEntry[]> {
    if (ids.length === 0) return [];
    const fields = options.withVector ? `${HIT_FIELDS}, vector` : HIT_FIELDS;
    const [rows] = await this.db.query<[EntryRow[]]>(
      `SELECT ${fields} FROM $ids`,
      { ids: ids.map((id) => new RecordId(this.table, id)) },
    );
    return (rows ?? []).filter((row) => row && row.id).map((row) => ({
      ...this.toHit(row, 0),
      ...(row.vector ? { vector: row.vector } : {}),
    }));
  }

  /**
   * Replaces the text and metadata of an entry. The vector column is not in
   * the statement, so a tags, salience or text change cannot restore an old vector.
   * False when the entry does not exist.
   */
  async patchEntry(id: string, entry: { text: string; meta: Record<string, unknown> }): Promise<boolean> {
    const db = this.db;
    const [rows] = await this.withRetry(() => db.query<[unknown[]]>(
      'UPDATE $id SET text = $text, tokens = $tokens, meta = $meta, updatedAt = $now RETURN id',
      {
        id: new RecordId(this.table, id),
        text: entry.text,
        tokens: lexicalIndexText(entry.text),
        meta: plainMeta(entry.meta),
        now: Date.now(),
      },
    ));
    return (rows ?? []).length > 0;
  }

  /** Merges fields into the metadata of an entry. False when the entry does not exist. */
  async patchMeta(id: string, patch: Record<string, unknown>): Promise<boolean> {
    const db = this.db;
    const [rows] = await this.withRetry(() => db.query<[unknown[]]>(
      'UPDATE $id MERGE { meta: $patch } RETURN id',
      { id: new RecordId(this.table, id), patch: plainMeta(patch) },
    ));
    return (rows ?? []).length > 0;
  }

  /** Entries across all namespaces in a stable order, for maintenance. */
  async list(options: { limit: number; start?: number }): Promise<Hit[]> {
    const [rows] = await this.db.query<[EntryRow[]]>(
      `SELECT ${HIT_FIELDS} FROM ${this.table} ORDER BY id ASC LIMIT $limit START $start`,
      { limit: options.limit, start: options.start ?? 0 },
    );
    return (rows ?? []).map((row) => this.toHit(row, 0));
  }

  private toHit(row: EntryRow, score: number): Hit {
    return {
      id: String(row.id.id),
      namespace: row.namespace,
      score,
      text: row.text,
      meta: row.meta ?? {},
      createdAt: new Date(Number(row.createdAt)),
    };
  }

  /** The namespace condition is always first: no read crosses namespaces. */
  private where(namespace: string, filter?: Filter): { clauses: string[]; params: Record<string, unknown> } {
    const clauses = ['namespace = $ns'];
    const params: Record<string, unknown> = { ns: namespace };
    let n = 0;
    const bind = (value: unknown): string => {
      const name = `f${n++}`;
      params[name] = value;
      return `$${name}`;
    };

    for (const [key, raw] of Object.entries(filter?.meta ?? {})) {
      if (!IDENTIFIER.test(key)) throw new Error(`invalid filter key: ${key}`);
      const field = `meta.${key}`;
      if (!isCondition(raw)) {
        clauses.push(`${field} = ${bind(raw)}`);
        continue;
      }
      if (raw.eq !== undefined) clauses.push(`${field} = ${bind(raw.eq)}`);
      if (raw.ne !== undefined) clauses.push(`${field} != ${bind(raw.ne)}`);
      if (raw.in !== undefined) clauses.push(`${field} IN ${bind(raw.in)}`);
      if (raw.containsAny !== undefined) clauses.push(`${field} CONTAINSANY ${bind(raw.containsAny)}`);
      if (raw.containsNone !== undefined && raw.containsNone.length > 0) {
        // An entry without the field holds none of the values.
        clauses.push(`(${field} = NONE OR ${field} CONTAINSNONE ${bind(raw.containsNone)})`);
      }
      if (raw.gt !== undefined) clauses.push(`${field} > ${bind(raw.gt)}`);
      if (raw.gte !== undefined) clauses.push(`${field} >= ${bind(raw.gte)}`);
      if (raw.lt !== undefined) clauses.push(`${field} < ${bind(raw.lt)}`);
      if (raw.lte !== undefined) clauses.push(`${field} <= ${bind(raw.lte)}`);
    }
    if (filter?.createdAfter) clauses.push(`createdAt >= ${bind(filter.createdAfter.getTime())}`);
    if (filter?.createdBefore) clauses.push(`createdAt <= ${bind(filter.createdBefore.getTime())}`);
    return { clauses, params };
  }

  private async withRetry<T>(fn: () => PromiseLike<T>, attempts = 5): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (error) {
        if (i >= attempts - 1 || !isRetryable(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** i + Math.floor(Math.random() * 25)));
      }
    }
  }
}

function assertDimension(dimension: number): void {
  if (!Number.isInteger(dimension) || dimension <= 0) {
    throw new Error(`invalid vector dimension: ${dimension}`);
  }
}

// ---------------------------------------------------------------------------
// Memory index on the store
// ---------------------------------------------------------------------------

/** Reciprocal rank fusion constant; the same weighting v1.3.2 fused with. */
const RRF_K = 2;
const SCROLL_PAGE = 256;

const entryId = (id: MemoryId): string => `${id.namespace}:${id.id}`;

export interface SurrealMemoryIndexOptions {
  connection: SurrealConnectionOptions;
  /** Vector dimension from the embedding probe; see `SurrealVectorStoreOptions.dimension`. */
  dimension?: number;
  table?: string;
  jobs?: JobSink;
}

/**
 * The vector index of the memory service on the SurrealDB store. One memory is
 * one entry: its content is the text, its embedding the vector.
 */
export class SurrealMemoryIndex implements MemoryVectorIndex {
  readonly store: SurrealVectorStore;

  constructor(options: SurrealMemoryIndexOptions) {
    this.store = new SurrealVectorStore(options);
  }

  async initialize(): Promise<void> {
    await this.store.connect();
  }

  async close(): Promise<void> {
    await this.store.close();
  }

  async upsert(memory: Memory): Promise<void> {
    if (!memory.embedding || memory.embedding.length === 0) {
      throw new Error('Memory must have an embedding for vector storage');
    }
    await this.store.upsert([
      {
        id: entryId(memory.id),
        namespace: memory.id.namespace,
        vector: memory.embedding,
        text: memory.content,
        meta: {
          memoryId: memory.id.id,
          memoryType: memory.memoryType,
          tags: [...memory.metadata.tags],
          salience: memory.metadata.effectiveSalience,
          createdAt: memory.createdAt.toISOString(),
          invalidated: !!memory.invalidatedAt,
          invalidatedAt: memory.invalidatedAt ? memory.invalidatedAt.toISOString() : null,
        },
      },
    ]);
  }

  async delete(memoryId: MemoryId): Promise<boolean> {
    await this.store.delete([entryId(memoryId)]);
    return true;
  }

  async refresh(memory: Memory): Promise<boolean> {
    return this.store.patchEntry(entryId(memory.id), {
      text: memory.content,
      meta: {
        memoryId: memory.id.id,
        memoryType: memory.memoryType,
        tags: [...memory.metadata.tags],
        salience: memory.metadata.effectiveSalience,
        createdAt: memory.createdAt.toISOString(),
        invalidated: !!memory.invalidatedAt,
        invalidatedAt: memory.invalidatedAt ? memory.invalidatedAt.toISOString() : null,
      },
    });
  }

  private filterFor(options: Omit<VectorSearchOptions, 'vector'>, scope: MemorySearchScope = {}): Filter {
    const meta: NonNullable<Filter['meta']> = {};
    if (options.memoryTypes && options.memoryTypes.length > 0) meta['memoryType'] = { in: options.memoryTypes };
    const tags: FilterCondition = {};
    if (options.tags && options.tags.length > 0) tags.containsAny = options.tags;
    if (scope.excludeTags && scope.excludeTags.length > 0) tags.containsNone = scope.excludeTags;
    if (tags.containsAny || tags.containsNone) meta['tags'] = tags;
    if (options.minSalience !== undefined) meta['salience'] = { gte: options.minSalience };
    // Superseded facts stay out by default. Point-in-time queries need past
    // facts, so they skip this and rely on the time-window filter after enrichment.
    if (!options.includeInvalidated && !options.asOf) meta['invalidated'] = { ne: true };
    return { meta };
  }

  /** Isolation is part of the store contract: a search without a namespace reads `default`. */
  private namespaceOf(options: { namespace?: string }): string {
    return options.namespace || 'default';
  }

  async search(options: VectorSearchOptions, scope?: MemorySearchScope): Promise<SearchResult[]> {
    const limit = options.limit ?? 10;
    const offset = options.offset ?? 0;
    const hits = await this.store.denseSearch({
      vector: options.vector,
      namespace: this.namespaceOf(options),
      limit: offset + limit,
      filter: this.filterFor(options, scope),
    });
    return hits
      .filter((hit) => options.scoreThreshold === undefined || hit.score >= options.scoreThreshold)
      .slice(offset, offset + limit)
      .map((hit) => ({ memory: hitToPartialMemory(hit), score: hit.score }));
  }

  isSparseEnabled(): boolean {
    return this.store.hasLexicalIndex();
  }

  /**
   * Dense and lexical legs fused with reciprocal rank fusion. Falls back to
   * plain dense search when the store has no lexical leg or the query has no
   * indexable tokens. Fused scores are rank-based, not cosine similarities.
   */
  async hybridSearch(
    queryText: string,
    options: VectorSearchOptions,
    scope?: MemorySearchScope,
  ): Promise<{ results: SearchResult[]; hybrid: boolean }> {
    if (!this.store.hasLexicalIndex() || lexicalQueryTerms(queryText).length === 0) {
      return { results: await this.search(options, scope), hybrid: false };
    }

    const limit = options.limit ?? 10;
    const offset = options.offset ?? 0;
    const namespace = this.namespaceOf(options);
    const filter = this.filterFor(options, scope);
    // Each leg over-fetches so fusion sees candidates beyond the final page.
    const prefetch = Math.max((offset + limit) * 3, 20);
    const [dense, lexical] = await Promise.all([
      this.store.denseSearch({ vector: options.vector, namespace, limit: prefetch, filter }),
      this.store.lexicalSearch({ text: queryText, namespace, limit: prefetch, filter }),
    ]);

    const fused = new Map<string, { hit: Hit; score: number }>();
    for (const leg of [dense, lexical]) {
      leg.forEach((hit, rank) => {
        const entry = fused.get(hit.id) ?? { hit, score: 0 };
        entry.score += 1 / (rank + RRF_K);
        fused.set(hit.id, entry);
      });
    }
    const results = [...fused.values()]
      .sort((a, b) => b.score - a.score)
      .slice(offset, offset + limit)
      .map(({ hit, score }) => ({ memory: hitToPartialMemory(hit), score }));
    return { results, hybrid: true };
  }

  /** Adds the lexical leg to a store that was set up without it. A no-op when it exists. */
  async migrateToSparse(): Promise<{ migrated: number; alreadyHybrid: boolean }> {
    if (this.store.hasLexicalIndex()) return { migrated: 0, alreadyHybrid: true };
    const { entries } = await this.store.reindex({ lexical: true });
    return { migrated: entries, alreadyHybrid: false };
  }

  async searchSimilar(memoryId: MemoryId, limit = 10, namespace?: string): Promise<SearchResult[]> {
    const id = entryId(memoryId);
    const [entry] = await this.store.get([id], { withVector: true });
    if (!entry?.vector) return [];
    const hits = await this.store.denseSearch({
      vector: entry.vector,
      namespace: namespace ?? memoryId.namespace,
      limit: limit + 1,
      filter: this.filterFor({}),
    });
    return hits
      .filter((hit) => hit.id !== id)
      .slice(0, limit)
      .map((hit) => ({ memory: hitToPartialMemory(hit), score: hit.score }));
  }

  async setInvalidated(memoryId: MemoryId, invalidatedAt: Date | null): Promise<boolean> {
    try {
      return await this.store.patchMeta(entryId(memoryId), {
        invalidated: !!invalidatedAt,
        invalidatedAt: invalidatedAt ? invalidatedAt.toISOString() : null,
      });
    } catch {
      return false;
    }
  }

  async pointExists(memoryId: MemoryId): Promise<boolean> {
    try {
      return (await this.store.get([entryId(memoryId)])).length > 0;
    } catch {
      return false;
    }
  }

  async getCollectionInfo(): Promise<{ vectorCount: number; indexedVectorCount: number; pointsCount: number }> {
    const total = await this.store.count();
    return { vectorCount: total, indexedVectorCount: total, pointsCount: total };
  }

  async scrollAll(maxPoints = 5000): Promise<{ pointId: string | number; memoryId: string; namespace: string }[]> {
    const out: { pointId: string | number; memoryId: string; namespace: string }[] = [];
    while (out.length < maxPoints) {
      const page = await this.store.list({ limit: Math.min(SCROLL_PAGE, maxPoints - out.length), start: out.length });
      for (const hit of page) {
        const memoryId = typeof hit.meta['memoryId'] === 'string' ? hit.meta['memoryId'] : '';
        out.push({ pointId: hit.id, memoryId, namespace: hit.namespace });
      }
      if (page.length < SCROLL_PAGE) break;
    }
    return out;
  }

  async deletePoints(pointIds: (string | number)[]): Promise<void> {
    await this.store.delete(pointIds.map((id) => String(id)));
  }
}

/** A partial memory from the index entry; the memory service enriches it from the memory table. */
function hitToPartialMemory(hit: Hit): Memory {
  const meta = hit.meta;
  const salience = typeof meta['salience'] === 'number' ? meta['salience'] : 0;
  const tags = Array.isArray(meta['tags']) ? meta['tags'].filter((tag): tag is string => typeof tag === 'string') : [];
  return {
    id: {
      id: typeof meta['memoryId'] === 'string' ? meta['memoryId'] : hit.id,
      namespace: hit.namespace,
    },
    content: hit.text,
    contentHash: '',
    memoryType: meta['memoryType'] as MemoryType,
    createdAt: hit.createdAt,
    accessedAt: hit.createdAt,
    version: 1,
    metadata: {
      source: { type: 'api', timestamp: hit.createdAt },
      confidence: 1.0,
      salience,
      decayRate: 30,
      lastDecayCalculation: hit.createdAt,
      effectiveSalience: salience,
      tags,
      entities: [],
      signals: [],
    },
    relations: [],
  };
}
