---
title: NovaCortex Documentation
description: Complete reference for the NovaCortex AI Memory System
---

# NovaCortex

**NovaCortex** is a self-hosted, graph-native AI memory layer for autonomous agents and applications. It provides persistent, typed memory with vector search, namespace isolation, relation graphs, and a portable open standard for memory interchange.

NovaCortex runs as one process in one container: the REST API, the MCP endpoint and the Next.js web interface on one port, with an embedded SurrealDB database for memories, the relation graph and the vector index. All memory data stays within your own infrastructure. Embeddings are computed by a built-in local model by default, so no memory text leaves the server; set `EMBEDDING_URL` to use an OpenAI-compatible endpoint instead (see [Configuration](./configuration.md)).

## Architecture

```
Client (browser, agent, SDK, CLI)
    │
    │  port 3001
    ▼
novacortex container (one process)
    ├── Web UI          /
    ├── REST API        /api/v1
    ├── MCP endpoint    /mcp
    └── embedded SurrealDB (memories, graph, vectors)
            │
            ▼
        /data volume
```

One process owns all business logic and the database. There is no separate database, cache or proxy container. For internet exposure, put your own TLS reverse proxy in front of port 3001.

## Feature Summary

| Feature | Description |
|---|---|
| Memory Types | episodic, semantic, procedural, working |
| Vector Search | HNSW index in the embedded SurrealDB, with a BM25 lexical leg |
| Namespaces | Isolated memory contexts per agent or project |
| Relation Graph | Typed edges between memories with strength scores |
| Knowledge Base | Document buckets with automatic memory generation |
| Processor | Background relation discovery, decay, consolidation |
| PMF Export | Portable Memory Format — open RFC-001 standard |
| Federation | Cross-namespace memory sharing for multi-agent setups |
| MCP Server | Native Model Context Protocol integration |

## License Tiers

| Feature | Unregistered | Free | Pro | Enterprise |
|---|---|---|---|---|
| Namespaces | 1 | 3 | 10 | Unlimited |
| Federation | ✗ | ✗ | ✓ | ✓ |
| Custom API URL | ✗ | ✗ | ✗ | ✓ |
| Support | Community | Community | 48h email | 24h priority |

Tier is determined by the `LICENSE_KEY` environment variable. Without a key the system runs in **Unregistered** mode. Free and higher tiers require a valid license key obtained from [novacortex.ai](https://novacortex.ai).

## Core Concepts

### Memories

A memory is the fundamental unit of storage in NovaCortex. Every memory has:

- **content** — the raw text of the memory
- **type** — one of `episodic`, `semantic`, `procedural`, or `working`
- **namespace** — the isolation context the memory belongs to
- **tags** and **entities** — for filtering and entity extraction
- **confidence** and **salience** — floating-point scores (0–1) representing certainty and importance
- **decayRate** — how quickly salience decreases over time (higher = faster decay)
- **embeddingStatus** — whether the vector embedding has been generated (`pending`, `completed`, `failed`)

### Namespaces

Namespaces provide hard isolation between memory contexts. An agent operating in namespace `project-a` cannot read memories from namespace `project-b` unless a federation rule explicitly permits it. The `default` namespace is created automatically and cannot be deleted.

### Relations

Relations are typed, weighted edges between memories. Each relation has a `relationType` (e.g., `causes`, `supports`, `contradicts`) and a `strength` score from 0 to 1. Relations can be bidirectional. The Memory Processor discovers and creates relations automatically based on vector similarity.

### Vector Search

When a memory is stored, the server embeds it and writes the vector into the vector index of the embedded database. The memory is then searchable by meaning. The `/search` endpoint accepts a text query, which the server embeds, or a raw vector.

### Knowledge Base

Buckets are named containers for uploaded documents (TXT, MD, CSV, PDF, JSON). When the **Create Memories** option is enabled, each document chunk is converted into a `semantic` memory in the bucket's namespace, making document content retrievable through vector search.

### Memory Processor

The processor is a background service that runs periodically or on-demand. It handles:
1. Generating embeddings for new memories
2. Discovering semantic relations via cosine similarity
3. Applying salience decay to working memories
4. Consolidating near-duplicate memories (experimental)

### PMF — Portable Memory Format

PMF (RFC PMF-001) is an open, JSON-based interchange format for exporting and importing memory snapshots. It includes graph topology, optional vector embeddings, Merkle-tree integrity verification, and federation metadata. PMF files use the `.pmf.json` extension.

### MCP Server

NovaCortex serves the Model Context Protocol at `/mcp` on the same port as the REST API. It exposes memory tools directly to MCP-compatible clients such as Claude Code and Cursor. Agents can store, recall, search, and relate memories without writing HTTP calls.

## Quick Links

- [5-Minute Quickstart](./quickstart.md)
- [Full Installation Guide](./installation.md)
- [Install on Unraid](../../templates/unraid/README.md)
- [Unraid Community Apps](../unraid-community-apps.md)
- [Configuration Reference](./configuration.md)
- [User Guide — Dashboard](./user-guide/dashboard.md)
- [User Guide — Memories](./user-guide/memories.md)
- [User Guide — Profile Memory](./user-guide/profile-memory.md)
- [User Guide — Knowledge Base](./user-guide/knowledge-base.md)
- [User Guide — Graph View](./user-guide/graph-view.md)
- [User Guide — Namespaces](./user-guide/namespaces.md)
- [User Guide — Agents and Keys](./user-guide/agents-and-keys.md)
- [User Guide — Processor](./user-guide/processor.md)
- [User Guide — Settings](./user-guide/settings.md)
- [API Reference — Overview](./api-reference/overview.md)
- [API Reference — Authentication](./api-reference/authentication.md)
- [API Reference — Memories](./api-reference/memories.md)
- [API Reference — Search](./api-reference/search.md)
- [API Reference — Relations](./api-reference/relations.md)
- [API Reference — Namespaces](./api-reference/namespaces.md)
- [API Reference — Tokens](./api-reference/tokens.md)
- [API Reference — Export/Import](./api-reference/export-import.md)
- [API Reference — Processor](./api-reference/processor.md)
- [API Reference — Knowledge](./api-reference/knowledge.md)
- [API Reference — Federation](./api-reference/federation.md)
- [Enterprise — Overview](./enterprise/overview.md)
- [Enterprise — Licensing](./enterprise/licensing.md)
- [Enterprise — Federation](./enterprise/federation.md)
- [Enterprise — Custom API URL](./enterprise/custom-api-url.md)
- [SDK — Overview](./sdk/overview.md)
- [SDK — Python](./sdk/python.md)
- [SDK — Perl](./sdk/perl.md)
- [PMF Format Specification](./formats/pmf.md)
- [Roadmap](./roadmap.md)
