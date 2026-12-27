---
title: Installation Guide
description: Installation reference for NovaCortex — one container, one port, one data volume
---

# Installation Guide

NovaCortex runs as **one container**. It holds the REST API, the MCP endpoint, the Web UI and the embedded database, listens on one port (3001) and keeps all data in one volume. There is no separate database, cache or proxy container.

For a first start in a few minutes, follow the [Quickstart](./quickstart.md). This page is the reference.

---

## Repository Structure

```
novacortex/
├── Dockerfile                       # The one image
├── docker-compose.yml               # The one Compose file: one service, one volume
├── .env.example                     # Optional settings, all commented out
├── ca_profile.xml                   # Unraid Community Apps repository profile
├── templates/unraid/                # Unraid install guide + Community Apps template
├── packages/
│   ├── core/                        # Memory engine and embedded storage
│   ├── shell/                       # The server process (REST, MCP, serves the Web UI)
│   ├── web/                         # Next.js Web UI
│   ├── cli/                         # Command-line client
│   └── sdk-js/, sdk-python/, ...    # Client libraries
└── docs/                            # This documentation
```

---

## Docker Compose

Requirements: Docker with the Compose plugin. The built-in embedding model needs about 1 GB of memory.

```bash
git clone https://github.com/Nova-Cognitive-Systems/novacortex.git
cd novacortex
docker compose up -d --build
curl -sf --retry 30 --retry-delay 2 --retry-all-errors http://localhost:3001/health
```

`docker-compose.yml` defines one service, `novacortex`, publishes port 3001 and mounts the named volume `novacortex-data` at `/data`.

The first start writes its secrets and an admin token into `/data`. The token is printed once in the log and stored in `/data/admin-token`:

```bash
docker compose exec -T novacortex cat /data/admin-token
```

| Address | What |
|---|---|
| `http://localhost:3001/` | Web UI; log in with the admin token |
| `http://localhost:3001/api/v1` | REST API (OpenAPI at `/api/v1/docs`) |
| `http://localhost:3001/mcp` | MCP endpoint (`Authorization: Bearer <token>`) |
| `http://localhost:3001/health` | Health |

### Settings

Nothing has to be configured for a first start. Every setting is an environment variable of the `novacortex` container; the full list with defaults is in the [Configuration Reference](./configuration.md).

To set variables, copy `.env.example` to `.env`, remove the `#` of the lines you need, and add the file to the service in `docker-compose.yml`:

```yaml
services:
  novacortex:
    env_file: .env
```

Never commit `.env`.

### Useful commands

```bash
# Tail the log
docker compose logs -f novacortex

# Open a shell in the container
docker compose exec novacortex sh

# Restart
docker compose restart novacortex

# Resource usage
docker stats

# Stop (the data volume stays)
docker compose down

# Stop and delete the data volume (destructive)
docker compose down -v
```

---

## Plain Docker

```bash
docker build -t novacortex:local .
docker run -d --name novacortex -p 3001:3001 -v novacortex-data:/data novacortex:local
```

The container runs as uid 10001, not as root. With a named volume Docker gives the volume to that user. With a host folder instead (`-v /srv/novacortex:/data`), give the folder to that user first; the server stops at startup when the data directory belongs to another user:

```bash
mkdir -p /srv/novacortex
chown 10001:10001 /srv/novacortex
```

---

## Unraid

See [`templates/unraid/README.md`](../../templates/unraid/README.md).

---

## Exposing the server

The container publishes one port and speaks plain HTTP. For access from other machines or the internet:

- Put a TLS reverse proxy in front of port 3001. All paths (`/`, `/api/v1`, `/mcp`, `/health`) go to the same port.
- Set `NOVACORTEX_PUBLIC_URL` to the public base URL.
- `CORS_ORIGINS` is empty by default. The built-in Web UI is served from the same origin and needs no entry; add an origin only for a browser app on another site.

The database is embedded in the process and listens on no port.

---

## Data volume

| Volume | Mounted at | Contents |
|---|---|---|
| `novacortex-data` | `/data` | The database (memories, relations, namespaces, tokens, vectors), the generated secrets, the admin token |

To find the volume on disk:

```bash
docker volume inspect novacortex_novacortex-data
```

---

## Health

`GET /health` (also at `/api/v1/health`) answers without a token and never returns a secret.

```bash
curl http://localhost:3001/health
```

---

## Backup and restore

Everything is in the data volume. A backup is a copy of that volume, taken while the container is stopped:

```bash
docker compose stop novacortex
docker run --rm -v novacortex_novacortex-data:/data:ro -v "$(pwd)":/backup alpine \
  tar czf /backup/novacortex-data.tar.gz -C /data .
docker compose start novacortex
```

The archive holds the secrets and the admin token. Store it like a secret.

Restore into an empty volume, again with the container stopped. The files must belong to uid 10001 afterwards:

```bash
docker compose stop novacortex
docker run --rm -v novacortex_novacortex-data:/data -v "$(pwd)":/backup alpine \
  sh -c "tar xzf /backup/novacortex-data.tar.gz -C /data && chown -R 10001:10001 /data"
docker compose start novacortex
```

To move memories between installations without copying the volume, use the portable export and import of the API (see [Export & Import](./api-reference/export-import.md)).

---

## Upgrading

```bash
git pull
docker compose up -d --build
curl http://localhost:3001/health
```

Coming from v1.3.2 (the multi-service stack), read the [Migration guide](./migration-v2.md) first.

---

## Troubleshooting

```bash
# Log, last 200 lines
docker compose logs --tail=200 novacortex

# Since a timestamp
docker compose logs --since="2026-04-12T08:00:00" novacortex
```

| Symptom | Likely cause | Resolution |
|---|---|---|
| The container stops right after start; the log names `secrets.json`, `admin-token` or the data directory with a mode or owner problem | The data directory or a secret file has unsafe permissions or another owner | Give the data directory to uid 10001 and keep the mode bits (see [Configuration](./configuration.md)) |
| The log warns about a legacy variable name | A variable of the v1.3.2 stack is still set | Remove it or use the name the warning gives (see "Legacy names" in [Configuration](./configuration.md)) |
| `401` on every request | No token, or the token of another installation | Read the token again from `/data/admin-token` |
| `NAMESPACE_LIMIT_REACHED` | The namespace limit of the license tier is reached | Delete an unused namespace or activate a license |
| Search answers with mode `lexical` | The query could not be embedded | Check the embedding settings (`EMBEDDING_MODEL`, `EMBEDDING_URL`) and the memory available to the container |
| Port 3001 is taken | Another process uses it | Change the host port in `docker-compose.yml`, for example `"3101:3001"` |

### Resetting

To wipe all data and start fresh (destructive, cannot be undone):

```bash
docker compose down -v
docker compose up -d --build
```
