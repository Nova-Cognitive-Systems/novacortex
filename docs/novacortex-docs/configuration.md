---
title: Configuration Reference
description: Environment variables read by the NovaCortex shell
---

# Configuration

The shell schema reads the variables in the core and feature tables below and nothing else. Set them in the environment of the `novacortex` container. A name that is not in these two tables is not a shell setting.

`NOVACORTEX_DATA_DIR` holds generated secrets, the admin token, and later the database. On first start the process writes `<data>/secrets.json` and `<data>/admin-token` with mode 0600 and sets the data directory to mode 0700. It checks that each secret file is mode 0600 and owned by the process uid, and that the data directory is not group-writable or world-writable and is owned by the process uid. A generated admin token is printed once in the start log. A token supplied by `NOVACORTEX_ADMIN_TOKEN` is not printed. `GET /health` never returns it.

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

Later tickets add one row to this table and the same variable to the shell schema.

| Variable | Required | Default | Description |
|---|---|---|---|
| `NOVACORTEX_RUN_PROCESSOR` | no | `true` | When `true`, the shell starts the in-process memory processor (relation discovery, decay, optional consolidation). Set to `false` when a separate worker runs processing. |
| `NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS` | no | — | Set to `1` to start when a secret file is not mode 0600, the data directory is group-writable or world-writable, or the owner is not the process uid. Any other value is ignored and logged as ignored. When the value is `1`, every start logs a warning, including when permissions are already safe. This is not a core variable. |
| `NOVACORTEX_SESSION_TTL_MS` | no | `86400000` | Working-session time-to-live in milliseconds. Expired rows are swept on access, at startup, and periodically. |
| `NOVACORTEX_SESSION_NOW_MS` | no | — | Test and replay hook: fixes the session clock to this Unix epoch in milliseconds. Only when `NODE_ENV` is `test`. |
| `NOVACORTEX_SESSION_MAX_ACTIVE` | no | — | Cap of concurrently active working sessions per namespace (default 100). |
| `NOVACORTEX_SERVE_WEB` | no | `0` | `1` serves the web UI on the API port, next to `/api/v1`. `0` serves the API only. The container image sets `1`. Any other value stops startup. |
| `NOVACORTEX_WEB_DIR` | no | — | Directory of the web app. When unset, `packages/web` next to the shell package. It must hold a production build (`npm run build --workspace=packages/web`), and the shell user must be able to write to its `.next` directory. Without a build, startup stops. |
| `NOVACORTEX_WEB_DEV` | no | `0` | `1` runs the web UI as a Next.js development server instead of the production build. Only with `NOVACORTEX_SERVE_WEB=1`, and never when `NODE_ENV` is `production`. Any other value than `0` or `1` stops startup. |
| `RERANK_PROVIDER` | no | `off` | Reranker of the text search: `off`, `http` or `local`. When the variable is unset and `RERANK_URL` is set, the provider is `http`. `local` scores the candidates in the server process, see "Local reranker" below. Any other value stops startup. |
| `RERANK_URL` | no | — | Base URL of a rerank service for the provider `http` (`POST <url>/rerank`). The value must not include userinfo, a query, or a fragment. `RERANK_PROVIDER=http` without it stops startup. |
| `RERANK_MODEL` | no | — | With `http`: optional model name sent to the rerank service. With `local`: a model of the table under "Local reranker", by its id or the part after the slash; unset means the default model. Another name stops startup. |
| `RERANK_API_KEY` | no | — | Optional key for `RERANK_URL`. A value with a control character or a code point above U+00FF is rejected. |

The shell runs as one process in the Linux container. The check uses POSIX mode bits and the process uid. Windows is not a supported host for the shell. The same check still applies if the process is started there. A missing uid is unverifiable, and startup stops unless this variable is exactly `1`.

When the check fails, startup stops. The log names `secrets.json`, `admin-token`, or the data directory, and the mode or owner problem that was found. It does not include secret contents or the data directory path. A mode problem tells the operator to mount the volume so the bits are kept (for example `fmask=0177,dmask=0077`). An owner problem tells the operator to give the data directory and the secret files to the service user with chown, or to mount the volume with that uid and gid. A data directory owned by another user, including a root-owned group-writable directory, is refused. With this variable set to `1` the process logs a warning and leaves a directory it does not own untouched. A refused create removes only the temporary file. It does not remove `secrets.json` or `admin-token`. A file that already existed is left in place. When a secret file or the data directory could not be read or written, startup stops with that fact. The message does not recommend the opt-out, because the opt-out does not make the read or write succeed. On a volume without hard links, a failed rename removes the empty placeholder only when that file is still the one this process created. Any later error after that exclusive create does the same and reports the first error. A later start that finds an empty `secrets.json` or `admin-token` waits for the first start that created it. If that start does not finish, startup stops and says that the earlier first start did not finish.

### Local reranker

With `RERANK_PROVIDER=local` the text search reorders its candidates with a cross-encoder that runs on the CPU inside the server process. No second service is needed. The reranker is off by default.

| Model (`RERANK_MODEL`) | Languages | Download | Added memory |
|---|---|---|---|
| `cross-encoder/ms-marco-MiniLM-L6-v2` (default) | English only | 92 MB | about 200 MB |
| `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` | multilingual | 136 MB | about 430 MB |

**The default model is English-only.** It was trained on English text and ranks English queries and memories. A deployment with German or other non-English content sets `RERANK_MODEL=mmarco-mMiniLMv2-L12-H384-v1`. The measurement behind this choice is in `docs/benchmarks/longmemeval.md` (English benchmark, share of questions with every answer turn in the context at `limit` 10, 15 and 20): the English model reaches 77.4, 82.8 and 88.2 percent, the multilingual model 67.7, 77.4 and 81.7 percent, and the multilingual model is weaker on temporal-reasoning questions. The multilingual model is therefore the choice for other languages, not a better default for English. With the files and the input length the server ships (see the section "Local reranker" of that report), the same measurement gives 76.3, 82.8 and 86.0 percent for the English model. For the multilingual model it gives 76.3, 78.5 and 80.6 percent on a host that computes its 8-bit file correctly, and 72.0 to 73.1, 76.3 to 79.6 and 81.7 percent in three runs on the machine of the measurement, which does not (see the last paragraph of this section).

Model files. The models are not part of the image. On the first start with `local`, the server loads the pinned files of the selected model from `huggingface.co` into `<NOVACORTEX_DATA_DIR>/models/<model id>/` and checks every file against its pinned SHA-256. A file that does not match is deleted and named once in the log. Until the files are there and checked, a search keeps the order it has without a reranker. Files that are present and match are not requested again. On a host without internet access, place the files by hand; the names and the SHA-256 values are in `LOCAL_RERANK_MODELS` in `packages/core/src/services/recall/rerank-local.ts`:

- `/data/models/cross-encoder/ms-marco-MiniLM-L6-v2/tokenizer.json` and `/data/models/cross-encoder/ms-marco-MiniLM-L6-v2/onnx/model.onnx`
- `/data/models/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1/tokenizer.json` and `/data/models/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1/onnx/model_quint8_avx2.onnx`

Memory and time. The numbers in the table are the resident memory the loaded model adds to the server process, measured after searches with full candidate pools; the embedding model needs its own memory as before. With the embedding model and the reranker loaded the server process stayed below 1.5 GiB with either model. The multilingual model needs more than twice the memory of the default, because its vocabulary and its model file are larger: it added 421 and 430 MB in the measurement, the default 192 and 203 MB. Plan the memory of the container for that when you select it. The model is loaded on the first search, uses at most 4 threads, and is released after 10 minutes without a search; part of its memory stays with the process after that and is used again by the next load. A search that waits more than 3 seconds for the reranker keeps the order it has without one. On 4 cores the default model added 313 to 392 ms to the p95 of a search with the default `limit` 10, and 424 to 463 ms with `limit` 15: a search that asks for more results has a larger candidate pool, and the reranker scores every candidate. All measured numbers and the method of the memory measurement are in `docs/benchmarks/longmemeval.md`.

Failures. A model file that is missing or does not match is checked again after a minute, and the search keeps its order until then. When the thread that runs the model ends with an error, reranking stays off until the server restarts; the log says so once per hour.

The multilingual model ships as an 8-bit file. Two things follow. The score of a candidate depends slightly on the other candidates that are scored in the same batch, so the same candidate can get a slightly different score in another search. And **on a virtual machine that does not keep the AMX register state of a thread, the scores of the multilingual model are not deterministic**: the same search can return its results in a different order the next time. On the machine of the measurement (a KVM guest on an Intel Xeon with AMX) 40 identical calls gave 8 different sets of scores on an idle machine and 26 under load, and the share of questions with every answer turn in the context at `limit` 10 was 3 to 4 points lower than on a sound host. No setting of the runtime turns this off. Bare-metal hosts, guests that keep the state and hosts without AMX are not affected. A deployment on an affected host that needs repeatable results uses the English model, or a reranker on another host behind `RERANK_URL`. `docs/benchmarks/longmemeval.md` (section "8-bit model files on virtual machines with AMX") has the measurements, including what the 32-bit file of the multilingual model would need. The English default is a 32-bit file and is not affected by either.

## Client and tooling variables

The shell does not read these names, and they are not part of its schema. They are read by programs that run next to the server and talk to it over HTTP. Set them in the environment of that program, not of the `novacortex` container.

| Variable | Read by | Required | Default | Description |
|---|---|---|---|---|
| `NOVACORTEX_TOKEN` | stdio adapter (`packages/shell/dist/mcp/stdio.js`), benchmark harness, MCP clients that fill the `.mcp.json` placeholder | yes | — | Bearer token for the server. The stdio adapter exits with status 1 without it, sends it in the `Authorization` header only and writes it to no stream. |
| `NOVACORTEX_MCP_URL` | stdio adapter | no | `http://localhost:3001/mcp` | URL of the MCP endpoint the adapter forwards to. Use `/mcp/<namespace>/` to keep the client in one namespace. The adapter is deprecated; a client that can open a URL uses the URL directly. |
| `NOVACORTEX_BENCH_TRANSPORT` | benchmark harness (`scripts/benchmark/adapters/shell.mjs`) | no | `rest` | `rest` or `mcp`. With `mcp` a run against the shell stores and searches through `memory_store` and `memory_search` on `/mcp`. Emptying the namespace and the readiness checks stay on REST. |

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
