# NovaCortex

`main` is being rebuilt. The supported release is v1.3.2: https://github.com/Nova-Cognitive-Systems/novacortex/releases/tag/v1.3.2
The root Compose file on this branch starts the new single-process skeleton, not the v1.3.2 self-host stack.
Install the v1.3.2 tag until this rebuild is the supported release.

**Self-hosted, graph-native memory for AI agents.** Typed memories, semantic vector
search, a relation graph, a knowledge base, and native MCP — all running on your own
infrastructure. Use it from Claude/Cursor (MCP), the REST API, the CLI, or the
TypeScript / Python SDKs.

[![CI](https://github.com/Nova-Cognitive-Systems/novacortex/actions/workflows/ci.yml/badge.svg)](https://github.com/Nova-Cognitive-Systems/novacortex/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)

---

## What it is

NovaCortex gives your agents a persistent, queryable memory:

- **Memory types** — episodic, semantic, procedural, working — with salience & decay.
- **Semantic search** — the v2 shell embeds queries server-side and searches embedded
  SurrealDB vectors (built-in local model by default, or optional `EMBEDDING_URL`), with
  lexical fallback when embeddings are unavailable.
- **Relation graph** — typed edges (causes, supports, contradicts, supersedes, …); your
  agent asserts causal/typed links, NovaCortex stores and serves the graph.
- **Memory intelligence (opt-in)** — with any OpenAI-compatible LLM configured
  (`LLM_MODEL`, incl. fully-local Ollama), NovaCortex distills conversations into
  discrete memories (`/memories/ingest`, MCP `memory_ingest`) and resolves conflicts
  **append-only**: superseded facts get typed `supersedes` edges + an `invalidatedAt`
  stamp instead of being deleted — history stays queryable and auditable.
- **Knowledge base** — drop in documents, get auto-generated semantic memories.
- **Namespaces** — isolate memory per agent/project.
- **Portable (PMF)** — export/import the whole graph as JSON, binary MessagePack
  (~60% smaller), or AES-256-GCM-encrypted, with Merkle + content-hash integrity
  and differential/streaming variants. No lock-in.
- **Ops-ready** — scope-gated tokens, audit log, and webhooks (OpenTelemetry tracing
  is not part of the v2 shell quick path yet).
- **Interfaces** — MCP server, REST API (+ Swagger), CLI, `@novacortex/sdk` (TS) and
  `novacortex` (Python).

> **Open-core.** The self-hostable core in this repo is **Apache-2.0** (see [LICENSE](./LICENSE)).
> The free tier runs fully self-hosted with **no key**. Pro/Enterprise unlock more
> namespaces + federation via an **ed25519-signed license key** — the build embeds only
> the public key, so keys are verified offline and cannot be forged. See [pricing](#licensing--tiers).

## Quick start (self-host, ~10 min)

Requirements: Docker + Docker Compose. The root `docker-compose.yml` runs the **v2 shell**
as a single container on port **3001** — not the v1.3.2 multi-service stack.

```bash
git clone https://github.com/Nova-Cognitive-Systems/novacortex.git
cd novacortex
docker compose up -d --build
curl -sf --retry 30 --retry-delay 2 --retry-all-errors http://localhost:3001/health
```

On first start the process writes secrets and an admin token under `/data` inside the
container (Docker named volume `novacortex-data`, mounted at `/data`). The generated
`nc_pat_…` token is printed **once** in the logs (`admin token:`) and stored in
`/data/admin-token`.

```bash
docker compose logs novacortex 2>&1 | grep 'admin token:'
# or inside the container:
docker compose exec -T novacortex cat /data/admin-token
```

- **REST API** — `http://localhost:3001/api/v1` (OpenAPI at `/api/v1/docs`)
- **MCP** — `http://localhost:3001/mcp` with `Authorization: Bearer <token>` (see below)
- **Smoke-tested walkthrough** — [`docs/novacortex-docs/quickstart.md`](./docs/novacortex-docs/quickstart.md)

Optional variables (`EMBEDDING_URL`, `NOVACORTEX_PUBLIC_URL`, …) are documented in
[`docs/novacortex-docs/configuration.md`](./docs/novacortex-docs/configuration.md).
Nothing is required beyond Docker for a local first start.

See [`docs/novacortex-docs/configuration.md`](./docs/novacortex-docs/configuration.md) for
optional `EMBEDDING_URL` / `LLM_*` variables. Web UI login arrives in K.12.

## Privacy & embeddings (v2 shell)

NovaCortex stores and serves memory **on your infrastructure** inside the single
`novacortex` container. By default the shell uses the built-in local embedding model
(`EMBEDDING_MODEL`, default `builtin:local`). To send text to an external
OpenAI-compatible embeddings endpoint instead, set `EMBEDDING_URL` and `EMBEDDING_API_KEY`.
Optional chat endpoints use `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL`. Legacy
`OPENAI_*` and `QDRANT_*` names are ignored with a warning — they are not read by the v2
shell.

## Use it from an agent (MCP)

The server speaks MCP over HTTP (Streamable HTTP) at `/mcp`. A client needs two things:
the URL and a token. It needs no database address and no database password.

```json
{
  "mcpServers": {
    "novacortex": {
      "type": "http",
      "url": "http://localhost:3001/mcp",
      "headers": {
        "Authorization": "Bearer ${NOVACORTEX_TOKEN}"
      }
    }
  }
}
```

`.mcp.json` in this repo is the same document; Claude Code and Cursor read it. Put the
token into the environment variable `NOVACORTEX_TOKEN`, or write it into the header in
your own copy of the file. Do not commit a file that holds a token.

- **Token.** Read the first-start admin token from `/data/admin-token` inside the container,
  or create agent tokens with `POST /api/v1/tokens` (template `agent`). Reading tools need
  the scope `memories:read`, writing tools `memories:write`.
  Every request needs the token; without it the server answers 401.
- **Namespace.** A token that is bound to a namespace reads and writes only that
  namespace, in every tool. For a token that is not bound, the URL `/mcp/<namespace>/`
  does the same for one client: every call on that URL stays in `<namespace>`. Without
  either, a call works in the namespace it names, or in `default`; `memory_search`
  searches every namespace when it names none.
- **Search.** `memory_search` searches by meaning: the server embeds the note when it is
  stored and the query when it is searched. The answer names the mode that ran: `dense`,
  `hybrid` or `lexical`. `lexical` comes with a hint: the query could not be embedded, so
  only hits that contain its words are returned.
- **Errors.** A tool answers a problem with `{code, message, hint}`. The message names
  the parameter that is wrong.
- **Limits.** One JSON-RPC message per POST: a JSON array (a batch) is refused with 400,
  so every call counts against the request limit of the token. A search query has at
  most 4096 characters. A call holds at most 10,000 array items and object fields in
  total; `tags`, `entities` and `signals` take 100 items each and an `embedding` 8192
  numbers. An error names the first 10 problems and counts the rest.
- **Forgetting.** `memory_forget` deletes the content for good. The audit log keeps the
  id of the memory, a hash of the content, the time and the id of the token: no content.

Tools: `memory_store`, `memory_search` (`explain` adds a trace per hit), `memory_recall`
(by id or by the last 8 characters of an id), `memory_relate` (`supersedes` marks the old
version as no longer current), `memory_update`, `memory_forget`, `memory_export`,
`memory_current` (resolves a fact to its current version), `memory_status`,
`memory_wakeup` (`depth: "index"` returns one line per memory in about 150 tokens; drill
down on demand), `memory_ingest` and `session_*`. `memory_ingest` and the session tools
are listed and checked like the others, but answer `not_available` in this version.

A client that can only start a command, not open a URL, can use the stdio adapter. It is
deprecated and only forwards to the URL above, with the same token:
`NOVACORTEX_TOKEN=<token> node packages/shell/dist/mcp/stdio.js` (set
`NOVACORTEX_MCP_URL` for another address).

## SDKs

During the v2 rebuild, **install client libraries from this repository** (`packages/sdk-js`,
`packages/sdk-python`) rather than a published registry package. Release publishing is a
maintainer decision (Q-19).

```ts
import { NovaCortexClient } from '@novacortex/sdk';
const nc = new NovaCortexClient({ baseUrl: 'http://localhost:3001/api/v1', token });
await nc.memories.create({ content: 'The user prefers dark mode', memoryType: 'semantic', namespace: 'agent' });
const { data, mode } = await nc.search({ query: 'what does the user like?', namespace: 'agent' });
```

```python
from novacortex import NovaCortexClient
nc = NovaCortexClient("http://localhost:3001/api/v1", token)
nc.memories.create("The user prefers dark mode", namespace="agent")
res = nc.search("what does the user like?", namespace="agent")
```

## Development

```bash
npm ci
npm run build --workspace=packages/core
npm run build --workspace=packages/shell
NOVACORTEX_DATA_DIR="$(pwd)/.data/novacortex" npm run start --workspace=packages/shell
npm test
```

Client libraries: build `packages/sdk-js` / use `packages/sdk-python` from the workspace
(install from this repository until release publishing — Q-19).

Full developer/deploy docs live in [`docs/novacortex-docs`](./docs/novacortex-docs).

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Note that **every commit here must be authored
as `Nova-DevBot`** (`dev@novacognitive.com` or
`298337751+Nova-DevBot@users.noreply.github.com`) — CI rejects any other author. The full
rule lives in [AGENTS.md](./AGENTS.md).

## Deployment variants

- **`docker-compose.yml`** — supported v2 self-host path: one `novacortex` service on port
  **3001**, named volume `novacortex-data`, K.1 environment variables only.
- **`docker-compose.dev.yml`** — legacy multi-service development stack (v1.3.x); not the
  supported quickstart on `main` during the rebuild.
- Other compose overlays in this repo target historical v1.3.x layouts; use them only when
  working from the `v1.3.2` release tag.

## Licensing & tiers

| Tier | Price | Namespaces | Notable |
|------|-------|-----------|---------|
| **Free** (self-host) | $0 | 3 | Full engine, MCP/REST/SDK/CLI, PMF export/import |
| **Pro** | one-time unlock | 10 | Namespace federation, higher rate limits, priority support |
| **Enterprise** | custom | unlimited | SLA, onboarding & migration help |

The free tier needs no key. Pro/Enterprise keys are **ed25519-signed** and validated
offline against an embedded public key — set one via `LICENSE_KEY` or `POST /api/v1/license/activate`.

**Issuing keys (for the provider).** The build only *verifies* keys; minting requires the
private signing key, which never ships in the OSS image:

```bash
node scripts/gen-license-keypair.mjs            # writes config/.license-signing-key.pem (gitignored), prints the public key
# embed the printed public key via NOVACORTEX_LICENSE_PUBKEY (or DEFAULT_LICENSE_PUBKEY)
node scripts/issue-license.mjs --email you@example.com --tier pro   # prints a signed nclic.… key
```

(Stripe checkout is rolling out as a separate billing service; for now request Pro access
via GitHub Discussions.)

## Security

See [SECURITY.md](./SECURITY.md). On first start the v2 shell generates
`secrets.json` and the admin token under `NOVACORTEX_DATA_DIR` and refuses unsafe
permission bits unless `NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS=1`. To expose the API
cross-origin, set `CORS_ORIGINS`.

## License

[Apache-2.0](./LICENSE) for the open-source core. © 2026 Nova Cognitive Systems.

### Third-party components: storage

NovaCortex stores its data in [SurrealDB](https://surrealdb.com), as a server
container and as an embedded engine (`@surrealdb/node-native`). SurrealDB is **not**
Apache-2.0: the engine is licensed by SurrealDB Ltd. under the **Business Source
License 1.1**.

- **Additional Use Grant:** you may use the engine, but not as a "Database Service",
  that is an offering that gives third parties database functionality and lets them
  create, manage or control schemas or tables.
- **Change Date:** 2030-11-03 for the embedded engine (version 4.1); from then on
  that version is available under Apache-2.0.

NovaCortex uses SurrealDB internally behind its own memory API; its users never
control the database schema. If you redistribute NovaCortex or offer it as a
service, check that your use stays within the grant. Details: [NOTICE](./NOTICE).
