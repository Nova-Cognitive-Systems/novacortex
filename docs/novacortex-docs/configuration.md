---
title: Configuration Reference
description: Environment variables read by the NovaCortex shell
---

# Configuration

The shell process reads the variables below and nothing else. Set them in the environment of the `novacortex` container. A variable that is not in these tables is not a shell setting.

`NOVACORTEX_DATA_DIR` holds generated secrets, the admin token, and later the database. On first start the process writes `<data>/secrets.json` and `<data>/admin-token` with mode 0600. A generated admin token is printed once in the start log. A token supplied by `NOVACORTEX_ADMIN_TOKEN` is not printed. `GET /health` never returns it.

## Core variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `NOVACORTEX_DATA_DIR` | no | `/data` | Directory for secrets, the admin token, and process data. |
| `NOVACORTEX_PORT` | no | `3001` | TCP port of the HTTP server. |
| `NOVACORTEX_PUBLIC_URL` | no | `""` | Public base URL. Empty until an operator sets it. |
| `NOVACORTEX_ADMIN_TOKEN` | no | — | Admin token. When set, it is written to the token file on every start and replaces a token already stored there. It must use the prefix `nc_pat_` and at least 16 following token characters. When unset, the first start generates one. |
| `EMBEDDING_MODEL` | no | `builtin:local` | Embedding model. The default is the built-in local model `Xenova/multilingual-e5-small`, with the prefixes `query: ` and `passage: `. The model needs about 1 GB of memory to start. |
| `EMBEDDING_URL` | no | — | Optional OpenAI-compatible embeddings endpoint. The value must not include userinfo, a query, or a fragment. |
| `NODE_ENV` | no | — | When the value is `production`, a missing pinned embedding model is downloaded into the data directory. Any other value does not download. |
| `EMBEDDING_API_KEY` | no | — | Optional key for `EMBEDDING_URL`. A value with a control character or a code point above U+00FF is rejected. |
| `LLM_BASE_URL` | no | — | Optional OpenAI-compatible chat endpoint. |
| `LLM_API_KEY` | no | — | Optional key for `LLM_BASE_URL`. |
| `LLM_MODEL` | no | — | Optional chat model name. |
| `CORS_ORIGINS` | no | `[]` | Comma-separated browser origins. Empty means none. |
| `LOG_LEVEL` | no | `info` | One of `debug`, `info`, `warn`, `error`. |
| `LICENSE_KEY` | no | — | Optional license key. The shell stores it and does not log it. |

## Feature variables

Later tickets add one row to this table and the same variable to the shell schema. The skeleton accepts none yet.

| Variable | Required | Default | Description |
|---|---|---|---|

## Legacy names

These names belonged to the previous multi-service stack. The shell does not read them. Each one that is set prints a single warning and names the variable to use instead. Startup continues.

| Legacy name | Use instead |
|---|---|
| `REDIS_URL` | `NOVACORTEX_DATA_DIR` |
| `SURREALDB_*` | `NOVACORTEX_DATA_DIR` |
| `QDRANT_*` | `NOVACORTEX_DATA_DIR` |
| `OPENAI_API_KEY` | `EMBEDDING_API_KEY` or `LLM_API_KEY` |
| `OPENAI_BASE_URL` | `EMBEDDING_URL` or `LLM_BASE_URL` |
| other `OPENAI_*` | no single replacement |
