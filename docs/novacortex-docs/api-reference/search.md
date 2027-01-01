---
title: API Reference — Search
description: Vector similarity search endpoints
---

# API Reference — Search

NovaCortex supports two modes of vector similarity search:

1. **Raw vector search** (`POST /search`) — you supply a precomputed embedding vector and receive the closest memories
2. **Memory-to-memory similarity** (`GET /memories/:ns/:id/similar`) — you specify an existing memory and the API retrieves its stored embedding to find similar memories

`POST /search` also takes a text `query` instead of a `vector`. The server then embeds the query itself. The options of that search and the order of its steps are described under [Text search](#text-search-ranking-options-and-order-of-the-steps).

---

## POST /search

Perform a vector similarity search across the vector index. You must supply a vector with the dimension of the stored embeddings; the dimension is set by the embedding model (`EMBEDDING_MODEL`).

### When to Use

Use `POST /search` when:
- You have a query string that you have already embedded with your own embedding client
- You want to search across a specific namespace or apply type/tag filters
- You are building an agent that embeds user queries and retrieves relevant context

In typical usage, your application generates the embedding for the user's query (using the same embedding model as NovaCortex — e.g., `text-embedding-3-small`), then passes the vector to this endpoint.

### Request Body

| Field | Type | Required | Description |
|---|---|---|---|
| `vector` | float[] | Yes | The query embedding vector. Length must exactly match the dimension of the stored embeddings. |
| `namespace` | string | No | Restrict search to a specific namespace. Omit to search all accessible namespaces. |
| `memoryTypes` | string[] | No | Filter results to specific memory types. Example: `["semantic", "procedural"]` |
| `tags` | string[] | No | Filter results to memories with ALL specified tags. |
| `limit` | integer | No | Maximum results to return. Default: 10. Max: 100. |
| `scoreThreshold` | float | No | Minimum cosine similarity score (0–1). Default: 0.7. Results below this score are excluded. |

### Example Request

```bash
curl -X POST http://localhost:3001/search \
  -H "Authorization: Bearer nc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{
    "vector": [0.012, -0.034, 0.078, 0.091, -0.003, 0.055, ...],
    "namespace": "ops",
    "memoryTypes": ["semantic", "procedural"],
    "limit": 5,
    "scoreThreshold": 0.75
  }'
```

The vector above is illustrative. A real `text-embedding-3-small` vector has 1536 float values.

### Example Response (200 OK)

```json
{
  "results": [
    {
      "memory": {
        "id": "memory:abc123def456",
        "namespace": "ops",
        "content": "The production SurrealDB instance requires 2GB RAM minimum",
        "type": "procedural",
        "tags": ["database", "infrastructure", "requirements"],
        "entities": ["SurrealDB"],
        "signals": [],
        "confidence": 0.98,
        "salience": 0.9,
        "decayRate": 0.02,
        "embeddingStatus": "completed",
        "relations": [],
        "createdAt": "2026-04-12T09:15:00Z",
        "updatedAt": "2026-04-12T09:15:00Z"
      },
      "score": 0.94
    },
    {
      "memory": {
        "id": "memory:def456ghi789",
        "namespace": "ops",
        "content": "The HNSW index should be given at least 2GB RAM",
        "type": "semantic",
        "tags": ["infrastructure", "vectors"],
        "entities": ["HNSW"],
        "signals": [],
        "confidence": 0.95,
        "salience": 0.85,
        "decayRate": 0.05,
        "embeddingStatus": "completed",
        "relations": [],
        "createdAt": "2026-04-11T14:00:00Z",
        "updatedAt": "2026-04-11T14:00:00Z"
      },
      "score": 0.87
    }
  ],
  "total": 2,
  "took_ms": 2
}
```

### SearchResult Schema

```json
{
  "results": [
    {
      "memory": { /* Full Memory object */ },
      "score": 0.94
    }
  ],
  "total": 5,
  "took_ms": 2
}
```

| Field | Type | Description |
|---|---|---|
| `results` | array | Array of result objects, ordered by descending score |
| `results[].memory` | Memory | Full memory object (same schema as GET /memories response) |
| `results[].score` | float | Cosine similarity score (0–1); higher is more similar |
| `total` | integer | Number of results returned (after threshold filtering) |
| `took_ms` | integer | Time taken for the vector query in milliseconds |

### Generating Query Vectors

NovaCortex generates embeddings automatically for stored memories. A search by `vector` does not embed anything: you generate the query vector externally. To let the server embed the query, send a text `query` instead (see [Text search](#text-search-ranking-options-and-order-of-the-steps)).

**Using OpenAI directly**:

```bash
curl https://api.openai.com/v1/embeddings \
  -H "Authorization: Bearer sk-..." \
  -H "Content-Type: application/json" \
  -d '{
    "model": "text-embedding-3-small",
    "input": "how much RAM does SurrealDB need"
  }'
```

Extract the `data[0].embedding` array from the response and pass it as the `vector` field in `POST /search`.

**Using the Python SDK with explicit embedding**:

```python
import openai
from novacortex import NovaCortexClient

openai_client = openai.OpenAI(api_key="sk-...")
nc_client = NovaCortexClient(base_url="http://localhost:3001", api_key="nc_pat_...")

query = "how much RAM does SurrealDB need"
embedding_response = openai_client.embeddings.create(
    model="text-embedding-3-small",
    input=query
)
vector = embedding_response.data[0].embedding

results = nc_client.search(vector=vector, namespace="ops", limit=5)
for r in results.results:
    print(f"{r.score:.2f} — {r.memory.content[:80]}")
```

---

## Text search: ranking options and order of the steps

`POST /search` with a text `query` and without a `vector` runs the text search. The server embeds the query and searches the namespace with a dense and a lexical leg, fused by reciprocal rank. The response names the path it took in `mode`: `hybrid`, `semantic` (no lexical leg) or `text` (no embedder available: a substring match, which none of the steps below apply to). Without a `namespace` the search runs once per stored namespace, each run with its own steps, and the results are merged by score.

```bash
curl -X POST http://localhost:3001/search \
  -H "Authorization: Bearer nc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{
    "query": "how much RAM does SurrealDB need",
    "namespace": "ops",
    "limit": 10,
    "expandTurns": 2,
    "explain": true
  }'
```

### Options that have an effect on the ranking

| Field | Type | Default | Effect |
|---|---|---|---|
| `limit` | integer | 10 | Size of the ranked page. |
| `offset` | integer | 0 | Start of the page. A search with an offset above 0 is not reranked. |
| `graphBoost` | boolean | `false` | Candidates with more typed relations get a slightly higher score. |
| `recencyWeight` | number, 0 to 1 | 0 | Blends the age of a candidate into its score. |
| `resolveToCurrent` | boolean | `false` | A superseded candidate is replaced by the current version of its chain; a version that appears twice is kept once. |
| `rerank` | boolean | `true` when a reranker is enabled | `false` turns the rerank step off for this search. |
| `rerankPool` | integer | `min(max(limit × 3, 20), 50)` | Number of candidates the reranker scores. Always at least `limit` and at most 100. A value that is not a positive integer is ignored. Without a rerank step it has no effect. |
| `expandTurns` | integer, 0 to 3 | 0 | Appends the neighbour turns of each result of the page: up to this many turns before and after it in its session. Neighbour turns are not ranked and carry no score. |
| `expandRelations` | integer, 0 to 3 | 0 | Appends the memories that a typed relation links to a result of the page: up to this many per result, at most 10 per search. Linked memories are not ranked and carry no score. See [Linked memories](#linked-memories-expandrelations). |
| `profile` | integer, 0 to 20 | 0 | Appends the profile memories of the namespace that fit the query: up to this many. They are not ranked with the page and carry `"layer": "profile"` and no `score`. Needs one `namespace`. See [Profile group](#profile-group-profile). |
| `includeRelations` | boolean | `false` | Attaches the relations of every returned memory. |
| `explain` | boolean | `false` | Adds a `trace` to every result: the lines say how it got its place. |

The filters `asOf`, `createdAfter`, `includeInvalidated`, `memoryTypes`, `tags` and `minSalience` decide which memories can be candidates.

### Order of the steps

With a reranker enabled, `rerank` not `false`, an `offset` of 0 and an embedded query, the steps run in this order:

1. **Pool.** The hybrid search returns the candidate pool. Its size is `rerankPool` when the option is set, otherwise `min(max(limit × 3, 20), 50)`; in both cases at least `limit` and at most 100.
2. **Candidate steps.** The memories are loaded. The `asOf` and `createdAfter` windows, `graphBoost`, the recency blend and `resolveToCurrent` are applied, in this order. An invalidated memory is not a candidate unless `includeInvalidated` or `asOf` asks for it.
3. **Rerank.** The reranker gets the query and, per candidate, the first 1,000 characters of the content. Its scores replace the scores of the candidates, and the candidates are sorted by them.
4. **Cut** to `limit`.
5. **Neighbour turns** (`expandTurns`) of the page, appended after the page.
6. **Linked memories** (`expandRelations`) of the page, appended after the neighbour turns.
7. **Profile group** (`profile`), appended after the linked memories.
8. **Relations** (`includeRelations`) of what is returned.

The reranker never sees a neighbour turn, a linked memory or a memory of the profile group, and the store reads the session and the relations of no candidate outside the page. With a reranker, `graphBoost` and `recencyWeight` change which candidates are in the pool, not the final order.

Without a reranker, with `rerank: false` or with an `offset` above 0, there is no pool and no rerank step: the hybrid search returns the page, the candidate steps run on it, and steps 5 to 8 follow. A search by `vector` is never reranked; its page gets steps 5, 6 and 8.

### Linked memories (`expandRelations`)

With `expandRelations` from 1 to 3 the search follows the typed relations of the ranked results of the page by one hop and appends the memories at their other end. A value above 3 counts as 3, a value below 0 as 0, and a value that is not a number as 0. The option works for a text `query` and for a `vector`. `POST /memories/search` does not take it. The substring fallback of the text search (`mode: "text"`, no embedder available) does not apply `expandRelations`: it returns no linked memories.

```bash
curl -X POST http://localhost:3001/search \
  -H "Authorization: Bearer nc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{
    "query": "when is the launch",
    "namespace": "ops",
    "limit": 5,
    "expandRelations": 2
  }'
```

A linked memory has no `score`. It has a field `via` that names the relation that led to it:

```json
{
  "memory": { /* Full Memory object */ },
  "via": {
    "seedId": "01JX3K8MNPQR4ST5UVWXYZ0AB1",
    "relationType": "contradicts",
    "direction": "outgoing"
  }
}
```

| Field | Type | Description |
|---|---|---|
| `via.seedId` | string | Id of the ranked result the relation belongs to. It is in the namespace of the linked memory. |
| `via.relationType` | string | Type of the relation. |
| `via.direction` | string | `outgoing`: the relation points from the ranked result to the linked memory. `incoming`: from the linked memory to the ranked result. |

The rules:

- **One hop.** Only the ranked results of the page have their relations followed. Neighbour turns and linked memories do not.
- **Relation types.** All types except `supersedes` and `same_as`. For a superseded version use `resolveToCurrent` or `includeInvalidated`. A relation is followed in both directions.
- **One namespace.** A relation is followed only when both of its ends are in the searched namespace. A search in one namespace never returns a linked memory of another one, whatever the token may read.
- **Current memories.** An invalidated linked memory is left out unless `includeInvalidated` or `asOf` is set. With `asOf`, a linked memory created after that instant is left out.
- **No duplicates.** A memory that is already in the result, as a ranked result, a neighbour turn or a linked memory of an earlier result, is not returned again.
- **Order.** The ranked results are served in rank order. Per result, `contradicts` relations come first, then the relations with the higher `strength`, then the lower relation id.
- **Limits.** At most `expandRelations` linked memories per ranked result and at most 10 per search. Per ranked result the search looks at its first `3 × expandRelations` relations in that order, and it loads at most 30 memories; a linked memory that is left out makes room for the next relation within these bounds.

With `explain`, a linked memory carries one trace line. It names the ranked result and the relation, for example `linked to hit 01JX3K8MNPQR4ST5UVWXYZ0AB1 by a contradicts relation (outgoing)`, and holds no content.

The step reads the relations of the whole page with one query and the linked memories with one more. `graphBoost` reads the relations of its candidates with one query as well. A list of more than 100 results or candidates is read with one query per 100.

A search without a `namespace` merges the results of all namespaces by score and cuts them to `limit`. Results without a score, which neighbour turns and linked memories are, come last in that merge and can be cut. Name the `namespace` to get them.

### Profile group (`profile`)

A profile memory is a memory with the tag `profile`: a statement the user made about themselves, stored as a memory of its own. The [Profile Memory guide](../user-guide/profile-memory.md) says how such memories are created. With `profile` from 1 to 20, a search by text returns the profile memories of the searched namespace that fit the query, as a group after everything else.

```bash
curl -X POST http://localhost:3001/search \
  -H "Authorization: Bearer nc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{
    "query": "suggest a dinner for tonight",
    "namespace": "assistant",
    "limit": 5,
    "profile": 5
  }'
```

A memory of the group has no `score`. It has the field `layer`:

```json
{
  "memory": { /* Full Memory object */ },
  "layer": "profile"
}
```

The rules:

- **One namespace.** The option needs a `namespace`: either the request names one or the token is bound to one. A request with `profile` above 0 that covers several namespaces is answered with 400 `bad_request`, for a text `query` and for a `vector`, and runs no search. A profile is the profile of one namespace, and its group has no score by which the results of several namespaces could be merged. A token bound to a namespace gets the group of its own namespace only.
- **Not part of the page.** With the option, profile memories are no candidates of the ranked page and are returned neither as neighbour turns nor as linked memories: the page, its scores, its neighbour turns and its linked memories are those of the same namespace without its profile memories. A relation of a ranked result to a profile memory is not followed and takes no place among the relations the step looks at, however many such relations a ranked result has. `limit` counts the page alone, so a search with `limit` 5 and `profile` 5 returns up to 10 results plus neighbour turns and linked memories.
- **Order.** The group is ordered by how well a profile memory fits the query: one more hybrid search with the same query text and the same query vector, over the profile memories only. It is not reranked and not expanded.
- **Filters.** The filters `tags`, `memoryTypes`, `minSalience` and `createdAfter` select the page and do not apply to the group. `asOf` and `includeInvalidated` apply to both: an invalidated profile memory is left out unless one of them asks for it, and with `asOf` a profile memory created after that instant is left out.
- **No duplicates.** A profile memory is in the result at most once.
- **Values.** A value above 20 counts as 20, a value below 0 as 0, a value that is not a number as 0. The MCP tool `memory_search` takes the same option and rejects a value that is not an integer from 0 to 20.
- **Where it has no effect.** A search by `vector` with a namespace returns no group, and neither does the substring fallback of the text search (`mode: "text"`, no embedder available). `POST /memories/search` does not take the option.

Without the option, or with 0, profile memories are ordinary candidates of the page and can be linked memories, and no result carries `layer`. One rule holds with and without the option: the neighbour-turn step never returns a profile memory and does not count it as a turn of its session. A profile memory carries the session id of the message it was taken from and is no turn of that session. In a namespace without profile memories a search is unchanged.

With `explain`, a memory of the group carries one trace line, for example `profile group: rank 1 of 3`. The step adds one more query of the index and one read of the memories it returns. It calls no model. When a ranked result has relations to profile memories, the linked-memory step reads more than its usual one read of at most 30 memories: it reads on past the profile memories, in batches that double, until it has the linked memories of the namespace without them.

### The reranker

The reranker is optional. It is an HTTP endpoint with the `/rerank` contract of Text Embeddings Inference (`POST {query, texts}`, answered with one score per text). The server uses it when `RERANK_URL` is set in its environment; `RERANK_MODEL` and `RERANK_API_KEY` are optional. Its name in traces is `http`.

A search never fails because of the reranker. When the reranker returns no scores, fails, or does not answer within its timeout (10 seconds for the HTTP endpoint), the candidates keep the order of step 2 and steps 4 to 7 run unchanged.

With `explain`:

- a reranked result carries a line with the name of the reranker and its score, for example `rerank http: 0.912`
- after a fallback every result except a linked memory carries a line that names the reranker and the reason, for example `rerank skipped (http: timeout)`. The reasons are `no scores`, `error` and `timeout`

Limits:

- The pool holds at most 100 candidates, so a reranked search returns at most 100 ranked results. A search for a larger page sets `rerank: false`.
- A pool of one candidate is returned as it is.
- The default pool is three times `limit`. `rerankPool: 50` gives a search with `limit` 10 the pool of earlier versions.

---

## GET /memories/:namespace/:id/similar

Find memories similar to an existing memory. The API retrieves the stored embedding for the specified memory and uses it as the query vector. No external embedding call is required.

For full documentation of this endpoint, see [API Reference — Memories](./memories.md#get-memoriesnamespaceid-similar).

### When to Use

Use `GET /memories/:ns/:id/similar` when:
- You want to expand the context around a known memory
- You are building a "related memories" feature
- You want to find near-duplicates of a specific memory for review
- You do not have access to an embedding client in your current context

### Key Difference from POST /search

| Feature | POST /search | GET /similar |
|---|---|---|
| Vector supplied by | Caller | NovaCortex (from stored embedding) |
| Requires embedding client | Yes | No |
| Cross-namespace search | Yes (`namespace` parameter) | Yes (`targetNamespace` parameter) |
| Source memory needed | No | Yes |

---

## Score Interpretation

| Score Range | Interpretation |
|---|---|
| 0.95–1.00 | Near-identical content — likely duplicate or heavily reworded |
| 0.85–0.95 | Highly similar — same topic, closely related content |
| 0.75–0.85 | Related — same domain or concept, different specifics |
| 0.70–0.75 | Loosely related — may share some vocabulary but different topics |
| < 0.70 | Not returned (below default threshold) |

Adjust `scoreThreshold` based on your use case:
- **Tight threshold (0.85+)**: use when you need high-precision context retrieval and prefer fewer, more relevant results
- **Loose threshold (0.65–0.70)**: use for exploratory search or when you have sparse memory coverage and need broader recall
