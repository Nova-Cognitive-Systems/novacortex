# Benchmark baselines

JSON files in this directory store **ids and numbers only** — no question text, no note paths, no vault contents.

## Baseline families

| File pattern | Meaning |
|---|---|
| `b-old-mini.json`, `b-old-full.json` | Legacy stack (tag v1.3.2), substrate mode, recorded before the rebuild (B-old). |
| Later baselines | Written by the orchestrator after merge, not inside builder PRs (except P0.6 initial creation when a real run was possible). |

## Result schema (schema `1`)

Vault harness output (`scripts/benchmark/vault/run.mjs`) matches:

```json
{
  "schema": 1,
  "tier": "mini",
  "gitSha": "…",
  "embedding": { "model": "…", "dim": 0 },
  "corpus": { "notes": 0, "chunks": 0, "sensitivityMax": 0 },
  "questions": [{ "id": "…", "type": "F", "hit5": true, "rank": 1, "latencyMs": 0 }],
  "summary": { "F": 0, "P": 0, "T": 0, "Z": 0, "total": 0 },
  "latency": { "p50": 0, "p95": 0 }
}
```

## Compare

```bash
node scripts/benchmark/compare.mjs --result <json> --baseline scripts/benchmark/baselines/b-old-mini.json
```

Exit codes: `0` pass, `10` regression, `11` target not reached, `20` harness error.

## Recording B-old (outside this repo’s checkout)

```bash
npm run bench:vault -- \
  --questions <BAKEOFF_QUESTIONS> \
  --vault <VAULT> \
  --manifest <MINI_MANIFEST> \
  --tier mini \
  --target legacy \
  --out /tmp/b-old-mini.json
```

Paths `<BAKEOFF_QUESTIONS>`, `<VAULT>`, and `<MINI_MANIFEST>` are supplied outside the repository.