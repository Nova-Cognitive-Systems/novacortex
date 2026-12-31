---
title: API Reference — Answer
description: An answer to a question from the memories of one namespace
---

# API Reference — Answer

`POST /answer` answers a question from the memories of one namespace. The question and the content of the returned memories are sent to the configured model endpoint (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`); do not use the route for a namespace whose content must not leave the server. Without a configured model the route answers 503. A model call that fails is not repeated by the server.

The route runs a text search in the namespace, puts the returned memories into a context, and asks the model for notes and an answer. A note is a passage of one memory, word for word. The server checks every note against the memory it names. The model may say that the information is missing only after this check: when it refuses although it wrote down at least one valid note, the server asks once more, with the noted memories only. An answer that is worked out from the memories, such as a count or a duration, names in one sentence what it is worked out from and then gives the result.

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
| `notes` | boolean | No | `false` asks for the answer only: one model call, no note check and no second look. Default: `true`. |
| `maxContextChars` | integer | No | Cap of the context in characters, clamped to 2,000 to 200,000. Default: 60,000. Memories are left out from the end of the result list until the context fits. |
| `includeResults` | boolean | No | Return the search results that the context was built from. Default: `false`. |
| `now` | string | No | The current date that the model is told, ISO 8601. Default: the time of the request. |

The route searches exactly one namespace. It never searches across namespaces.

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
    "question": "Which database does the staging system use?",
    "namespace": "ops"
  }'
```

### Example Response (200 OK)

```json
{
  "answer": "The staging system uses SurrealDB.",
  "abstained": false,
  "grounded": true,
  "notes": [
    {
      "label": "2",
      "memoryId": "memory:abc123def456",
      "date": "2026-04-12",
      "quote": "staging runs on SurrealDB"
    }
  ],
  "notesDropped": 0,
  "secondLook": false,
  "mode": "hybrid",
  "context": { "entries": 7, "characters": 3180, "entriesLeftOut": 0 },
  "usage": { "calls": 1, "inputTokens": 1204, "outputTokens": 61 },
  "protocol": { "version": "answer-2", "hash": "<SHA-256 of the protocol texts>" }
}
```

### Response Fields

| Field | Type | Description |
|---|---|---|
| `answer` | string | The answer, or the refusal sentence `I do not have that information in my memory.` The sentence is not translated. |
| `abstained` | boolean | The answer is the refusal. |
| `grounded` | boolean | At least one note is valid. It says nothing about whether an answer was given: after a refusal of the second look it is `true` together with `abstained`, because the valid notes are still in the result. |
| `notes` | object[] | The valid notes: `label` of the context entry, `memoryId` and `date` of that entry, the `quote`, and optionally `furtherLabels` and a `value`. At most 12, or 30 when the reply has a computation. |
| `notesDropped` | integer | Note lines that did not fit the reply format, and notes that were not valid. |
| `computation` | string | Optional. The computation the model wrote down. It is not evaluated. |
| `secondLook` | boolean | The second model call was made. |
| `missing` | string | Optional. After a refusal of the second look: one line on what the memories do not state. |
| `mode` | string | The mode of the search: `hybrid`, `semantic` or `text`. |
| `context` | object | `entries` in the context, its `characters`, and `entriesLeftOut` by the cap. |
| `usage` | object | `calls` of the model (1 or 2) and its token counters `inputTokens` and `outputTokens`. |
| `protocol` | object | `version` and `hash` of the protocol texts of the server. |
| `results` | object[] | Only with `includeResults`: the search results, through the visibility filter of the search route. |

### How an answer is checked

- A note is valid when every label of it names an entry of the context, the quote is part of the content of the first entry, and the quote has at least 8 characters. Both texts are compared after Unicode normalization (NFKC), with runs of white space as one space and without case.
- `grounded` is true on every result that holds at least one valid note, and false otherwise. With `notes` false it is always false.
- An answer that is not a refusal is returned. `grounded` says whether a valid note supports it.
- A refusal without a valid note is returned with `abstained` true and `grounded` false.
- A refusal with at least one valid note starts the second look: one more model call with the question and the noted entries in full. An answer of the second look is returned with `secondLook` true. A refusal is returned with `abstained` true, `grounded` true and `missing`.
- There are at most two model calls per request. The first call may produce at most 2,000 output tokens, the second at most 400, and the call with `notes` false at most 700.

### Errors

| Status | Body | When |
|---|---|---|
| 400 | `{"error": "Validation error", "details": [...]}` | The body does not fit the schema, for example an unknown field or an empty question. |
| 401 / 403 | | No valid token, or a token without `memories:read`. |
| 502 | `{"error": "answer_failed"}` | The model endpoint gave no reply to the first call. The call is not repeated; the client may send the request again. |
| 503 | `{"error": "intelligence_disabled"}` | No model is configured (`LLM_MODEL`, plus `LLM_API_KEY` and `LLM_BASE_URL` for a local or hosted OpenAI-compatible endpoint). |

The validation of the body comes before the check for a model: an invalid body is a 400 also without a model.

### Notes

- The route has the long request timeout and is under the tier rate limit.
- The route logs no question text and no memory content.
- The server has no sensitivity field yet. Every memory that the search returns may be sent to the model endpoint.
- Agents that answer from memories themselves find the same two rules in the protocol text of the MCP tool `memory_status`: quote the passages that relate to the question before answering, and say that the information is missing only when no returned memory relates to what is asked.
