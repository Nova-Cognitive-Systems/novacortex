/**
 * Memory Stack - Core Types
 *
 * DESIGN PRINCIPLES:
 * 1. Immutable memory objects (append-only)
 * 2. Versioning for all changes
 * 3. Temporal metadata for decay
 * 4. Graph relations as first-class citizens
 */

export interface MemoryId {
  readonly id: string;
  readonly namespace: string;
}

export interface MemoryCore {
  readonly id: MemoryId;
  readonly content: string;
  readonly contentHash: string;
  readonly memoryType: MemoryType;
  readonly createdAt: Date;
  readonly accessedAt: Date;
  readonly version: number;
  /**
   * Set when this memory stopped being the current truth (superseded by a newer
   * fact). Append-only semantics: the memory is never deleted or rewritten —
   * it is invalidated and stays queryable as history.
   */
  readonly invalidatedAt?: Date;
}

export enum MemoryType {
  EPISODIC = 'episodic',
  SEMANTIC = 'semantic',
  PROCEDURAL = 'procedural',
  WORKING = 'working',
}

export interface MemoryMetadata {
  readonly source: MemorySource;
  readonly confidence: number;
  readonly salience: number;
  readonly decayRate: number;
  readonly lastDecayCalculation: Date;
  readonly effectiveSalience: number;
  readonly tags: ReadonlyArray<string>;
  readonly entities: ReadonlyArray<Entity>;
  readonly signals: ReadonlyArray<Signal>;
}

export interface MemorySource {
  readonly type: 'conversation' | 'document' | 'api' | 'extraction';
  readonly sessionId?: string;
  readonly documentId?: string;
  readonly agentId?: string;
  readonly timestamp: Date;
}

export interface Entity {
  readonly name: string;
  readonly type: 'person' | 'organization' | 'location' | 'concept' | 'event';
  readonly confidence: number;
}

export interface Signal {
  readonly keyword: string;
  readonly weight: number;
  readonly extractedAt: Date;
}

export interface MemoryRelation {
  readonly id: string;
  readonly fromMemory: MemoryId;
  readonly toMemory: MemoryId;
  readonly relationType: RelationType;
  readonly strength: number;
  readonly bidirectional: boolean;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
}

export enum RelationType {
  CAUSES = 'causes',
  CAUSED_BY = 'caused_by',
  RELATED_TO = 'related_to',
  CONTRADICTS = 'contradicts',
  SUPPORTS = 'supports',
  SUPERSEDES = 'supersedes',
  PART_OF = 'part_of',
  REFERENCES = 'references',
  TEMPORAL_BEFORE = 'temporal_before',
  TEMPORAL_AFTER = 'temporal_after',
  // Aliases / same-entity links (e.g. a product and its codename).
  SAME_AS = 'same_as',
}

export interface Memory extends MemoryCore {
  readonly metadata: MemoryMetadata;
  readonly embedding?: number[];
  readonly relations: ReadonlyArray<MemoryRelation>;
}

/** Result of `updateMemory`. `reEmbedded` reports whether the content vector was rewritten. */
export interface MemoryUpdateResult extends Memory {
  readonly reEmbedded: boolean;
}

export interface PortableMemory {
  readonly formatVersion: '1.0';
  readonly exportedAt: Date;
  readonly memories: ReadonlyArray<Memory>;
  readonly relations: ReadonlyArray<MemoryRelation>;
  readonly checksum: string;
}

/**
 * PMF - Portable Memory Format v1.0
 *
 * NovaCortex's native format for complete memory graph portability.
 * Unlike JSON export, PMF preserves:
 * - Full graph topology with relation weights
 * - Embedding vectors for semantic continuity
 * - Namespace federation metadata
 * - Integrity verification via Merkle root
 *
 * RFC: https://novacortex.dev/rfc/pmf-001
 */
export interface PMFHeader {
  readonly magic: 'NCPMF';           // Magic bytes for format detection
  /** 1.1 adds the optional per-memory `invalidated` timestamp (append-only supersession). */
  readonly version: '1.0' | '1.1';
  readonly created: Date;
  readonly source: PMFSourceInfo;
  readonly integrity: PMFIntegrity;
}

export interface PMFSourceInfo {
  readonly namespace: string;
  readonly nodeId?: string;          // For federated exports
  readonly exportedBy?: string;      // Agent or user ID
  readonly description?: string;
}

export interface PMFIntegrity {
  readonly memoryCount: number;
  readonly relationCount: number;
  readonly embeddingDim: number;     // e.g. 1536 for OpenAI, 384 for MiniLM
  readonly merkleRoot: string;       // SHA-256 of sorted memory hashes
  readonly checksum: string;         // CRC32 of full payload
}

export interface PMFGraphMetadata {
  readonly nodes: number;
  readonly edges: number;
  readonly density: number;          // edges / (nodes * (nodes-1))
  readonly components: number;       // Number of disconnected subgraphs
  readonly avgDegree: number;        // Average relations per memory
  readonly hubNodes: string[];       // Top 5 most connected memory IDs
}

export interface PMFMemoryEntry {
  readonly id: string;
  readonly namespace: string;
  readonly content: string;
  readonly contentHash: string;
  readonly memoryType: MemoryType;
  readonly created: string;          // ISO 8601
  readonly accessed: string;         // ISO 8601
  readonly version: number;
  /** ISO 8601 — set when this fact was superseded (PMF v1.1, append-only history). */
  readonly invalidated?: string;
  readonly metadata: {
    readonly confidence: number;
    readonly salience: number;
    readonly decayRate: number;
    readonly effectiveSalience: number;
    readonly tags: ReadonlyArray<string>;
    readonly entities: ReadonlyArray<Entity>;
    readonly signals: ReadonlyArray<Signal>;
    readonly source: MemorySource;
  };
  readonly embedding?: number[];     // Optional, can be large
}

export interface PMFRelationEntry {
  readonly id: string;
  readonly from: string;             // Memory ID
  readonly fromNs: string;           // Namespace
  readonly to: string;               // Memory ID
  readonly toNs: string;             // Namespace
  readonly type: RelationType;
  readonly strength: number;
  readonly bidirectional: boolean;
  readonly metadata?: Record<string, unknown>;
  readonly created: string;          // ISO 8601
}

export interface PortableMemoryFormat {
  readonly header: PMFHeader;
  readonly graph: PMFGraphMetadata;
  readonly memories: ReadonlyArray<PMFMemoryEntry>;
  readonly relations: ReadonlyArray<PMFRelationEntry>;
}

// Input types for creating memories
export interface CreateMemoryInput {
  content: string;
  memoryType: MemoryType;
  namespace?: string;
  tags?: string[];
  entities?: Entity[];
  signals?: Signal[];
  source?: Partial<MemorySource>;
  confidence?: number;
  salience?: number;
  decayRate?: number;
  embedding?: number[];
}

export interface UpdateMemoryInput {
  content?: string;
  tags?: string[];
  entities?: Entity[];
  signals?: Signal[];
  salience?: number;
  /**
   * Decay-adjusted salience. Set by the background decay processor to persist
   * the time-decayed value WITHOUT resetting the base `salience`. When `salience`
   * is provided, it takes precedence and resets `effectiveSalience` to match.
   */
  effectiveSalience?: number;
  /** Timestamp of the last decay recalculation (set alongside effectiveSalience). */
  lastDecayCalculation?: Date;
  /**
   * Mark the memory as no longer current (append-only supersession) or clear
   * the mark with null. Set by the resolution engine when a newer memory
   * supersedes this one.
   */
  invalidatedAt?: Date | null;
}

export interface SearchOptions {
  query?: string;        // content substring search
  namespace?: string;
  memoryTypes?: MemoryType[];
  tags?: string[];
  limit?: number;
  offset?: number;
  minSalience?: number;
  includeRelations?: boolean;
  /** Only memories created at/after this instant (pushed down to the store). */
  createdAfter?: Date;
  /**
   * 0..1 blend of recency into the ranking score (0 = pure relevance, default).
   * Helps surface the *current* fact when older and newer memories are similarly
   * relevant (e.g. a value that changed over time).
   */
  recencyWeight?: number;
  /**
   * Include memories that were superseded/invalidated (default false: search
   * returns only CURRENT facts — the payoff of append-only resolution).
   */
  includeInvalidated?: boolean;
  /**
   * Point-in-time query: return the store as it was believed at this instant —
   * memories created at/before `asOf` and not yet invalidated at `asOf`.
   * Implies looking past later invalidations (independent of includeInvalidated).
   */
  asOf?: Date;
  /**
   * Cross-encoder reranking of the candidate pool (needs an enabled rerank
   * provider). Defaults to ON when a provider is enabled; set false to opt
   * out per query. Applied only to text-query searches at offset 0, before
   * the cut to `limit`; neighbour turns and relations are added after it.
   */
  rerank?: boolean;
  /**
   * Number of candidates the rerank provider scores. Default: three times
   * `limit`, between 20 and 50. Always at least `limit` and at most 100.
   * A value that is not a positive integer is ignored. Has no effect on a
   * search that is not reranked.
   */
  rerankPool?: number;
  /**
   * LLM-free graph-aware boost: results that are hubs in the typed relation
   * graph rank slightly higher (log-scaled edge degree). Default off.
   */
  graphBoost?: boolean;
  /**
   * Deterministic temporal normalization of the text query ("yesterday",
   * "last week", "3 days ago" → createdAfter filter). Default off; explicit
   * createdAfter/asOf options always win.
   */
  parseTemporal?: boolean;
  /**
   * Explainable recall: attach a human-readable `trace` to each result
   * describing WHY it ranked where it did (retrieval mode, index score,
   * graph boost, recency blend, rerank score, supersession state).
   */
  explain?: boolean;
  /**
   * Neighbor-turn context expansion: for each hit that belongs to a session
   * (source.sessionId), also return up to N preceding and N following
   * memories of the same session (chronological, deduplicated, clamped to 3).
   * Session-level retrieval is usually right even when the exact turn is not
   * in the page — this closes that gap without raising the ranking limit.
   */
  expandTurns?: number;
  /**
   * One-hop expansion over typed relations: for each ranked hit of the page,
   * also return up to N memories that a relation links to it (0..3, clamped;
   * default 0, off; a value that is not a number counts as 0). All relation
   * types except `supersedes` and `same_as`, in both directions. The linked
   * memories come after the neighbour turns, carry `via` and no `score`,
   * and are always of the namespace of their hit. At most 10 per search.
   */
  expandRelations?: number;
  /**
   * Profile group: the most profile memories (memories with the tag
   * `profile`) returned after the linked memories (0..20, clamped; default
   * 0, off; a value that is not a number counts as 0). With 1 or more,
   * profile memories are no candidates of the ranked page; one more hybrid
   * search with the same query reads them from the searched namespace. A
   * profile result carries `layer: 'profile'` and no `score`. Needs an
   * embedded text query: the substring fallback and a search by vector
   * ignore the option.
   */
  profile?: number;
  /**
   * Resolve superseded results to their CURRENT version: any result that
   * carries an incoming `supersedes` edge is replaced by the tip of its
   * supersedes chain (deduplicated). Deterministic, zero LLM at read time.
   */
  resolveToCurrent?: boolean;
  /**
   * Reference instant for `parseTemporal` (defaults to now). Essential when
   * querying replayed/imported history where "last week" must be interpreted
   * relative to the conversation's own timeline, not the wall clock.
   */
  temporalReference?: Date;
}

export interface VectorSearchOptions extends SearchOptions {
  vector: number[];
  scoreThreshold?: number;
}

/** Marks a result that `expandRelations` added: the relation that led to it. */
export interface RelationExpansionVia {
  /** Id of the ranked hit whose relation led to this result (the seed), whichever end of the relation it is. The hit is in the namespace of this result. */
  seedId: string;
  relationType: RelationType;
  /** `outgoing`: the relation points from the hit to this memory. `incoming`: from this memory to the hit. */
  direction: 'outgoing' | 'incoming';
}

export interface SearchResult {
  memory: Memory;
  score?: number;
  /** Present when the search ran with `explain: true` — why this result ranked here. */
  trace?: string[];
  /** Present on a memory that `expandRelations` added. Such a result has no `score`. */
  via?: RelationExpansionVia;
  /** Present on a memory of the profile group (`profile`). Such a result has no `score`. */
  layer?: 'profile';
}

// ---------------------------------------------------------------------------
// Intelligence layer (fact extraction + update resolution)
// ---------------------------------------------------------------------------

/** One conversation turn handed to the ingestion pipeline. */
export interface IngestMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  /** Optional speaker name (multi-party conversations). */
  name?: string;
  /** Optional ISO timestamp of the turn (improves temporal extraction). */
  timestamp?: string;
}

/** A discrete fact distilled from a conversation by the extraction step. */
export interface ExtractedFact {
  /** Self-contained statement, understandable without the conversation. */
  content: string;
  memoryType: MemoryType;
  tags: string[];
  entities: Entity[];
  /** 1..10 — how important this fact is to remember long-term. */
  salience: number;
  /** 0..1 — extraction confidence. */
  confidence: number;
}

/** The kinds of statement the profile extraction keeps. */
export type ProfileKind = 'preference' | 'habit' | 'fact';

/** One statement of a user about themselves, extracted from their own messages. */
export interface ProfileItem {
  /** One sentence in the third person, understood without the conversation. */
  statement: string;
  kind: ProfileKind;
  /** The passage of one user message that says it, as the model quoted it. */
  evidence: string;
  /** 0..1 — extraction confidence. */
  confidence: number;
  /** Index, in the messages given to the extraction, of the user message that holds the evidence. */
  messageIndex: number;
}

/** What `ingest` extracts from a conversation. */
export type ExtractKind = 'facts' | 'profile';

/** What the resolution step decided about a (new memory, existing memory) pair. */
export type ResolutionDecision =
  | 'supersedes' // the new memory is the current version of the old fact
  | 'contradicts' // both claim to be true but conflict — flag, keep both
  | 'duplicates' // same fact, differently worded
  | 'related' // same topic, no conflict
  | 'none';

export interface ResolutionOutcome {
  memory: MemoryId;
  candidate: MemoryId;
  decision: ResolutionDecision;
  reason: string;
}
