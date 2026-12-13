# Pull request template for loop tickets

Source: `docs/loop/ENGINEERING-SPEC.md`, section 3.2 step 6. Every builder PR uses this body. `check-pr-body.mjs` (ticket P0.8) checks that each heading is present and that the numbers match `loop-ci-report.json`. Title: `<id>: <title>`. Labels: `loop`, `needs-review`. Draft, no auto-merge.

Do not put secrets, corpus paths, benchmark question texts, note texts, prices or account identifiers into the PR text.

```markdown
## Goal

<the goal of the ticket in one or two sentences; link `docs/loop/tickets/<id>.md`>

## Changes

- <file or module: what changed>

## Tests

- Tests written first (commit `<sha>`): <files>
- Ported test files (K tickets): <n files, n tests executed, 0 skipped>
- Full run: `npm test` twice: <passed / failed / flaky>

## Metrics before and after

| Metric | Before | After |
|---|---|---|
| Tier 1 total (of 40) | <n or na (reason)> | <n or na (reason)> |
| F / P / T / Z | <n/n/n/n> | <n/n/n/n> |
| p95 search latency (ms) | <n> | <n> |
| Port gate (K tickets): exit code, files ported | <...> | <...> |

## CI report

Head SHA: `<40 characters>`

| Check | Status |
|---|---|
| build-typecheck-lint | <pass / fail / na (reason)> |
| unit | <pass / fail / flaky> |
| tests-first | <...> |
| port-gate | <...> |
| regression | <...> |
| bench-t1 | <...> |
| authorship | <...> |
| secrets | <...> |
| scope | <...> |
| deps | <...> |
| container | <...> |
| pr-body | <...> |

## Resources used

Iterations: <n of limit>. Runtime: <duration>. Tokens: <input / cache read / output, counts only>.

## Risks

- <risk and what limits it, or none>

## Open questions

- <question, or none>
- Protected paths touched: <path (allowed by the brief), or none>
- Known deviations touched: <KD id with link to the approval, or none>
```
