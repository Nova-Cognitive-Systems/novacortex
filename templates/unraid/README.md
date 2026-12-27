# NovaCortex on Unraid

NovaCortex is one container. It holds the REST API, the MCP endpoint, the Web UI and the
embedded database, listens on one port (3001) and keeps all data in one folder.

| File | What it is |
|---|---|
| `novacortex.xml` | Community Apps template for the one container. |

`scripts/sync-unraid-templates.sh --check` compares the template with `docker-compose.yml`
(port, data path) and with the release workflow (image name); CI runs it.

> The image `ghcr.io/nova-cognitive-systems/novacortex` is published by the release
> workflow with the first v2 release tag. Until then `main` is being rebuilt: install the
> v1.3.2 tag, or build the image from this repository (see
> [Installation](../../docs/novacortex-docs/installation.md)). The template has not been
> run on an Unraid server yet.

## Install

1. Give the data folder to the container user. The container runs as uid 10001, not as
   root, and the server stops at startup when the data folder belongs to another user.
   From an Unraid terminal:

   ```bash
   mkdir -p /mnt/user/appdata/novacortex
   chown 10001:10001 /mnt/user/appdata/novacortex
   ```

2. Install the `novacortex` template from Community Apps. Two fields matter:

   | Field | Default | Meaning |
   |---|---|---|
   | Port | `3001` | Host port for the Web UI, `/api/v1` and `/mcp`. Change it if 3001 is taken. |
   | Data | `/mnt/user/appdata/novacortex` | Mounted at `/data`: database, generated secrets, admin token. |

   Every other field is optional and documented in
   [Configuration](../../docs/novacortex-docs/configuration.md).

3. Read the admin token. The first start generates it, prints it once in the container
   log and stores it in the data folder:

   ```bash
   docker exec novacortex cat /data/admin-token
   ```

4. Open `http://SERVER-IP:3001/` and log in with the token. The REST API is at
   `/api/v1` (OpenAPI at `/api/v1/docs`), the MCP endpoint at `/mcp`; both take the token
   as `Authorization: Bearer <token>`.

## Embeddings

By default embeddings are computed by a model inside the container, so no memory text
leaves the server. The model needs about 1 GB of memory. To use an OpenAI-compatible
endpoint instead, set **Embeddings: URL**, **Embeddings: API Key** and **Embeddings:
Model**; memory text is then sent to that endpoint.

## Backup

Stop the container and back up the data folder (`/mnt/user/appdata/novacortex`). It holds
everything: the database, the secrets and the admin token. Treat the backup as a secret.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The container stops right after start; the log names the data directory and an owner or mode problem | The data folder does not belong to uid 10001 | Run the `chown` of step 1, then start again |
| Port 3001 is taken | Another container uses it | Set another host port in the **Port** field |
| The login page rejects the token | The token of another install, or a line break was copied | Read it again with the command of step 3 |

Support: <https://github.com/Nova-Cognitive-Systems/novacortex/issues>
