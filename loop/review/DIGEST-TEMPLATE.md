# Digest template

Source: `docs/loop/ENGINEERING-SPEC.md`, section 3.7 (batches, digest and stacking), section 3.8 (merge rule) and section 10 (phase gates).

This file is a protected path. Builders do not change it. `scripts/loop/digest.mjs` (ticket P0.8) fills the template below and writes `digest-<batch>.md`.

## Rules for the digest

1. At most 70 lines, including blank lines. If the content does not fit, shorten the summaries, never the PR table, the metrics or the open items.
2. One digest per batch or sub-batch. Batches: B1, GS, B2, G0, G1, G2, G3. Sub-batches are named in `docs/loop/PLAN.md`.
3. Every listed PR is `ai-approved` on the listed commit SHA. The SHA is written in full (40 characters).
4. All sections are present, in this order. An empty section says "none".
5. The digest contains only ticket ids, numbers, SHAs and links. No question texts, no note titles, no vault paths, no secrets.
6. The digest contains no cost, billing or account information.
7. A PR that changes after the digest falls out of the approval.
8. Never part of a batch, always a separate approval: pricing page, release, tag, publication, paid benchmark runs, changes to `knownDeviations`, deployment acceptance on Kubernetes (Talos).
9. Merge happens only after the maintainer's explicit approval for the listed PRs and SHAs, in stack order (bottom first). After each merge CI runs on the new `main`. On red the orchestrator stops and reports.

## Sections

| Section | Content |
|---|---|
| Decision line | what the maintainer is asked to approve, in one line |
| PR table | ticket, size, review rounds, verdicts per stage, CI result, commit SHA, link |
| Summary of changes | at most two lines per PR |
| Metrics | tier 1 total and per question type against the baseline, port gate coverage x of 40, p95 latency, regression suite |
| Risk flags | flags from the verdicts, per PR |
| Escalated and open items | E1 and E2 items, disputed findings, deferred findings, PRs without a valid verdict |
| Sample | the PR drawn for the maintainer's sample (1 of 5, at least 1) |
| Approval forms | the exact sentences the maintainer can answer with |

## Template

Placeholders are written as `{{name}}`. Repeating rows are marked with `{{#each ...}}` and `{{/each}}`.

```markdown
# Digest {{batch}} ({{date}})

**Decision:** approve batch {{batch}}: {{prCount}} PRs, merge in the listed order. Gate criteria: {{gateStatus}}.

## PRs (merge order, bottom of the stack first)

| Ticket | Size | Rounds | Verdicts (fast / deep / second) | CI | Commit SHA | PR |
|---|---|---|---|---|---|---|
{{#each prs}}
| {{ticket}} | {{size}} | {{rounds}} | {{fast}} / {{deep}} / {{second}} | {{ci}} | {{sha}} | {{link}} |
{{/each}}

## Summary of changes

{{#each prs}}
- **{{ticket}}**: {{summary}}
{{/each}}

## Metrics

| Metric | Baseline ({{baselineName}}) | Now | Delta |
|---|---|---|---|
| Tier 1 total (of 40) | {{base.total}} | {{now.total}} | {{delta.total}} |
| Type F (of 11) | {{base.F}} | {{now.F}} | {{delta.F}} |
| Type P (of 10) | {{base.P}} | {{now.P}} | {{delta.P}} |
| Type T (of 10) | {{base.T}} | {{now.T}} | {{delta.T}} |
| Type Z (of 9) | {{base.Z}} | {{now.Z}} | {{delta.Z}} |
| Search latency p95 (ms) | {{base.p95}} | {{now.p95}} | {{delta.p95}} |
| Port gate coverage | | {{portGate.ported}} of 40 ported, {{portGate.deviating}} knowingly deviating, {{portGate.open}} open | |
| Regression suite | | {{regression}} | |

## Risk flags

{{#each prs}}
- {{ticket}}: {{riskFlags}}
{{/each}}

## Escalated and open items

{{#each openItems}}
- {{kind}} {{ticket}}: {{text}}
{{/each}}

## Sample

Drawn for the maintainer's read: {{sample}}. Missed blockers in the previous batch: {{missedBlockers}}.

## Approval forms

- "Approve batch {{batch}}": all listed PRs with the listed SHAs.
- "Approve batch {{batch}} without <ticket>": excludes one PR and every PR stacked on it.
- Not covered by this approval: {{separateApprovals}}.
```

## Line budget

| Part | Lines (max) |
|---|---|
| Title and decision | 4 |
| PR table | 4 + number of PRs |
| Summary of changes | 3 + 2 per PR |
| Metrics | 13 |
| Risk flags | 3 + number of PRs |
| Escalated and open items | 3 + number of items |
| Sample | 4 |
| Approval forms | 6 |

With seven PRs the digest stays under 70 lines when the open items do not exceed eight lines. With more, `digest.mjs` shortens the summaries to one line per PR first.

## Calibration digest (Sprint 1)

For the calibration A/B of P0.8, P0.6 and K.1 the digest additionally carries one table with the metrics of spec section 6.1 per ticket and builder model: CI green on first try, review rounds, findings by severity, benchmark delta. The maintainer reads both solutions of each ticket in full. The switch rule is spec section 6.2.
