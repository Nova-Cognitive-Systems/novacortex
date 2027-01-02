# Changelog

All notable changes to NovaCortex are documented here. Format based on
[Keep a Changelog](https://keepachangelog.com/); this project uses semantic versioning.

## [2.1.0] — 2027-01-02

### Changed
- Text search applies a default context cap of 10,000 tokens. `maxContextTokens: 0` turns the cap off. The cap drops appended neighbour turns and chunks, not the scored page.
- Text search resolves relative time expressions by default (`temporalBoost`).
- The local reranker ships the publisher int8 files `onnx/model_quint8_avx2.onnx` and refuses AMX tile permission before the runtime loads.

### Added
- LongMemEval harness: `--reader-max-tokens` sets the reader model output token limit
  (the official lane uses 8000 for `anthropic/claude-sonnet-5.6`).
- LongMemEval harness: `--provider-zdr` sends OpenRouter `provider.zdr` on reader and
  judge requests (zero data retention when the provider supports it).
- LongMemEval_S official full run with reader `anthropic/claude-sonnet-5.6`
  (`--reader-max-tokens 8000`, `--provider-zdr on`), judge `anthropic/claude-sonnet-4.5`,
  reader protocol v2 and official judge prompts, on main 24bfb56: **452/500 = 90.4%**,
  0 errors. This is the new published headline. Retrieval configuration, protocol and
  judge match the K.24 lane (411/500 = 82.2%); the gain is from the reader switch, not a
  retrieval change. Details in `docs/benchmarks/longmemeval.md` and
  `docs/releases/2.1.0.md`.

### Fixed
- LongMemEval harness: reader chat calls that reject the request or truncate output
  are recorded as errors (not silent blank answers); rejected or truncated items count
  as misses in `summary.accuracy`, which is correct answers over all questions, with
  `summary.errors` reported separately.
- LongMemEval harness: reject API responses that carry a top-level error beside
  `choices`.

## [2.0.1] — 2026-12-30

### Fixed
- Self-host image: the Debian base now installs `ca-certificates`. The embedded
  SurrealDB engine builds an HTTP client when it opens the database and needs the
  system CA bundle, which the previous Alpine base included and `bookworm-slim`
  does not. Without it the 2.0.0 image exits at startup with
  "An unexpected connection error occurred".

## [2.0.0] — 2026-12-30

### Added
- LongMemEval retrieval lane (K.18 to K.24): coverage measurement, a rerank stage with a local cross-encoder, reader protocol v2, official judge prompts, event time and context order, and one-hop relation expansion. A source time sent with a create is stored since K.22. The lane full run and its configuration are documented in `docs/benchmarks/longmemeval.md`. The published headline at release remained the v1.3.1 configuration (80.0%).

### Changed
- **Breaking:** Client packages (`@novacortex/cli`, `@novacortex/sdk`,
  `@novacortex/langgraph`, `@novacortex/vercel-ai`, `@novacortex/claude-code-hook`,
  and the `novacortex` Python package) are version **2.0.0** and target the NovaCortex
  shell REST API. Configure the base URL **including** the `/api/v1` prefix
  (for example `http://localhost:3001/api/v1`), not the legacy root-mounted routes.
- CLI, JavaScript SDK, LangGraph store, Vercel AI middleware, and the Claude Code
  hook use relative paths under that REST base (`/memories`, `/search`, `/auth/whoami`,
  and so on). Token handling is unchanged.
- **Breaking (Python SDK `novacortex` 2.0.0):** models and client methods aligned with
  shell responses — `MemoryListResponse` uses `offset` instead of `page`;
  `memories.list()` accepts `offset` (and maps deprecated `page` to offset) instead of
  sending `page`; `ImportResult.errors` is `list[str]` instead of `int`;
  `Document` exposes shell `mimeType` (not `mimetype`); `export_pmf()` gains
  `include_embeddings`.
- Saved CLI profiles that still point at a base URL **without** `/api/v1` will receive
  HTTP 404 from the shell until the profile URL is updated (for example via
  `novacortex auth login --url http://localhost:3001/api/v1`).

## [1.3.2] — 2026-07-08

### Changed
- Web UI: the instance root now goes straight to sign-in (already-authenticated
  sessions forward to the dashboard) — an instance is an app, not a brochure;
  the marketing landing (with its "Self-Host Free" CTA) no longer renders on
  customer/self-host instances.
- Web UI: app theme aligned with the NovaCortex brand — dark #0a0e17 default,
  #111827 cards, cyan primary/accent, magenta destructive, Outfit body +
  Chakra Petch display type (one look across novacortex.dev, the account
  area, and every instance).

## [1.3.1] — 2026-07-08

Accuracy features from the full LongMemEval miss analysis, deployment fixes
from real self-host installs, and the published benchmark trilogy.

### Added
- `expandTurns` search option: neighbor-turn context expansion per hit
  session (SurrealDB `findBySession` + namespace/sessionId index).
- `resolveToCurrent` search option: supersedes-chain tip resolution in
  results (deterministic, zero LLM at read time).
- `temporalReference` search option: `parseTemporal` anchoring for
  replayed/imported history.
- `docker-compose.gpu.yml`: NVIDIA GPU override for the Ollama local-AI
  sidecar (Unraid & generic Docker hosts).
- Benchmarks: LongMemEval_S published — 80.0% overall with gpt-4o AND
  gpt-5-mini readers (reader-saturated), 63.4% fully local on a 70W GPU
  (beats the 60.2% full-context GPT-4o baseline), 75.6% intelligence
  configuration at ~6x fewer context tokens; raw records in-repo.
- Benchmark harness: split judge endpoint (JUDGE_BASE_URL/JUDGE_API_KEY),
  GPT-5-family reader support, configurable vector size, wall-clock timing
  in the summary.

### Fixed
- Compose: SurrealDB now runs as root in the supported variants — unbreaks
  the documented upgrade path from pre-v1.3 deployments (root-owned appdata
  caused a RocksDB "Permission denied" crash loop).
- local-ai profile: Ollama context window raised to 16k
  (`OLLAMA_CONTEXT_LENGTH`, overridable) — the 4k default silently
  truncated retrieved-context prompts, which looked exactly like a
  retrieval failure; plus a 30m `OLLAMA_KEEP_ALIVE` default.

## [1.3.0] — 2026-07-04

v1.3 "Intelligence": the LLM-driven memory intelligence layer (opt-in, local-first)
plus its foundation — and the first published LongMemEval results
(65.6% overall / 99.2% retrieval recall@10 in the zero-LLM-tax substrate
configuration; see `docs/benchmarks/longmemeval.md`).

### Added
- **Memory intelligence layer** (opt-in via `LLM_MODEL`; works with any
  OpenAI-compatible endpoint including fully-local Ollama — `LLM_API_KEY`/`LLM_BASE_URL`
  fall back to the `OPENAI_*` pair):
  - **Fact extraction**: `POST /memories/ingest {messages[]}` distills conversation
    turns into discrete, self-contained memories with populated `memoryType`, `tags`,
    `entities`, `salience` and `confidence`. Async by default (202 + job status at
    `GET /memories/ingest/:jobId`) so writes never pay LLM latency; `wait=true` runs
    synchronously, `dryRun=true` previews the facts without storing.
  - **Update resolution, append-only ("provable memory")**: each new memory is judged
    against its nearest neighbors (one small LLM decision per pair — designed for
    small local models). Outcomes become TYPED EDGES: `supersedes` (+ an
    `invalidatedAt` stamp on the outdated fact), `contradicts`, `same_as`, or
    `related_to`. **Nothing is deleted or rewritten** — history stays queryable.
  - **MCP `memory_ingest` tool** with the same pipeline; MCP `session_end` now uses
    real LLM extraction (with the legacy length heuristic as fallback when no LLM is
    configured).
  - `/health` reports the intelligence status (`enabled`, `model`).
- **`invalidatedAt`** on memories: append-only supersession marker, settable via the
  update API; groundwork for point-in-time queries and read-path suppression.
- **Temporal read path** — the payoff of append-only resolution:
  - Default search (text and vector) now returns only **current** facts; superseded
    memories are filtered at the index level (Qdrant payload flag + SurrealDB truth).
    Opt out with `includeInvalidated: true`.
  - **Point-in-time queries**: `asOf` (ISO 8601) reconstructs what the store believed
    at that instant — created before `asOf` and not yet invalidated then.
  - **`GET /memories/:ns/:id/current`** + MCP tool **`memory_current`**: walk the
    supersedes chain from any (possibly outdated) memory to its newest version,
    returning the full chain. Deterministic, zero LLM at read time.
  - MCP `memory_search` marks superseded results with a `resolve via memory_current`
    hint when `includeInvalidated` is used.
  - Exports, `/stats`, and namespace deletion always see the full history (invalidated
    rows are never silently dropped).
- **PMF v1.1** (RFC PMF-001 updated): memory entries carry the optional `invalidated`
  timestamp; the canonical checksum now covers it; import restores the marker. Old
  v1.0 files remain importable (all historical checksum formulas accepted).
- **Hybrid retrieval (dense + BM25, server-side RRF fusion)**: text search now runs a
  semantic leg AND a lexical leg (BM25-style sparse vectors, IDF computed by Qdrant
  per deployment corpus — fully deterministic, no extra model) fused with Reciprocal
  Rank Fusion. Fixes the classic lexical-mismatch losses (IDs, names, error codes).
  New collections get it automatically; pre-v1.3 collections run
  `POST /memories/vectors/migrate-hybrid` once (streaming, constant-memory).
  `/health` reports `search.hybrid`; search responses report `mode: "hybrid"`.
- **Optional cross-encoder reranking**: point `RERANK_URL` at any TEI-compatible
  `/rerank` endpoint (e.g. a local `text-embeddings-inference` sidecar with
  bge/Qwen3-reranker — the privacy-first path) and text searches over-fetch and
  rerank the first page. Off by default; per-query opt-out via `rerank: false`.
- **Graph-aware ranking boost** (`graphBoost: true`): results that are hubs in the
  typed relation graph rank slightly higher — LLM-free, log-scaled edge degree.
- **Deterministic temporal query normalization** (`parseTemporal: true`):
  "yesterday", "last week", "3 days ago" → `createdAfter` filter, no LLM involved.
- **Progressive-disclosure wakeup**: MCP `memory_wakeup` accepts `depth: "index"` — a
  ~150-token one-line-per-memory index (`<id-suffix> [<type><salience>] <gist>`) to
  bootstrap coding-agent sessions cheaply; drill down with `memory_search`/
  `memory_recall`. Wakeup L2 now uses real (hybrid/semantic) retrieval.
- **Explainable recall**: search option `explain: true` attaches a per-result `trace`
  (retrieval mode, index score, salience, graph boost, recency blend, rerank score,
  supersession state) on REST `/search` and MCP `memory_search` — answers *why was
  this retrieved*.
- **MCP `memory_update`** (content/tags/entities/salience) with automatic re-embedding
  on content changes.
- **SDK parity**: Python SDK gains `update`, `relate`/`relations`, `current`,
  `ingest`(+`ingest_status`); JS SDK gains `memories.current`/`ingest`/`ingestStatus`.
- **`@novacortex/claude-code-hook`**: new package — a Claude Code SessionEnd hook that
  captures your coding sessions into NovaCortex via `/memories/ingest` (async, no
  session latency; pairs with `local-ai` for a fully-local pipeline).
- **`@novacortex/mcp`**: the MCP server is npx-packaged (`novacortex-mcp` bin).
- **LongMemEval_S benchmark harness** (`scripts/benchmark/longmemeval/`): reproducible
  two-configuration evaluation (substrate vs intelligence) with fixed reader/judge,
  per-category metrics, retrieval recall, latency and token reporting.
- **Local-AI compose profile**: `docker compose --profile local-ai up -d`
  starts an Ollama sidecar (default `nomic-embed-text`; add `qwen3:8b` for the
  intelligence layer via `OLLAMA_PULL`) so semantic search AND memory intelligence run
  fully on your own host — no memory text ever leaves your infrastructure.
  `scripts/gen-env.sh --local-embeddings` (search only) or `--local-ai` (search +
  intelligence) preconfigures the required env in one step.
- **Embedding dimension guard**: at startup the API probes the embedding endpoint and
  **fails loudly** when the model's vector dimension doesn't match `QDRANT_VECTOR_SIZE`
  (previously every background upsert failed silently). An unreachable endpoint only
  degrades to substring search and is reported. Escape hatch: `EMBEDDING_DIM_CHECK=off`.
- **Search-mode visibility**: `/health` now reports the active search mode
  (`semantic` vs `text`) plus embedding provider status; the Settings page shows it
  prominently — a silent substring fallback is no longer invisible.
- **License activation in the UI**: paste an `nclic.…` key on the Settings page
  (admin token required) instead of env-only activation. Activated licenses now carry
  the licensee email/expiry from the signed key payload.
- **Tier request limits enforced**: the advertised `api_rate_limit` tier feature
  (100/1000/10000 req/min) is now wired to a per-token limiter across the data-plane
  routes. Self-hosters can raise or disable it via `API_RATE_LIMIT` (`off`/`0`
  disables) — storage and retrieval remain unmetered.

### Fixed
- **`hybridSearch` text leg ignored the query**: the query string was never forwarded
  to the SurrealDB search, so the "text" contribution silently degenerated into a
  top-salience browse and fused unrelated memories into hybrid results.
- **Compose naming footgun**: `docker-compose.yml` is now the supported GHCR-image
  stack (the experimental Traefik variant moved to `docker-compose.traefik.yml`), so a
  plain `docker compose up -d` works. Dev scripts use the self-contained
  `docker-compose.dev.yml` directly.

## [1.2.1] — 2026-06-25

Public site + docs (Phase 4).

### Added
- **Public landing page** at `/` (was a redirect to `/login`) — wires the existing
  hero/canvas components, a feature grid, a self-host section and a footer.
- **Pricing page** at `/pricing` — Free / Pro / Enterprise tiers.
- README: documents PMF formats, OpenTelemetry, and the ed25519 licensing + issuer
  workflow (`gen-license-keypair.mjs` / `issue-license.mjs`) with a tier table.

### Fixed
- Self-host compose default image tag now tracks the release (was lagging at 1.1.1).

## [1.2.0] — 2026-06-25

Open-core licensing hardening (Phase 3, part 1). Stripe checkout will follow as a
separate (closed) billing service.

### Changed (breaking for license keys)
- **License keys are now ed25519-signed** instead of HMAC. The OSS build embeds
  only the public key, so it can verify keys offline but **cannot forge them** —
  issuance requires the private key, held solely by the issuer. The old HMAC
  scheme shipped a shared secret in the build, making keys forgeable; **all legacy
  `MS-*` keys (incl. the previously-leaked one) no longer validate.**
- Key format: `nclic.<base64url(payload)>.<base64url(signature)>`, with the tier,
  email, issued-at and optional expiry carried in the signed payload. Expiry is now
  enforced. Override the verification key with `NOVACORTEX_LICENSE_PUBKEY`.

### Added
- `scripts/gen-license-keypair.mjs` — generate an ed25519 signing keypair (private
  key written gitignored + `0600`; public key printed for embedding).
- `scripts/issue-license.mjs` — issue a signed key for an email/tier (issuer-only,
  reads the private key from `LICENSE_SIGNING_KEY` / `…_FILE` / `config/`).
- Tiers unchanged: unregistered (1 ns) · free (3) · pro (10, federation +
  priority support) · enterprise (unlimited). Pricing model: free self-host +
  one-time Pro unlock + Enterprise.

## [1.1.1] — 2026-06-25

Fixes from an adversarial multi-agent bug hunt over the v1.1.0 code (20 confirmed
findings; all verified and fixed except a deferred unique-index change).

### Security
- **Broken access control on `/memories`**: the router authenticated but never
  authorized, so read-only / narrow tokens could export, import, and delete all
  memory data. Now scope-enforced — reads require `memories:read`, writes/deletes
  require `memories:write`.
- **PMF integrity**: import now recomputes each memory's content hash and rejects
  any mismatch (tampered/corrupted content with an intact hash no longer imports
  silently); the checksum now also covers type, metadata and embeddings.
- PMF export password is **header-only** (`X-PMF-Password`) — the query-string
  fallback (which leaked into request logs) was removed.

### Fixed
- Exports (`/export`, `/pmf`, `/diff`) paginate fully instead of silently capping
  at 100k rows; `diff` pushes the `since` filter down to the store.
- NDJSON streaming export handles client disconnect + backpressure; the error
  handler no longer crashes when a response has already started.
- Encrypted PMF uses **async scrypt** (no event-loop blocking under load).
- Recency-weighted search over-fetches and normalizes recency on an absolute
  scale, so it works with pagination instead of breaking it.
- `includeRelations` hydration is parallelized (was a serial N+1); `GET /memories?includeRelations=false` is no longer coerced to `true`.
- Imported (PMF/chat) and bucket-uploaded memories are embedded directly, so they
  are semantically searchable even on large stores (was a global salience-capped rescan).
- Consolidation is idempotent (no duplicate `supersedes` edges / repeated salience
  halving on re-runs); decay processing pages over all memories, not just the top 1000.
- `delete` removes relations + memory in one transaction; `findByIds` accessed-time
  bump is best-effort; embedding cache no longer stores empty vectors.

### Internal
- Telemetry shutdown folded into the single graceful-shutdown path (final spans flushed).
- Unraid deploy default image tag tracks the current release.

## [1.1.0] — 2026-06-25

Roadmap v1.1 features plus polish from the deep test.

### Added
- **Binary PMF** export/import (MessagePack, `?format=binary`) — ~60% smaller than JSON.
- **Encrypted PMF** (AES-256-GCM, scrypt KDF) — `?encrypt=true` with the
  `X-PMF-Password` header; import auto-detects the `NCENC1` envelope.
- **Differential export** — `GET /memories/export/:ns/diff?since=<ISO>` for incremental backups.
- **Streaming export** — `GET /memories/export/:ns/stream` (NDJSON, constant memory).
- **OpenTelemetry** (opt-in) — set `OTEL_EXPORTER_OTLP_ENDPOINT` to emit traces; no-op otherwise.
- **Recency-weighted search** — `recencyWeight` (0..1) blends recency into ranking
  so the current fact can outrank an older, equally-similar one.
- **Relation hydration in search** — `includeRelations` surfaces contradicts/supersedes
  edges on results (conflict signal).
- **`same_as` relation type** for aliases / same-entity links.
- **Vector reconciliation** — `POST /processor/run {"task":"reconcile"}` removes orphaned
  Qdrant points (bounded + batched; `background:true` for large stores).
- Query-embedding **LRU cache** (repeated searches skip the embedding call).

### Fixed
- `/health` `stats.namespaces` listed `[null]` (queried the wrong column).
- Knowledge-base uploads now embed targeted chunks instead of a global rescan.
- Embedding generation has a concurrency guard (overlapping imports no longer pile up
  and saturate the process).

## [1.0.1] — 2026-06-25

Functional fixes from a large-scale deep test (1079 memories across 9 namespaces).

### Fixed
- **Pagination stability**: list queries now have a unique secondary sort (id), so
  paging no longer drifts/silently drops ~10% of rows when many memories share a
  salience. `GET /memories` also returns `total`, `limit`, `offset`.
- **`GET /memories?query=`** now actually filters by content substring (was a
  silent no-op because the route schema dropped the param).
- **PMF import** preserves the relation graph: endpoints are remapped through an
  id map (relations were 100% silently lost), supports a `targetNamespace`, and
  returns `relationsImported`. Malformed PMF bodies return 400, not 500.
- **Knowledge-base uploads** now embed each chunk, so uploaded documents are
  retrievable by semantic search.
- **Relation discovery** is namespace-scoped and bounded (no more 504 timeouts on
  large stores; no cross-namespace edges); `POST /processor/run` accepts
  `namespace` and `background`.
- **Referential integrity**: `POST /memories/relations` rejects empty/nonexistent
  endpoints (404/400) instead of creating dangling edges.
- **Transaction-conflict resilience**: SurrealDB writes retry on transient
  "read or write conflict" errors; accessed-time bumps are best-effort.
- Malformed JSON request bodies return 400 (not 500); `GET /memories?limit>100`
  is clamped instead of rejected.

### Internal
- Integration tests run sequentially (shared live DB); CI runs the API with the
  background processor disabled during tests.

## [1.0.0] — 2026-06-24

First clean, verified self-hosted (Apache-2.0) release.

### Added
- **End-to-end semantic search**: a shared `EmbeddingService` plus
  `MemoryService.searchByText()` embeds the query server-side and runs a vector
  search (transparent substring fallback when embeddings are disabled). Wired into
  the REST `POST /search` (`query` or `vector`), MCP `memory_search`, and the SDKs.
- **`@novacortex/sdk`** — official TypeScript/JavaScript client.
- **Python SDK** — semantic `search`, `namespaces`/`stats`/`whoami`.
- **Webhooks** — `PUT/GET/DELETE /webhooks`; HMAC-signed, retried delivery of
  `memory.created/updated/deleted` and `processor.completed`.
- **CI/CD** — GitHub Actions (lint, typecheck, tests against a live stack, image
  build, audit) and a tag-triggered multi-arch GHCR release pipeline.
- `scripts/gen-env.sh` to generate strong self-host secrets.

### Changed
- Unified SurrealDB/Qdrant/embedding configuration across the API, MCP server, and
  tests — MCP and the REST API now share the same namespace/database/collection by
  default (previously diverged, so memory written via one was invisible to the other).
- Relation-discovery default similarity threshold 0.75 → 0.6 (0.75 surfaced nothing
  on realistic paraphrased memories); `POST /processor/run` accepts a `threshold`.
- Self-host compose: secure-by-default (required secrets via `${VAR:?}`, no weak
  fallbacks), pinned multi-arch GHCR images, and bind-mounted data under `${APPDATA}`.
- Consolidation made real but **non-destructive** (links + salience demotion, no deletes).
- Licensed the open-source core under **Apache-2.0**.

### Fixed
- Decay is now persisted (was a no-op empty update).
- Qdrant `deleteByNamespace` returns the real deleted count; `vectorSearch` drops
  orphaned vectors instead of returning stub results; `deleteMemory` tolerates a
  failed Qdrant delete.
- `CORS_ORIGINS` is honored (was dead config); added process-level
  `unhandledRejection`/`uncaughtException` handlers and graceful shutdown.

### Security
- Removed live license-key files from version control (rotate the leaked key).
- Self-host stack no longer boots with `changeme` / `change-this-secret` defaults.
