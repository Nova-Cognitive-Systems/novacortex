---
title: 10-Minute Quickstart
description: Run NovaCortex with Docker Compose, connect MCP, and store your first memory
---

# 10-Minute Quickstart

This guide walks through a **fresh install** of the single-process NovaCortex shell: start the container, read the generated admin token, connect an MCP client, and store one memory. Every `bash smoke` block is exercised by `scripts/docs-smoke.mjs` against a clean volume.

No `.env` file is required for local Docker Compose. Optional variables are listed in the [configuration reference](./configuration.md) (K.1 table only).

---

## Prerequisites

| Requirement | Minimum | Notes |
|---|---|---|
| Docker | 24+ | [Install Docker](https://docs.docker.com/get-docker/) |
| Docker Compose | v2.20+ | Bundled with Docker Desktop |
| Node.js | 20+ | Runs the JSON checks in `bash smoke` blocks on the host |
| RAM | 4 GB | 8 GB recommended (local embedding model) |
| Disk | 5 GB | Data volume + image |

```bash smoke
docker --version
docker compose version
```

---

## Step 1 — Start NovaCortex

From the repository root:

```bash smoke
docker compose up -d --build
```

The compose file defines **one** service (`novacortex`) on port **3001**. Wait until the health endpoint answers:

```bash smoke
curl -sf --retry 30 --retry-delay 2 --retry-all-errors http://localhost:3001/health
```

On the **first start** the process writes `secrets.json` and `admin-token` under the data directory (mode `0600`) and prints the generated admin token **once** in the container logs. The file path inside the container is `/data/admin-token`.

```bash smoke
docker compose exec -T novacortex test -s /data/admin-token
```

Export the admin token for later smoke steps (REST and MCP):

```bash smoke
export NOVACORTEX_TOKEN="$(docker compose exec -T novacortex cat /data/admin-token | tr -d '\n')"
test -n "$NOVACORTEX_TOKEN"
```

Copy the token from the logs when you set one up manually:

```bash
docker compose logs novacortex 2>&1 | grep 'admin token:'
```

Do not commit a real token. Documentation uses a placeholder; the smoke runner substitutes it.

---

## Step 2 — Store your first memory (REST)

Replace the placeholder with your admin token (`nc_pat_…`). Salience is on a **0–10** scale. Memory ids are **ULID** strings.

```bash smoke
store="$(curl -sf -X POST http://localhost:3001/api/v1/memories \
  -H "Authorization: Bearer ${NOVACORTEX_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"content":"NovaCortex stores agent memory on your infrastructure","memoryType":"semantic","namespace":"default","tags":["quickstart"],"salience":8}')"
node -e "const j=JSON.parse(process.argv[1]);const id=typeof j.id==='string'?j.id:j.id&&j.id.id;if(typeof id!=='string'||!/^[0-9A-HJKMNP-TV-Z]{26}$/i.test(id))process.exit(1)" "$store"
```

List memories in the namespace:

```bash smoke
list="$(curl -sf "http://localhost:3001/api/v1/memories?namespace=default&limit=5" \
  -H "Authorization: Bearer ${NOVACORTEX_TOKEN}")"
node -e "const j=JSON.parse(process.argv[1]);if(!Array.isArray(j.data))process.exit(1)" "$list"
```

---

## Step 3 — Connect MCP

MCP is served at `/mcp` on the same origin. You need the **URL** and the **admin token**—no database URL or password.

Use the `.mcp.json` in the repository (or the snippet in [README.md](../../README.md)) and set `NOVACORTEX_TOKEN` in your environment:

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

With Claude Code or Cursor, export the token you read from `/data/admin-token`, then call `memory_store` with `memoryType` and optional `salience` (0–10). A minimal store:

```bash smoke
mcp="$(curl -sf -X POST http://localhost:3001/mcp \
  -H "Authorization: Bearer ${NOVACORTEX_TOKEN}" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"memory_store","arguments":{"content":"MCP quickstart probe","memoryType":"semantic","namespace":"default","salience":7}}}')"
node -e "
const raw=process.argv[1];
const line=raw.trim().split('\n').map((l)=>l.startsWith('data:')?l.slice(5).trim():l).filter(Boolean).pop()||raw;
const j=JSON.parse(line);
if(j.error)process.exit(1);
const r=j.result;
if(r&&r.isError===true)process.exit(1);
let payload=r;
if(r&&Array.isArray(r.content)&&r.content[0]&&r.content[0].text){
  try{payload=JSON.parse(r.content[0].text);}catch{process.exit(1);}
}
const id=payload&&payload.id;
if(typeof id!=='string'||!/^[0-9A-HJKMNP-TV-Z]{26}$/i.test(id))process.exit(1);
" "$mcp"
```

The response includes a ULID id when the call succeeds.

---

## SDKs (install from the repository)

Published npm/PyPI packages are not the supported install path during the v2 rebuild. **Install from the repository** (see [Development](../../README.md#development)) until a release is announced:

- TypeScript: build `packages/sdk-js` and import `@novacortex/sdk` from the workspace.
- Python: use `packages/sdk-python` in-tree.

This repository ships TypeScript and Python SDKs only. There is no Perl SDK in-tree; treat Q-19 as an open maintainer note for future packaging.

---

## What to read next

| Topic | Link |
|---|---|
| All environment variables | [Configuration](./configuration.md) |
| Authentication and tokens | [API Reference — Authentication](./api-reference/authentication.md) |
| MCP tools and scopes | [User Guide — Agents and Keys](./user-guide/agents-and-keys.md) |
| Production hardening | [Installation](./installation.md) |