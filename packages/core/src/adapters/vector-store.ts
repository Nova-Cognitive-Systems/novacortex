/**
 * Storage contract for vectors and their lexical index.
 *
 * One entry is addressed by its `id`, which is unique across the store. The
 * `namespace` of an entry isolates it: every read takes a namespace and never
 * returns an entry of another one.
 */
import type { Memory, MemoryId, SearchResult, VectorSearchOptions } from '../types/memory.js';

export interface VectorItem {
  id: string;
  namespace: string;
  /** Dense vector. An empty array stores the entry without a dense vector. */
  vector: number[];
  text: string;
  /**
   * Free metadata. `meta.createdAt` (Date, ISO string or epoch milliseconds)
   * sets the time of the entry; without it the time of the first write counts.
   */
  meta: Record<string, unknown>;
}

export type FilterScalar = string | number | boolean;

export interface FilterCondition {
  eq?: FilterScalar;
  /** Also matches entries that lack the field. */
  ne?: FilterScalar;
  /** The field equals one of the values. */
  in?: FilterScalar[];
  /** The field is an array that shares at least one value. */
  containsAny?: FilterScalar[];
  /**
   * The field is an array that shares no value with the list. Also matches
   * entries that lack the field. An empty list matches every entry.
   */
  containsNone?: FilterScalar[];
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
}

export interface Filter {
  /** Conditions on metadata fields, all of which must hold. A bare value means equality. */
  meta?: Record<string, FilterScalar | FilterCondition>;
  /** Inclusive lower bound on the time of the entry. */
  createdAfter?: Date;
  /** Inclusive upper bound on the time of the entry. */
  createdBefore?: Date;
}

export interface Hit {
  id: string;
  namespace: string;
  /** Cosine similarity for dense hits, BM25 score for lexical hits, 0 for time listings. */
  score: number;
  text: string;
  meta: Record<string, unknown>;
  createdAt: Date;
}

export interface DenseQuery {
  vector: number[];
  namespace: string;
  limit: number;
  filter?: Filter;
}

export interface LexicalQuery {
  text: string;
  namespace: string;
  limit: number;
  filter?: Filter;
}

export interface TimeQuery {
  namespace: string;
  /** Inclusive bounds on the time of the entry. */
  from?: Date;
  to?: Date;
  limit: number;
  filter?: Filter;
}

export interface ReindexOptions {
  /** New vector dimension, as reported by the embedding probe. */
  dimension?: number;
  /** Create the full-text index when the store was set up without it. */
  lexical?: boolean;
}

export interface ReindexResult {
  /** Entries in the store after the reindex. */
  entries: number;
  dimension: number | undefined;
  dimensionChanged: boolean;
  /** Present when the dimension changed: whether the reindex job was newly created. */
  job?: { created: boolean };
}

export interface VectorStore {
  upsert(items: VectorItem[]): Promise<void>;
  delete(ids: string[]): Promise<void>;
  /** Nearest entries of one namespace, best first. */
  denseSearch(q: DenseQuery): Promise<Hit[]>;
  /** Full-text matches of one namespace, best first. */
  lexicalSearch(q: LexicalQuery): Promise<Hit[]>;
  count(namespace?: string): Promise<number>;
  /** Entries of one namespace in a time range, newest first. */
  filterByTime(q: TimeQuery): Promise<Hit[]>;
  /**
   * Rebuilds the indexes. A changed dimension redefines the dense index, drops
   * the vectors of the old dimension and creates a reindex job.
   */
  reindex(options?: ReindexOptions): Promise<ReindexResult>;
}

export class VectorDimensionError extends Error {
  readonly expected: number;
  readonly actual: number;

  constructor(expected: number, actual: number) {
    super(`vector dimension ${actual} does not match the store dimension ${expected}`);
    this.name = 'VectorDimensionError';
    this.expected = expected;
    this.actual = actual;
  }
}

export interface Job {
  kind: string;
  /** Idempotency key: a second job with the same key is not created. */
  key: string;
  payload: Record<string, unknown>;
}

/** Where background work is announced. The durable job queue replaces the in-memory sink. */
export interface JobSink {
  enqueue(job: Job): Promise<{ created: boolean }>;
}

export class InMemoryJobSink implements JobSink {
  private readonly jobs = new Map<string, Job>();

  async enqueue(job: Job): Promise<{ created: boolean }> {
    if (this.jobs.has(job.key)) return { created: false };
    this.jobs.set(job.key, { kind: job.kind, key: job.key, payload: { ...job.payload } });
    return { created: true };
  }

  list(): Job[] {
    return [...this.jobs.values()];
  }
}

/** Limits the memory service puts on one index search. Not a search option of a caller. */
export interface MemorySearchScope {
  /** Leave out memories that carry one of these tags. */
  excludeTags?: string[];
}

/**
 * What the memory service needs from a vector index. `SurrealMemoryIndex`
 * provides it on the SurrealDB store.
 */
export interface MemoryVectorIndex {
  initialize(): Promise<void>;
  upsert(memory: Memory): Promise<void>;
  /**
   * Copies text and payload onto an existing entry. The stored vector is left
   * as it is. False when the entry does not exist.
   */
  refresh(memory: Memory): Promise<boolean>;
  delete(memoryId: MemoryId): Promise<boolean>;
  search(options: VectorSearchOptions): Promise<SearchResult[]>;
  hybridSearch(
    queryText: string,
    options: VectorSearchOptions,
    scope?: MemorySearchScope,
  ): Promise<{ results: SearchResult[]; hybrid: boolean }>;
  isSparseEnabled(): boolean;
  migrateToSparse(): Promise<{ migrated: number; alreadyHybrid: boolean }>;
  searchSimilar(memoryId: MemoryId, limit?: number, namespace?: string): Promise<SearchResult[]>;
  setInvalidated(memoryId: MemoryId, invalidatedAt: Date | null): Promise<boolean>;
  pointExists(memoryId: MemoryId): Promise<boolean>;
  getCollectionInfo(): Promise<{ vectorCount: number; indexedVectorCount: number; pointsCount: number }>;
  scrollAll(maxPoints?: number): Promise<{ pointId: string | number; memoryId: string; namespace: string }[]>;
  deletePoints(pointIds: (string | number)[]): Promise<void>;
  /** Releases the connection of the index, where it holds one. */
  close?(): Promise<void>;
}
