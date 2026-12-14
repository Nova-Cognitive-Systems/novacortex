# Benchmark baselines

Baseline files hold ids and numbers only. They do not contain question text, note text, note paths or corpus paths.

## Result shape

`scripts/benchmark/vault/run.mjs` writes schema 1:

```json
{
  "schema": 1,
  "tier": "mini",
  "gitSha": "<40 hex characters or unknown>",
  "enriched": false,
  "embedding": { "model": "<model name>", "dim": 0, "mode": "semantic" },
  "corpus": { "notes": 0, "chunks": 0, "sensitivityMax": 0 },
  "questions": [
    { "id": "q01", "type": "F", "hit5": true, "rank": 1, "latencyMs": 0 }
  ],
  "summary": { "F": 0, "P": 0, "T": 0, "Z": 0, "total": 0 },
  "latency": { "p50": 0, "p95": 0 }
}
```

`hit5` is true when an expected note is among the first 5 distinct notes. Duplicate chunks of one note count once. Ties break by score descending, then note id ascending. `summary` counts hits for types F, P, T and Z.

## Files

| File | Meaning |
|---|---|
| `b-old-mini.json` | Legacy v1.3.2, substrate mode, frozen mini corpus, harness chunking |
| `b-old-full.json` | Legacy v1.3.2, substrate mode, full corpus, harness chunking |
| `b-new-*.json` | Same harness ingestion on the new target, after K.15 |
| `p0-*.json` | Product ingestion, recorded at gate G0 |

`b-old-mini.json` and `b-old-full.json` are written only after a real run against the corpus that lives outside this repository. They are not part of a run that cannot see that corpus.

## Compare

`scripts/benchmark/compare.mjs --result <json> --baseline <json> [--target-total N] [--target-z N]`

| Exit | Meaning |
|---|---|
| 0 | Baseline held, and every supplied target is reached |
| 10 | Total hits dropped, or a question type lost more than 1 hit |
| 11 | No regression, but a target was not reached |
| 20 | Harness error |

## Commands

Real baseline (paths and the namespace come from outside the checkout):

```bash
npm run bench:vault -- --questions <BAKEOFF_QUESTIONS> --vault <VAULT> --manifest <MINI_MANIFEST> --namespace <ns> --tier mini --target legacy --out <out-mini>
npm run bench:vault -- --questions <BAKEOFF_QUESTIONS> --vault <VAULT> --namespace <ns> --tier full --target legacy --out <out-full>
npm run bench:compare -- --result <out-mini> --baseline scripts/benchmark/baselines/b-old-mini.json
```

`legacy` talks to the legacy REST API. `shell` talks to the new API. Both use `NOVACORTEX_URL` and `NOVACORTEX_TOKEN`. The shell base URL is taken as given, including a prefix when the caller supplies one. Each run deletes that namespace until the server reports `memoriesDeleted` 0, so a second run replaces the previous chunks even when one delete page is not the whole namespace. A reset that never reports empty exits 20 and writes nothing. Scoring starts only after search mode is `semantic` or `hybrid` and every ingested note returns a numeric score. `embedding.model` and `embedding.dim` come from the server health payload. `embedding.mode` is the search mode that was actually used. A missing score is left out. A run that stays on text fallback, or that never sees those scores, exits 20 and writes no file. `mode` is omitted for `--target local`.

The synthetic self-test does not use that corpus. `--target local` ranks with a deterministic in-process hash embedding (`harness-hash-v1`) and does not call the network:

```bash
npm run bench:vault -- \
  --questions tests/benchmark/fixtures/questions.json \
  --vault tests/benchmark/fixtures/vault \
  --manifest tests/benchmark/fixtures/manifest.json \
  --namespace fixture --tier mini --target local --out <out>
```

Run that command twice. The hit and rank columns must match.

LongMemEval stays a separate command and is not part of the vault self-test. Pass the reader and the judge explicitly. The script default models are unchanged. Pass `--model-snapshot` only when the run should record a snapshot date; otherwise the result leaves that date unset. 2026-07-06 belongs to the committed run with reader gpt-5-mini and judge gpt-4o. `--subset` draws a stratified sample; `--seed` makes that sample repeatable (default seed 7).

```bash
npm run bench:lme -- --data <LME_DATA> --mode substrate --subset 50 --seed 7 --reader <LME_READER> --judge <LME_JUDGE> --model-snapshot <YYYY-MM-DD> --out <out>
```

`--mode enriched` selects the enrichment entry point. That entry point still ingests the verbatim substrate and does not call a model. Later work can replace the function without changing the substrate path.
