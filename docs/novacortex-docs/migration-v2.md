---
title: Migrating from v1.3.2 to v2
description: Move the memories of a v1.3.2 instance into a v2 instance with novacortex migrate-v2
---

# Migrating from v1.3.2 to v2

`novacortex migrate-v2` moves the memories and relations of a v1.3.2 instance into a v2 instance. It reads the source through its PMF exports, imports them, and then compares source and target. If the counts differ, the command fails.

The source is only read. The migration can be repeated at any time, and it continues where an interrupted run stopped.

## What is migrated

| Data | Migrated | Notes |
|---|---|---|
| Memories | yes | Same id, namespace, content, type, `created`, `accessed`, version, tags, entities, signals, source, confidence, salience, decay rate and effective salience |
| Superseded memories | yes | The supersession time is kept, and so is the `supersedes` relation |
| Relations | yes | Same id, ends, type, strength, direction, metadata and creation time, also across namespaces |
| Embedding vectors | no | v2 uses another embedding model. The vectors are created again by the embedding backfill, which the command starts |
| Tokens, buckets, knowledge documents, webhooks, sessions | no | PMF carries memories and relations only. Create tokens again in v2 and upload documents again |

Two values cannot be taken over exactly:

- **Start of the decay.** PMF does not contain the time of the last decay calculation (`lastDecayCalculation`). The import sets it to the time of the export. The effective salience of each memory is imported as exported; the decay job of v2 then computes it from the salience and the time that has passed since the export. Migrate soon after exporting.
- **Last access.** `accessed` is imported, but v2 updates it whenever a memory is read by its id. The embedding backfill does that once for every memory.

## Before you start

1. A running v2 instance and a CLI profile for it (`novacortex setup` or `novacortex auth login`). The token of the profile needs the scope `admin:*` and must not be bound to a namespace.
2. A token of the v1.3.2 instance with the scopes `memories:read` and `namespaces:read`. A read-only token is enough.
3. The v2 instance must be allowed to hold every namespace of the source. If its namespace limit is lower, the import of the namespace that does not fit is refused as a whole.
4. Do not write to the old instance while it is exported. Memories that are added later are picked up by running the command again.
5. Migrate into an instance that does not hold the same content yet. If the target already stores a memory of the source under another id, for example from `novacortex memory import`, the import of that namespace is refused with a conflict and nothing of it is stored.

## Run the migration

Pass the base address of the REST API of the old instance. v1.3.2 serves its routes at the root, without a prefix.

```bash
read -rs NOVACORTEX_LEGACY_TOKEN && export NOVACORTEX_LEGACY_TOKEN   # paste the token, it is not shown
novacortex migrate-v2 --from http://old-host:8080 --dry-run
novacortex migrate-v2 --from http://old-host:8080
```

`--dry-run` reads the source and prints what would be migrated. It does not contact the target.

A successful run prints the counts per namespace and per relation type and ends with exit code 0:

```
✓ Migrated 200 memories and 57 relations in 3 namespaces; source and target counts match
  notes: 110/110 memories, 8/8 superseded
  ...
  relations supersedes: 16/16
  created 200 memories and 57 relations; embedding backfill: started
```

### Which namespaces are migrated

Without `--namespace` the command migrates every namespace of the old instance. It takes the names from the memory counts of the instance (`GET /stats`) and from its namespace list, and follows relations into further namespaces.

v1.3.2 cannot always tell which namespaces it holds: it lists them from its first 1,000 memories and counts its first 10,000. The command therefore does not guess:

- When the instance counts 10,000 memories or more, the command stops with `namespaces_truncated` before it reads anything. Name every namespace with `--namespace`.
- When the instance does not answer with its counts, the command stops with `namespaces_unknown`. Name every namespace with `--namespace`.
- Below 10,000 memories the command compares, for every namespace, the number of exported memories with the count of the instance. If an export holds fewer, the command stops with `source_incomplete` before it writes to the target. The instance caches its counts for 30 seconds; after deleting memories, wait that long.
- A namespace given with `--namespace` that holds no memories in the source is an error (`namespace_not_found`), over REST and from files. v1.3.2 answers an unknown name with an empty export, so a misspelt name would otherwise be skipped.

With `--namespace` only the named namespaces are migrated. The counts of the instance are still compared when it has fewer than 10,000 memories.

### A reordered export

v1.3.2 reads an export page by page. While it recalculates the decay of its memories, their order can change between two pages; the export then holds one memory twice and misses another. The command checks every export for doubled memory ids. Over REST it asks for the export of that namespace once more; if the second one is doubled too, it stops with `source_duplicates`. Wait a minute and run the command again. An exported file with a doubled id stops the command the same way: export that namespace again.

### From exported files

If the old instance cannot be reached from where the CLI runs, export each namespace to a file first and migrate from the files:

```bash
curl -sS -H "Authorization: Bearer $NOVACORTEX_LEGACY_TOKEN" \
  http://old-host:8080/memories/export/notes/pmf -o export/notes.pmf.json

novacortex migrate-v2 --from ./export
```

`--from` takes a single PMF file or a directory. In a directory every `.json` file is read.

### An export that takes longer than 60 seconds

v1.3.2 ends every request after 60 seconds, its export route included, and answers with HTTP 504. How many memories fit into that time depends on the machine and on the size of the memories; there is no fixed number. The command then stops with `legacy_export_timeout` and has written nothing to the target. `curl` against the export route runs into the same limit.

The way out is to write the export on the host of the old instance, without its REST API. The memory service of v1.3.2 has the method that the export route calls, `exportNamespacePMF`. Put this script into the directory of the v1.3.2 installation that holds `packages/` (in its container image that is `/app`):

```js
// export-namespace.mjs
import { writeFileSync } from 'node:fs';
import {
  MemoryService, resolveSurrealConfig, resolveQdrantConfig, resolveEmbeddingConfig,
} from './packages/core/dist/index.js';

const [namespace, file] = process.argv.slice(2);
const service = new MemoryService({
  surrealdb: resolveSurrealConfig(),
  qdrant: resolveQdrantConfig(),
  embedding: resolveEmbeddingConfig(),
});
await service.connect();
writeFileSync(file, JSON.stringify(await service.exportNamespacePMF(namespace)));
await service.disconnect();
```

Run it once per namespace with the environment variables of the API of the old instance, so that it reaches the same database, then migrate from the files:

```bash
node export-namespace.mjs notes export/notes.pmf.json

novacortex migrate-v2 --from ./export
```

The script reads only. Its file is the document that the export route would have sent, so the checks of the command and the integrity check of the target apply to it unchanged. The limits of the target still hold, see "Limits".

### Options

| Option | Meaning |
|---|---|
| `--from <source>` | Base address of the legacy REST API, a PMF file, or a directory of PMF files |
| `--namespace <name...>` | Migrate only these namespaces. Without it, all namespaces of the source are migrated |
| `--dry-run` | Read the source and report, without writing |
| `--skip-backfill` | Do not start the embedding backfill after the import |
| `--profile <name>` | CLI profile of the target instance |
| `--json` | One JSON object on stdout with the full report |
| `--token <token>` | Legacy token on the command line. Prefer the environment variable or the prompt |

## The legacy token

The command looks for the token in this order: `--token`, the environment variable `NOVACORTEX_LEGACY_TOKEN`, and, in a terminal, a prompt with hidden input.

- The token is sent only to the address given in `--from`, as a bearer header. It is not written to the CLI configuration, not logged and not printed.
- Without a token the old instance is not contacted.
- Redirects are not followed, so the token cannot be passed on to another host.
- A value given with `--token` is visible in the process list and may end up in the shell history. Use the prompt or the environment variable instead.
- Use `https://` when the old instance is not on the same host or a trusted network.

## The count check

After the import the command exports the migrated namespaces from the target and compares that export with the source. Every number of the target side is counted from the records the target returned, never from the source.

Counted on both sides, and required to be equal:

- memories per namespace
- superseded memories per namespace
- memories per memory type
- relations per relation type

Compared for every record that both sides hold under the same id:

- memory: content hash, memory type, time of supersession, tags (in any order), salience, confidence and decay rate
- relation: both ends (memory id and namespace of each end, in their direction), relation type, strength and the flag for both directions

These are the attributes that the checksum of a PMF export covers. The target compares the same attributes when it imports: a record that is already stored and differs in one of them is counted as `diverged`, never as `unchanged`, and is not overwritten.

Not compared, because they change on their own or are not part of the checksum: `accessed` (v2 moves it on every read), the effective salience (the decay job recalculates it), `version`, `created`, entities, signals, the source block of a memory and the metadata of a relation. They are imported when a record is created and are not looked at again.

Only records of the source are counted. Records that exist only in the target are reported as `targetOnly` and left alone.

### When the target is exported while its decay run works

v2 reads an export page by page, in the order of the effective salience. Its decay run recalculates that value; it starts a few seconds after the server starts and comes back on its schedule. An export that is read in that time can hold a memory twice and miss another one, together with the relations that only the missed memory would have shown. The records are stored, the export just does not show them.

The command therefore does not take a record that the target export misses for lost. It reads every such memory by its id, and every such relation through one of its memories, and fails only when the record is really not stored or is stored differently. The report counts this under `reread`: `doubled` is the number of memory ids that the target exports held twice, `memories` and `relations` are the records that had to be read by id. All three are 0 when the export was complete.

When a run fails after such a read, the hint says that the export was incomplete and that the reported records were read again by their ids. A read by id moves `accessed` of that memory in the target, like every read in v2.

| Exit code | Error | Meaning |
|---|---|---|
| 0 | | Source and target match |
| 8 | `count_mismatch` | A count differs: a memory or relation of the source is missing in the target, or a memory type, a relation type or a superseded state is not the one of the source. The message lists the ids |
| 8 | `content_mismatch` | Every count is equal, and a memory is stored in the target under the same id with other content. The target is not overwritten |
| 8 | `record_mismatch` | Every count is equal, and a record differs in another compared attribute, for example a relation with other ends, two memories with exchanged types, or a memory with other tags or another salience. The message names the attributes and the ids. The target is not overwritten |
| 2 | `legacy_token_missing`, `invalid_source` | No token, or `--from` is not a usable source |
| 2 | `namespaces_truncated`, `namespaces_unknown`, `source_incomplete`, `namespace_not_found` | The source cannot be read completely as asked, see "Which namespaces are migrated". Nothing was written to the target |
| 2 | `source_duplicates` | An export holds a memory id more than once, see "A reordered export". Nothing was written to the target |
| 3 | `legacy_unauthorized`, `invalid_token`, `insufficient_scope` | A token was refused by the source or by the target |
| 4 | `legacy_unreachable`, `server_unreachable` | An instance cannot be reached |
| 1 | `legacy_export_timeout` | The old instance ended an export after its time limit of 60 seconds (HTTP 504), see "An export that takes longer than 60 seconds". Nothing was written to the target |
| 1 | `import_refused` and others | The target refused an export, for example because its integrity check failed |

The hint of a `count_mismatch` names what was found: memories that are not stored in the target, relations that are missing (and the namespaces they lead into, when those were not migrated), records that are stored with another type, and memories that are superseded on one side only.

Typical causes of a mismatch:

- `--namespace` selected one namespace, and it has relations into another one. A relation is stored only when both of its memories are. Add the other namespace.
- The source was changed between two runs: a memory was edited, superseded, tagged or given another salience after the first run. The target keeps what it has. Decide which state is right, then correct the target by hand or migrate into a fresh instance.
- The target was changed between two runs: a memory was edited there, or the consolidation of v2 lowered the salience of a near duplicate. The command cannot tell this from a change of the source and reports it the same way.

## Repeating and resuming

Every memory and relation is stored under its legacy id. A second run finds them and leaves them as they are, so:

- a run that was interrupted can simply be started again. The server does not stop an import when the command is interrupted; a run that is started again waits until that import has finished and then finds its memories stored,
- a second run creates nothing and reports everything as `unchanged`, as long as neither side changed a compared attribute in between,
- memories added to the source after the first run are added by the next run.

A record that exists on both sides is never updated. When a compared attribute of it differs, the run ends with exit code 8 and names the record; new records of the source are still stored by that run. Finish the migration before the target is put to use: once its users and its consolidation change records, a later run reports those changes as differences.

## After the migration

- The embedding backfill runs in the background of the v2 server. Semantic search finds the migrated memories once it has finished. If the target has no embedding provider, the command says so; configure one and start the backfill with `POST /memories/embeddings/generate`.
- Check a few memories in the dashboard or with `novacortex memory recall`.
- Keep the old instance and its exports until you have verified the result.

## Limits

- v1.3.2 ends every request after 60 seconds. A namespace whose export takes the old instance longer cannot be read over REST; export it to a file on the host of the old instance, see "An export that takes longer than 60 seconds".
- One export is sent in one request, and the v2 server accepts up to 50 MB per request. A namespace whose export is larger is not supported: the target refuses it as a whole (`import_refused`, HTTP 413) and stores nothing of it. The command does not split an export, and a hand-made part would not pass the integrity check of the target. Exports made with `?embeddings=true` are much larger; export without vectors.
- v1.3.2 lists its namespaces from a bounded sample of its memories. An instance with 10,000 memories or more is migrated only with the namespaces named by `--namespace`. The command cannot verify that such a list is complete; compare it with what you know about the instance.
- The target limits the request rate. The command sends a few requests per namespace, and one more for every record that the target export did not show, and waits when the target asks it to.

## REST route

The command uses `POST /memories/import/legacy` of the v2 server. The body is the PMF document of one namespace. The answer counts the memories as `created`, `unchanged` or `diverged` (stored under the same id with another compared attribute, not overwritten) and the relations as `created`, `unchanged`, `deferred` or `diverged`. A relation is `diverged` when its id is already stored with other ends, another type, strength or direction; it is not overwritten, and the command fails. See the OpenAPI document of the server for details.
