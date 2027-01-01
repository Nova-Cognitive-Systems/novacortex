// Types
export * from './types/memory.js';

// Adapters
export { SurrealDBAdapter, type SurrealDBConfig } from './adapters/surrealdb.js';
export {
  InMemoryJobSink,
  VectorDimensionError,
  type DenseQuery,
  type Filter,
  type FilterCondition,
  type FilterScalar,
  type Hit,
  type Job,
  type JobSink,
  type LexicalQuery,
  type MemoryVectorIndex,
  type ReindexOptions,
  type ReindexResult,
  type TimeQuery,
  type VectorItem,
  type VectorStore,
} from './adapters/vector-store.js';
export {
  SurrealMemoryIndex,
  SurrealVectorStore,
  type StoredEntry,
  type SurrealMemoryIndexOptions,
  type SurrealVectorStoreOptions,
} from './adapters/vector-surreal.js';

// Services
export {
  MemoryService,
  NamespaceLimitError,
  type MemoryServiceConfig,
  type NamespaceQuota,
  type RerankSelection,
  type ServiceHealth,
  type SurrealVectorStoreSelection,
} from './services/memory-service.js';
export {
  EmbeddingService,
  type EmbeddingServiceConfig,
} from './services/embedding-service.js';
export {
  LOCAL_MODEL_ID,
  downloadPinnedModel,
  embedLocal,
  probeLocal,
  redactSecrets,
  resolveLocalModelId,
} from './services/embedding-local.js';
export { LLMService, type LLMServiceConfig } from './services/llm-service.js';
export { RerankService, type RerankServiceConfig } from './services/rerank-service.js';
export {
  LOCAL_RERANK_BATCH,
  LOCAL_RERANK_DEFAULT_MODEL,
  LOCAL_RERANK_IDLE_MS,
  LOCAL_RERANK_MAX_THREADS,
  LOCAL_RERANK_MAX_TOKENS,
  LOCAL_RERANK_MODELS,
  LOCAL_RERANK_TIMEOUT_MS,
  LocalRerankProvider,
  downloadRerankModel,
  encodeRerankPair,
  localRerankActivity,
  localRerankDownloadTimeoutMs,
  resolveLocalRerankModel,
  type LocalRerankModel,
  type LocalRerankOptions,
  type LocalRerankScorer,
  type LocalRerankStats,
} from './services/recall/rerank-local.js';
export {
  RERANK_POOL_MAX,
  RERANK_TEXT_CHARS,
  RERANK_TIMEOUT_MS,
  rerankPoolSize,
  type RerankProvider,
  type RerankSkipReason,
} from './services/recall/rerank-stage.js';
export {
  buildSparseVector,
  lexicalIndexText,
  lexicalQueryTerms,
  tokenizeForSparse,
  type SparseVector,
} from './lib/sparse-text.js';
export { parseTemporalQuery, type ParsedTemporal } from './lib/temporal-parse.js';
export {
  IntelligenceService,
  type IngestOptions,
  type IngestResult,
  type ProfileExtraction,
  type ProfileIngestOptions,
  type ProfileIngestResult,
  type ResolveOptions,
} from './services/intelligence-service.js';
export {
  PROFILE_CHUNK_CHARS,
  PROFILE_EVIDENCE_MIN_CHARS,
  PROFILE_EXTRACTION_INSTRUCTIONS,
  PROFILE_EXTRACTION_INSTRUCTIONS_HASH,
  PROFILE_GROUP_MAX,
  PROFILE_ITEMS_PER_CHUNK,
  PROFILE_KINDS,
  PROFILE_MESSAGE_CAP_CHARS,
  PROFILE_SALIENCE,
  PROFILE_STATEMENT_MAX_CHARS,
  PROFILE_TAG,
  hasProfileTag,
  isProfileReply,
  normalizeEvidence,
  profileChunks,
  profileGroupSize,
  profileTags,
  readProfileReply,
  type ProfileChunk,
  type ProfileChunkMessage,
} from './services/profile/profile-extractor.js';

// Connection management
export {
  ConnectionManager,
  ConnectionPool,
  ConnectionState,
  acquireSurrealHandle,
  embeddedSurrealUrl,
  resolveSurrealEndpoint,
  type ConnectionConfig,
  type ConnectionEvents,
  type SurrealConnectionOptions,
  type SurrealEndpoint,
  type SurrealHandle,
} from './lib/connection-manager.js';

// PMF v1.1 codecs (binary MessagePack + AES-256-GCM encryption)
export {
  encodePmfBinary,
  decodePmfBinary,
  encryptPmf,
  decryptPmf,
  isEncryptedPmf,
} from './lib/pmf-codec.js';

// Centralized env → config resolution (shared by API, MCP server, tests)
export {
  CONFIG_DEFAULTS,
  resolveSurrealConfig,
  resolveQdrantConfig,
  resolveEmbeddingConfig,
  resolveLLMConfig,
} from './lib/env-config.js';
