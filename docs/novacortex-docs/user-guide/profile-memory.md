---
title: Profile Memory
description: What a user says about themselves, stored as memories and returned next to a search
---

# Profile Memory

A conversation holds two kinds of content: what was said in it, and what the user says about themselves along the way. "I am vegetarian", "I use a 35 mm lens for street photography" and "I run every morning" are true after the conversation ends. A later question such as "suggest a dinner" does not name them, so a search for the question alone often does not find the turn that holds them.

A **profile memory** is one such statement, stored as a memory of its own. A search can return the profile memories that fit a query as a separate group next to its ranked results.

---

## What a profile memory is

A profile memory is a memory with the tag `profile`. The profile of a namespace is the set of its memories with that tag. There is no separate store and no separate record type: every endpoint and tool that works on memories works on profile memories.

The extraction creates profile memories with these fields:

| Field | Value |
|---|---|
| `content` | One sentence that starts with "The user", at most 300 characters |
| `memoryType` | `semantic` |
| `tags` | `profile` and one of `profile:preference`, `profile:habit`, `profile:fact` |
| `salience` | 7 |
| `confidence` | The confidence the model gave, from 0 to 1 |
| `source.type` | `extraction` |
| `source.sessionId`, `source.agentId` | Those of the ingest request, when given |
| `source.timestamp` | The timestamp of the message the statement was taken from, when that message has a valid one; otherwise the time of the ingest |

The three kinds:

- `profile:preference`: what the user likes, dislikes, wants or avoids.
- `profile:habit`: what the user does regularly.
- `profile:fact`: what is true of the user, such as the tools and services they use, constraints (diet, health, time), people, pets, home, work, skills and goals.

A memory that you create yourself with the tag `profile` is a profile memory as well. It needs no kind tag.

---

## How profile memories are created

`POST /memories/ingest` takes the field `extract`, a list with `facts`, `profile` or both. Without the field the request runs the fact extraction alone, as before.

```bash
curl -X POST http://localhost:3001/api/v1/memories/ingest \
  -H "Authorization: Bearer nc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{
    "namespace": "assistant",
    "sessionId": "chat-2031-04-12",
    "extract": ["profile"],
    "wait": true,
    "messages": [
      { "role": "user", "content": "I am vegetarian, and I cook for two most evenings.", "timestamp": "2031-04-12T18:02:00Z" },
      { "role": "assistant", "content": "Noted. Do you want recipes that take under 30 minutes?" }
    ]
  }'
```

The reply of a request with `profile` has one more part, `profile`, and one more entry in `counts`:

```json
{
  "facts": [],
  "created": [],
  "duplicates": 0,
  "resolutions": [],
  "profile": {
    "items": [
      {
        "statement": "The user is vegetarian.",
        "kind": "fact",
        "evidence": "I am vegetarian",
        "confidence": 0.95,
        "messageIndex": 0
      }
    ],
    "created": [ { "id": { "namespace": "assistant", "id": "..." }, "content": "The user is vegetarian.", "memoryType": "semantic", "salience": 7, "tags": ["profile", "profile:fact"] } ],
    "duplicates": 0,
    "dropped": 0
  },
  "counts": { "facts": 0, "created": 0, "duplicates": 0, "resolutions": 0, "profile": { "items": 1, "created": 1, "duplicates": 0, "dropped": 0 } }
}
```

With `dryRun: true` the reply holds `profile.items`, `profile.count` and `profile.dropped`, and nothing is stored.

The rules of the extraction:

- **Only the user's messages.** Messages with another role are not sent to the model and cannot be the source of a statement.
- **Every statement quotes the user.** The model must give, for each statement, a passage copied from one user message. An item is dropped when the passage is shorter than 8 characters or is not in one of the messages that were sent. The comparison ignores case, runs of white space and Unicode compatibility forms. `dropped` counts these items, so a statement that the model made up is not stored.
- **Bounds.** A message is sent up to its first 2,000 characters. The messages go to the model in chunks of about 6,000 characters, one model call per chunk. At most 12 items are read from one reply.
- **No duplicates.** A statement whose text is already stored in the namespace is counted in `duplicates` and not stored again.
- **No resolution.** A profile statement does not supersede or invalidate another memory. Two statements that contradict each other are both kept, each with the time of its message. Correct the profile as described below.

The extraction needs a configured language model (`LLM_MODEL` and its endpoint, see the [Configuration Reference](../configuration.md)). Without one, the ingest endpoint answers 503 `intelligence_disabled` and stores nothing.

> **Where the text goes.** The extraction sends the text of the user's messages to the configured model endpoint. With a hosted model that is a transfer of what the user wrote to that provider. Use a local model endpoint when the messages must not leave your machine. The search option `profile` sends nothing to a model.

The MCP tool `memory_ingest` does not take `extract`.

---

## How profile memories are found

### With a search

`POST /search` with a text `query` and the MCP tool `memory_search` take the option `profile`, an integer from 0 to 20. The search then returns, after its ranked results, up to that many profile memories of the namespace that fit the query. Each of them has `"layer": "profile"` and no `score`.

```bash
curl -X POST http://localhost:3001/api/v1/search \
  -H "Authorization: Bearer nc_pat_..." \
  -H "Content-Type: application/json" \
  -d '{ "query": "suggest a dinner for tonight", "namespace": "assistant", "limit": 5, "profile": 5 }'
```

The option needs one namespace. The details are in the [Search reference](../api-reference/search.md#profile-group-profile).

### As a list

The profile of a namespace is the list of its memories with the tag `profile`. Filter the memory list by that tag (`GET /memories?namespace=assistant&tags=profile`), or by `profile:preference`, `profile:habit` or `profile:fact` for one kind. The Memories page of the web interface filters by tag as well.

---

## How to correct and delete profile memories

A profile memory is changed and deleted like any other memory, by its id:

- **Correct** a statement with an update of its `content` (`PATCH /memories/:namespace/:id`), or delete it and create the right one with the tag `profile`.
- **Delete** a statement with `DELETE /memories/:namespace/:id`.
- **Delete the whole profile** of a namespace by listing its memories with the tag `profile` and deleting each of them. Deleting the namespace deletes its profile with it.

The endpoints are described in the [Memories reference](../api-reference/memories.md). An ingest of the same messages after a delete can create the statement again: the duplicate check looks at what is stored.

---

## Namespaces and access

A profile belongs to one namespace. The extraction writes into the namespace of the ingest request, and the search option reads the profile of the searched namespace only. A token that is bound to a namespace reads and writes the profile of that namespace and of no other. The extraction needs the permission to write memories, the search option the permission to read them.
