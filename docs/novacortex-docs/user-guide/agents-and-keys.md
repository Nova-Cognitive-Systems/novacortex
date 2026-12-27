---
title: Agents and API Keys
description: Managing API tokens and integrating agents with NovaCortex
---

# Agents and API Keys

NovaCortex uses API tokens (personal access tokens) to authenticate all API requests. Tokens are created with a **template** that determines their permissions and scope. Each token can optionally be linked to an agent identity and a specific namespace.

---

## Token Concepts

### Token Prefix

All NovaCortex tokens use a fixed prefix to make them easy to identify in logs and version control scanners:

| Prefix | Type | Description |
|---|---|---|
| `nc_pat_` | Personal Access Token | The primary token type. Created via UI or API. |
| `nc_boot_` | Bootstrap Code | One-time use. Generated on first startup. Exchanged for a session via `POST /setup/exchange`. |

### Templates

Templates define the permission set and scope of a token:

| Template | Read | Write | Admin Operations | Scope |
|---|---|---|---|---|
| `admin-full` | All namespaces | All namespaces | Yes (tokens, namespaces, processor) | All namespaces |
| `admin-readonly` | All namespaces | None | No | All namespaces |
| `agent` | Claimed namespace only | Claimed namespace only | No | `namespaceClaim` only |
| `knowledge-ingest` | None | Upload to buckets only | No | Bucket upload only |

- **admin-full**: Use for human administrators, CI/CD pipelines, and integration tests. Do not give this template to autonomous agents in production.
- **admin-readonly**: Use for monitoring dashboards, audit tools, and read-only exports.
- **agent**: Use for autonomous agents. Scope the token to the agent's namespace via `namespaceClaim`. The token's `agentId` is used by federation rules to determine cross-namespace access.
- **knowledge-ingest**: Use for pipelines that only upload documents to knowledge base buckets. Cannot read memories or manage tokens.

---

## Creating a Token

### Via the UI

1. Navigate to **Settings** → **Access Tokens**
2. Click **New Token**
3. Fill in the form:

| Field | Required | Description |
|---|---|---|
| **Name** | Yes | Human-readable label for this token. Shown in the token list. Example: `deploy-agent-prod`. |
| **Template** | Yes | Select the permission level (see table above). |
| **Agent ID** | No | Identifier for the agent this token belongs to. Used by federation rules. Example: `agent-007`. |
| **Namespace Claim** | `agent` template only | The namespace this token is scoped to. The token can only operate within this namespace. |

4. Click **Create**
5. **Copy the token immediately.** The full `nc_pat_...` string is shown only once. Close the dialog without copying and you will need to create a new token.

### Via the API

```bash
curl -X POST http://localhost:3001/tokens \
  -H "Authorization: Bearer nc_pat_admin_full_token" \
  -H "Content-Type: application/json" \
  -d '{
    "template": "agent",
    "name": "agent-007-prod",
    "agentId": "agent-007",
    "namespaceClaim": "project-alpha"
  }'
```

Response:

```json
{
  "token": "nc_pat_7x9q2mTzRp....",
  "record": {
    "id": "token:abc123",
    "name": "agent-007-prod",
    "template": "agent",
    "agentId": "agent-007",
    "namespaceClaim": "project-alpha",
    "createdAt": "2026-04-12T09:00:00Z"
  }
}
```

---

## Viewing Active Tokens

Navigate to **Settings** → **Access Tokens** to see the token list.

| Column | Description |
|---|---|
| **Name** | The token's human-readable label |
| **Template** | Permission level |
| **Prefix** | The first 12 characters of the token (e.g., `nc_pat_7x9q2m`) |
| **Agent ID** | Associated agent identifier, if any |
| **Namespace** | Namespace claim, if any |
| **Created** | Creation timestamp |
| **Last Used** | Timestamp of the most recent authenticated request using this token |

The full token value is never shown after creation. Only the prefix is stored in the database for display purposes.

---

## Revoking a Token

Click the **Revoke** button (cross icon) in the token row.

A confirmation dialog appears. Click **Confirm Revoke** to proceed. Revocation takes effect immediately — any in-flight request using the token at the moment of revocation may succeed (if the token was already validated in the request pipeline) but all subsequent requests will receive `401 Unauthorized`.

Revocation is permanent. You cannot restore a revoked token. Create a new token if you need to re-enable access.

---

## MCP Integration

NovaCortex serves the Model Context Protocol (MCP) over HTTP (Streamable HTTP) at `/mcp`, on the same port as the REST API. MCP-compatible AI clients (Claude Code, Cursor, and others) call the memory tools directly during inference. There is nothing to install or build: a client needs the URL and a token.

### Configuring a client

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

`.mcp.json` in the repository is the same document; Claude Code and Cursor read it. Put an `agent` template token into the environment variable `NOVACORTEX_TOKEN`, or write it into the header in your own copy of the file. Do not commit a file that holds a token.

To keep a client in one namespace, use the URL `/mcp/<namespace>/`, or give it a token that is bound to that namespace.

### Clients that can only start a command

A client that cannot open a URL can use the stdio adapter. It is deprecated and only forwards to the URL above, with the same token:

```bash
NOVACORTEX_TOKEN=<token> node packages/shell/dist/mcp/stdio.js
```

Set `NOVACORTEX_MCP_URL` for another address (see [Configuration](../configuration.md)).

### Available MCP Tools

| Tool | Description |
|---|---|
| `memory_store` | Create a new memory |
| `memory_recall` | Get a memory by ID |
| `memory_search` | Search by meaning |
| `memory_relate` | Create a relation between two memories |
| `memory_update` | Change a memory |
| `memory_forget` | Delete a memory |
| `memory_export` | Export a namespace as JSON |
| `memory_current` | Resolve a fact to its current version |
| `memory_status` | Call first at session start: the top memories of the namespace and how to use this memory |
| `memory_wakeup` | Load tiered memory context for a topic within a small token budget |
| `memory_ingest` | Distill conversation messages into memories; needs a configured LLM |
| `session_start`, `session_add_turn`, `session_get_context`, `session_end` | Working-memory sessions |

The tool list of the running server is authoritative: a client reads it with `tools/list`. Reading tools need the scope `memories:read`, writing tools `memories:write`.

---

## Namespace Federation

Pro and Enterprise licenses support federation rules that allow an agent token to read from multiple namespaces transparently.

To configure federation for an agent:

1. Navigate to **Settings** → **Access Tokens**
2. Click the agent token row to expand it
3. Click the **Federation Rules** tab
4. Click **Add Rule** → select the readable namespaces from the dropdown
5. Click **Save**

From the agent's perspective, search and list results will include memories from all readable namespaces with no additional configuration. Each result includes a `namespace` field so the agent can distinguish the source.

For the full federation guide, see [Enterprise — Federation](../enterprise/federation.md).
