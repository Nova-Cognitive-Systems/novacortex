# Digest template

Source: `docs/loop/ENGINEERING-SPEC.md`, sections 3.7 and 3.8. `npm run loop:digest -- --batch <id>` (ticket P0.8) fills this template from the CI reports and verdicts and writes `digest-<batch>.md`.

## Rules for the digest

- At most 70 lines. If the content does not fit, shorten the change summaries first, never the decision line, the PR table, the metrics or the open items.
- Every PR appears with its full commit SHA. An approval covers exactly the listed SHAs. A PR that changes after the digest falls out of the approval.
- Only PRs with the label `ai-approved` on the listed SHA are in the table. Escalated and unapproved PRs of the batch are listed under "Escalated and open".
- Numbers come from `loop-ci-report.json`, the verdicts and the benchmark results. Benchmark questions appear by id and type only.
- No secret, no corpus path, no question text, no note text. No price, invoice, plan name or account identifier.
- Sections stay in this order. A section without content says "none".

## Template

```markdown
# Digest <batch> (<date>)

**Decision requested:** approve batch <batch> with <n> PRs at the SHAs below. Merge order: <ticket, ticket, ...> (bottom of the stack first).

## PRs

| Ticket | Size | Rounds | Verdicts (fast / deep / second) | CI | SHA | Link |
|---|---|---|---|---|---|---|
| <id> | <S/M/L> | <n> | <approve / approve / approve or n/a> | <pass, or list of na checks> | <40 characters> | <PR URL> |

## Changes

- **<id>:** <one or two lines: what changed, in the words of the ticket goal>
- **<id>:** <...>

## Metrics

| Metric | Baseline (<name>) | Now | Delta |
|---|---|---|---|
| Tier 1 total (of 40) | <n> | <n> | <+/-n> |
| F (of 11) / P (of 10) / T (of 10) / Z (of 9) | <n/n/n/n> | <n/n/n/n> | <+/-n per type> |
| Port gate coverage (of 40 files) | <n> | <n> | <+n> |
| p95 search latency (ms) | <n> | <n> | <+/-n> |
| Regression suite | <pass/fail> | <pass/fail> | |

Checks reported as `na` or `unverified`: <ticket: check (reason); ... or none>

## Risk flags

- <id>: <touches-auth, touches-namespace, new-dependency, migration, near-threshold>, <one line why it matters here>

## Escalated and open

- <id>: <E1 or E2, what blocks, the two proposals, the recommendation>
- Open findings deferred by the builder: <id F-n: one line, or none>
- Maintainer decisions due for the next batch: <Q-n: one line, or none>

## Sample

Drawn for a full read by the maintainer (1 of 5 `ai-approved` PRs, at least 1): <id>, <PR URL>
Missed blockers found in earlier samples: <n> (target 0)

## Approval forms

- "Approve batch <batch>": all PRs above at the listed SHAs.
- "Approve batch <batch> without <id>": all except the named PR.
```

## Never part of a batch

These always need a separate approval and never appear in the PR table: the pricing page, a release, a tag, a publication, paid benchmark runs, changes to `knownDeviations`, and the deployment acceptance on Kubernetes (Talos). If a PR of the batch contains one of them, the digest names it under "Escalated and open" and asks for the separate approval.

## After the approval

- The orchestrator merges in stack order, bottom first. After each merge CI runs on the new `main`. On red the orchestrator stops and reports.
- Nothing is merged without the maintainer's explicit approval for that PR and its commit SHA. An earlier approval is not standing permission for the next batch.
- If the maintainer finds a blocker in the sample that the reviewers missed, in two consecutive batches, batch approval pauses and the maintainer reads PRs individually again.
- Calibration (tickets P0.8, P0.6, K.1): the digest of sub-batch B1a additionally carries the comparison table of the two builder models with the metrics of section 6.1 of the spec. Only the chosen solution of each ticket is in the PR table.
