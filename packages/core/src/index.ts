// Types
export * from './types/memory.js';

// Adapters
export { SurrealDBAdapter, type SurrealDBConfig } from './adapters/surrealdb.js';
// The Qdrant adapter is exported as a type only: a value export would load the
// Qdrant client for every consumer, including the SurrealDB store path. The
// memory service loads the adapter itself when a caller uses the Qdrant path.
export type { QdrantAdapter, QdrantConfig } from './adapters/qdrant.js';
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
  type ResolveOptions,
} from './services/intelligence-service.js';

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
