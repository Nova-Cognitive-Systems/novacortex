-- Migration 00001_init: storage layer of the single-container server.
--
-- Memories, their relations, and the vector entries with both search legs:
-- an HNSW index for the dense leg and a BM25 full-text index for the lexical leg.
--
-- Parameter: {{dimension}} is the vector dimension reported by the embedding
-- probe. SurrealQL takes no bound parameter in an index definition, so the
-- migration runner replaces the placeholder with that integer before it runs
-- this file. The dimension is never read from the environment or from the user.
-- A later change of the dimension goes through the reindex of the vector store,
-- not through this file.
--
-- Every statement is idempotent. The names match what the core adapters expect
-- (packages/core/src/adapters/surrealdb.ts and vector-surreal.ts).

-- ============================================
-- Memories
-- ============================================

DEFINE TABLE IF NOT EXISTS memories SCHEMALESS;
DEFINE INDEX IF NOT EXISTS idx_memory_namespace ON TABLE memories COLUMNS namespace;
DEFINE INDEX IF NOT EXISTS idx_memory_type ON TABLE memories COLUMNS memoryType;
DEFINE INDEX IF NOT EXISTS idx_memory_hash ON TABLE memories COLUMNS contentHash;
DEFINE INDEX IF NOT EXISTS idx_memory_id_ns ON TABLE memories COLUMNS memoryId, namespace UNIQUE;
DEFINE INDEX IF NOT EXISTS idx_memory_ns_type ON TABLE memories COLUMNS namespace, memoryType;
DEFINE INDEX IF NOT EXISTS idx_memory_ns_salience ON TABLE memories COLUMNS namespace, metadata.effectiveSalience;
DEFINE INDEX IF NOT EXISTS idx_memory_ns_session ON TABLE memories COLUMNS namespace, metadata.source.sessionId;

-- ============================================
-- Memory relations
-- ============================================

DEFINE TABLE IF NOT EXISTS memory_relations SCHEMALESS;
DEFINE INDEX IF NOT EXISTS idx_relation_from ON TABLE memory_relations COLUMNS fromMemoryId, fromNamespace;
DEFINE INDEX IF NOT EXISTS idx_relation_to ON TABLE memory_relations COLUMNS toMemoryId, toNamespace;
DEFINE INDEX IF NOT EXISTS idx_relation_type ON TABLE memory_relations COLUMNS relationType;

-- ============================================
-- Vector entries (dense and lexical leg)
-- ============================================

-- One entry per embedded memory. `namespace` isolates entries: every read of
-- the vector store filters on it. `tokens` holds the tokenized text for the
-- full-text index, `vector` the embedding, `createdAt` epoch milliseconds.
DEFINE TABLE IF NOT EXISTS vector_entries SCHEMALESS;
DEFINE INDEX IF NOT EXISTS vector_entries_namespace ON TABLE vector_entries COLUMNS namespace;

-- The text is tokenized in the core (lowercase, stopwords, identifier-like
-- tokens kept), so the analyzer only splits on whitespace.
DEFINE ANALYZER IF NOT EXISTS nc_tokens TOKENIZERS blank;
DEFINE INDEX IF NOT EXISTS vector_entries_text ON TABLE vector_entries FIELDS tokens FULLTEXT ANALYZER nc_tokens BM25(1.2, 0.75);

DEFINE INDEX IF NOT EXISTS vector_entries_vector ON TABLE vector_entries FIELDS vector HNSW DIMENSION {{dimension}} DIST COSINE TYPE F32 EFC 200 M 16;
