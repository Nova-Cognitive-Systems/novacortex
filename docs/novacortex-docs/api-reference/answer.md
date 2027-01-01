---
title: API Reference — Answer
description: An answer to a question from the memories of one namespace
---

# API Reference — Answer

`POST /answer` answers a question from the memories of one namespace. The question and the content of the returned memories are sent to the configured model endpoint (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`); do not use the route for a namespace whose content must not leave the server. Without a configured model the route answers 503. A model call that fails is not repeated by the server.

The route runs a text search in the namespace, puts the returned memories into a context, and asks the model for notes and an answer. A note is a passage of one memory, word for word. The server checks every note against the memory it names.

For a question that counts or computes ("how many", "in total", an average, a difference) the notes are an enumeration: one note per occurrence, with the item or the value of that occurrence, and one line with the calculation. The server returns the enumeration and the calculation as the model wrote them. It computes nothing itself.

---

## POST /answer

Scope: `memories:read`.

### Request Body

The body is checked with a strict schema. An unknown field is a 400.

| Field | Type | Required | Description |
|---|---|---|---|
| `question` | string | Yes | The question, 1 to 2,000 characters. |
| `namespace` | string | No | The namespace to answer from. Default: `default`. A token that is bound to a namespace always answers from its own namespace, whatever this field names. |
| `search` | object | No | Options of the text search, see below. Default: `limit` 10, `expandTurns` 2. |
| `decompose` | string | No | `off`, `auto` or `always`. Whether the search also runs over sub-queries, see [Decomposition](#decomposition). Default: `off`. Any other value is a 400. |
| `maxContextChars` | integer | No | Cap of the context in characters, clamped to 2,000 to 200,000. Default: 60,000. Memories are left out from the end of the result list until the context fits. |
| `includeResults` | boolean | No | Return the search results that the context was built from. Default: `false`. |
| `now` | string | No | The current date that the model is told, ISO 8601. Default: the time of the request. |

The route searches exactly one namespace. It never searches across namespaces, with or without a decomposition.

Fields of `search`; each has the meaning it has on [`POST /search`](./search.md#text-search-ranking-options-and-order-of-the-steps) with a text query:

| Field | Type | Description |
|---|---|---|
| `limit` | integer | 1 to 50. |
| `expandTurns` | integer | 0 to 3. |
| `expandRelations` | integer | 0 to 3. |
| `rerank` | boolean | Rerank the candidates. |
| `rerankPool` | integer | 1 to 100. |
| `memoryTypes` | string[] | Memory types to search. |
| `tags` | string[] | Tags that a memory must have. |
| `minSalience` | number | 0 to 10. |
| `asOf` | string | ISO 8601. |
| `includeInvalidated` | boolean | |
| `resolveToCurrent` | boolean | |
| `recencyWeight` | number | 0 to 1. |
| `graphBoost` | boolean | |
| `parseTemporal` | boolean | |

### Example Request

```bash
curl -X POST http://localhost:3001/answer \
  -H "Authorization: Bearer nc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{
    "question": "How many instruments did I buy this year?",
    "namespace": "personal",
    "decompose": "auto"
  }'
```

### Example Response (200 OK)

```json
{
  "answer": "You bought 3 instruments this year.",
  "abstained": false,
  "notes": [
    { "label": "2", "memoryId": "memory:abc123def456", "date": "2026-02-03", "quote": "I finally bought the cello", "value": "cello" },
    { "label": "5", "memoryId": "memory:def456abc123", "date": "2026-05-19", "quote": "picked up a used trumpet", "furtherLabels": ["9"], "value": "trumpet" },
    { "label": "7", "memoryId": "memory:123abc456def", "date": "2026-08-30", "quote": "the ukulele I ordered arrived", "value": "ukulele" }
  ],
  "notesDropped": 0,
  "computation": "3 items",
  "mode": "hybrid",
  "decomposition": {
    "planCalled": true,
    "needed": true,
    "queries": ["bought an instrument", "ordered an instrument"]
  },
  "context": { "entries": 14, "characters": 6210, "entriesLeftOut": 0 },
  "usage": { "calls": 2, "inputTokens": 2304, "outputTokens": 171 },
  "protocol": { "version": "enumerate-1", "hash": "<SHA-256 of the system text>" }
}
```

### Response Fields

| Field | Type | Description |
|---|---|---|
| `answer` | string | The answer, or the refusal sentence `I do not have that information in my memory.` The sentence is not translated. |
| `abstained` | boolean | The answer is the refusal. |
| `notes` | object[] | The valid notes: `label` of the context entry, `memoryId` and `date` of that entry, the `quote`, and optionally `furtherLabels` (other entries that mention the same occurrence) and a `value` (the item or the value of the occurrence). At most 12, or 30 when the reply has a computation. |
| `notesDropped` | integer | Note lines that did not fit the reply format, and notes that were not valid. |
| `computation` | string | Optional. The calculation the model wrote down, for example `3 + 2 + 4 = 9`. It is not evaluated and not checked against the answer. |
| `mode` | string | The mode of the search: `hybrid`, `semantic` or `text`. |
| `decomposition` | object | `planCalled`: the model was asked for sub-queries. `needed`: it named at least one that was kept. `queries`: the kept sub-queries, without the question. |
| `context` | object | `entries` in the context, its `characters`, and `entriesLeftOut` by the cap. |
| `usage` | object | `calls` of the model (1 or 2) and its token counters `inputTokens` and `outputTokens`, over all calls. |
| `protocol` | object | `version` and `hash` of the system text of the answer call. |
| `results` | object[] | Only with `includeResults`: the search results of the context, through the visibility filter of the search route. After a decomposition each result has `queries`, the queries whose page held it. |

### How a note is checked

A note is valid when every label of it names an entry of the context, the quote is part of the content of the first entry, and the quote has at least 8 characters. Both texts are compared after Unicode normalization (NFKC), with runs of white space as one space and without case. A note that is not valid is not returned and is counted in `notesDropped`.

A reply that was cut is not an answer. When the reply of the answer call ended at its output limit (the endpoint says so in the finish reason `length` or `max_tokens`; without a finish reason, a reply with as many output tokens as the limit allows counts as cut), or when it is a list of notes without an `ANSWER:` line, the route answers 502. No answer and no calculation is read from such a reply: a count from a list that was cut would be a wrong count.

The check covers the passages. It does not cover the count: a model may list an occurrence twice or miss one, and the answer may differ from `computation`. A client that needs the number can count the notes itself.

### Decomposition

A question that needs several occurrences from different conversations is often not covered by one search with the words of the question. With a decomposition the model is first asked which sub-queries the search should also run.

| `decompose` | Plan call |
|---|---|
| `off` | Never. One search with the question. |
| `auto` | Only when the question holds a counting cue. The check uses no model: the question, without case, contains one of `how many`, `how much`, `how often`, `in total`, `total`, `altogether`, `combined`, `difference`, `average`, `wie viele`, `wie viel`, `wie oft`, `insgesamt`, `zusammen`, `unterschied`, `durchschnitt`. |
| `always` | For every question. |

- The plan call gets a fixed system text and the question, and nothing of the store. It may produce at most 200 output tokens. Its reply is a JSON object with `needed` and `queries`.
- At most 4 sub-queries are kept, each 3 to 200 characters long. A sub-query that repeats the question or another sub-query is left out.
- A plan reply that cannot be read, that says `needed` false or that names no usable query means no decomposition. It is never an error, and the answer is then made from one search with the question.
- With sub-queries the search runs once per query, the question first, in the one namespace of the answer. The pages are fused by reciprocal rank (constant 60) into one page of `min(50, ceil(1.5 × limit))` memories. The page steps `expandTurns` and `expandRelations` run once, on the fused page. A memory appears once.
- There are at most two model calls per request: the plan call and the answer call. The answer call may produce at most 2,000 output tokens.

What a decomposition adds to a request: one short model call, up to four more searches (each with its own rerank pass when a reranker is configured), and a context that is up to one and a half times as large, with the input tokens that go with it. `usage` counts both calls.

The default is `off`. Whether `auto` gives better answers is measured by the gate of the ticket that added it; until that result is published in [LongMemEval: question sets and gate results](../../benchmarks/longmemeval-gates.md), `auto` is an option without a measured gain.

### Errors

| Status | Body | When |
|---|---|---|
| 400 | `{"error": "Validation error", "details": [...]}` | The body does not fit the schema, for example an unknown field, an empty question or an unknown value of `decompose`. No model is called. |
| 401 / 403 | | No valid token, or a token without `memories:read`. |
| 502 | `{"error": "answer_failed"}` | The model endpoint gave no reply to the answer call, or a reply that was cut off before its answer. The call is not repeated; the client may send the request again. |
| 503 | `{"error": "intelligence_disabled"}` | No model is configured (`LLM_MODEL`, plus `LLM_API_KEY` and `LLM_BASE_URL` for a local or hosted OpenAI-compatible endpoint). |

The validation of the body comes before the check for a model: an invalid body is a 400 also without a model.

### Notes

- The route has the long request timeout and is under the tier rate limit.
- The route logs no question text, no sub-query and no memory content.
- The server has no sensitivity field yet. Every memory that the search returns may be sent to the model endpoint. The plan call sends the question alone.
- `POST /search` takes one query. The search over several queries is not a route of its own.
