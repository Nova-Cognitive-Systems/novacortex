---
title: Configuration Reference
description: Environment variables for the rebuilt NovaCortex shell
---

# Configuration Reference

NovaCortex reads configuration from environment variables at process start. This document covers the **core variables** used by `packages/shell` on `main` while the stack is being rebuilt.

For the supported v1.3.2 release, see [GitHub releases](https://github.com/Nova-Cognitive-Systems/novacortex/releases/tag/v1.3.2) and the legacy compose files.

Set variables in your shell or in a `.env` file next to `docker-compose.yml` (optional `env_file`). The legacy `.env.example` at the repository root targets v1.3.2; for the rebuilt shell use the core variables table below.

## Core variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `NOVACORTEX_DATA_DIR` | Yes | — | Absolute path to the data directory (secrets, database files, uploads). In Docker, mount a volume at `/data` and set this to `/data`. |
| `NOVACORTEX_PORT` | Yes | — | TCP port the HTTP server listens on inside the container or host process. |
| `NOVACORTEX_PUBLIC_URL` | Yes | — | Public base URL used for links and callbacks (for example `https://memory.example.com`). |
| `NOVACORTEX_ADMIN_TOKEN` | No | generated on first start | Admin personal access token. When omitted, the shell writes a token to `<data>/admin-token` and prints it once in the start log. |
| `EMBEDDING_MODEL` | No | `local/default` | Embedding model identifier. Use a built-in local model name or the model name expected by `EMBEDDING_URL`. |
| `EMBEDDING_URL` | No | — | Optional OpenAI-compatible embeddings endpoint. When unset, the shell uses the built-in local embedding path. |
| `LLM_BASE_URL` | Yes | — | OpenAI-compatible LLM API base URL (for example `http://localhost:11434/v1`). |
| `LLM_API_KEY` | No | — | API key for `LLM_BASE_URL` when the provider requires one. |
| `LLM_MODEL` | Yes | — | Model name passed to the LLM provider. |
| `CORS_ORIGINS` | No | empty | Comma-separated list of allowed browser origins. Leave empty to disable cross-origin browser access. |
| `LOG_LEVEL` | No | `info` | Logging verbosity: `debug`, `info`, `warn`, or `error`. |
| `LICENSE_KEY` | No | — | Optional license key for paid tiers. Self-hosted installs can leave this unset. |

### Legacy variables

Variables such as `REDIS_URL`, `SURREALDB_*`, `QDRANT_*`, and `OPENAI_*` belong to the v1.3.2 stack. The rebuilt shell ignores them and prints a one-line warning pointing to the variables above. Startup does not abort.

### Secrets on disk

On first start the shell creates:

- `<NOVACORTEX_DATA_DIR>/secrets.json` — generated secrets (mode `0600`)
- `<NOVACORTEX_DATA_DIR>/admin-token` — admin personal access token (mode `0600`)

The admin token is also printed once in the start log. It is never exposed on `GET /health`.