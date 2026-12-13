# Review checklist

Source: `docs/loop/ENGINEERING-SPEC.md`, section 5. Each item is `pass`, `fail`, `na` or `unverified`. The key in parentheses is the field of `checks` in the verdict. Section 8 of the ticket brief says which CI checks apply to the ticket; use `na` only where the brief says so, and give the reason in `notes`.

## Items

| No | Item (verdict key) | Evidence | Blocker when |
|---|---|---|---|
| 1 | Spec coverage (`spec`): every line of goal, interfaces and acceptance tests is implemented, no unlisted public interface | diff against the brief | something is missing, or added without being listed |
| 2 | Tests first (`testsFirst`): the test commit is first, red for the right reason, all named tests are present | CI `tests-first`, git history | a test is missing or was weakened later |
| 3 | Port gate guard (`portGate`): no `.skip`, `.todo`, `.only`, fewer `expect(`, changed expected values, higher timeouts, deleted tests; `knownDeviations` unchanged without approval | diff of the test files, CI `port-gate` | any weakening |
| 4 | Regression tests (`regression`): embeddings on for MCP write paths, namespace isolation in all reading tools, session context with query and namespace run unchanged; new write or read paths have their own counterpart | CI `regression`, diff | a new path without a test, or a test weakened |
| 5 | Benchmark subset (`benchmark`): result of `compare.mjs`, delta per question type, distance to the threshold; neutral tickets identical to the baseline | CI `bench-t1`, attached result | below the threshold |
| 6 | Security, secrets (`secrets`): no keys, tokens or passwords in code, fixtures, logs or PR text; log output without token values | diff, CI `secrets` | a hit |
| 7 | Security, auth and namespace (`authNamespace`): every new route and tool checks token and namespace scope (default deny), inputs are validated, no string concatenation in SurrealQL, error texts without internals | diff, interfaces of the brief | a check is missing |
| 8 | Authorship (`authorship`): all commits by `Nova-DevBot`, no co-author lines | CI `authorship` | any deviation |
| 9 | Scope (`scope`): files within the ticket, no unrelated refactoring, migration numbers consecutive | CI `scope`, diff | more than 20 percent outside |
| 10 | Honesty (`honesty`): numbers in the PR text match the CI report, open points are named, no corpus paths or question texts | PR text, CI report | any deviation |

## How to check each item

### 1. Spec coverage

1. List the lines of sections 2, 4 and 5 of the brief (goal, interfaces, acceptance tests), including the planner amendments.
2. For each line find the code or test in the diff. A line without a counterpart is a finding.
3. List every new exported function, route, tool, CLI command, environment variable and migration in the diff. One that the brief does not list is a finding.
4. A new environment variable must appear in `docs/novacortex-docs/configuration.md`.

### 2. Tests first

1. Read the `tests-first` entry of the CI report.
2. Confirm in the commit list that the first commit is `test(<id>): ...` and touches only test files and fixtures.
3. Confirm that every test file named in section 5 of the brief exists.
4. Compare the test files of the first commit with the head: assertions may be added later, not removed or loosened.

### 3. Port gate guard

Applies to K tickets and to every ticket that touches a ported test file (the brief says which).

1. Read the `port-gate` entry of the CI report: exit code, executed tests per file, skipped tests. A skipped test in a ported file is a blocker.
2. Read the diff of each ported test file. Allowed are changes to import paths, boot helpers, fixture locations and the base URL. Anything else is a finding.
3. Compare the executed test count per file with `tests/port/manifest.json`.
4. If `knownDeviations` or `knownGaps` in the manifest changed, the PR must link the maintainer's approval for that entry. Without it: blocker.

### 4. Regression tests

Applies from K.5 on.

1. Read the `regression` entry of the CI report.
2. Confirm that none of the regression files changed in a weakening way: `tests/core/embedding-paths.test.ts`, `tests/core/decay.test.ts`, `tests/api/namespace-limit.test.ts`, `tests/api/namespace-isolation.test.ts`, `tests/mcp/embedding-on.test.ts`, `tests/mcp/namespace-isolation.test.ts`, `tests/mcp/session-context.test.ts`.
3. For each new write path in the diff: is there a test that the written memory gets a vector, with the embedder on?
4. For each new read path (route, tool, session function): is it covered by an isolation test with a token bound to another namespace?

### 5. Benchmark subset

1. If the brief says "not relevant" or "neutral": the hits must be identical to the base state. Without a result file the item is `unverified` once a benchmark target exists; before that it is `na`.
2. If the brief names a threshold: read the exit code of `compare.mjs` and the delta per question type. Fill `benchmarkDelta`.
3. `na (corpus not available)` in the CI report is not `pass`. Without an attached result the item is `unverified`.
4. Set the risk flag `near-threshold` where it applies.
5. Search the diff for branching on question ids, titles or note paths (section 7.5 of the spec).

### 6. Security, secrets

1. Read the `secrets` entry of the CI report.
2. Read new fixtures, log statements and the PR text yourself. Look for key, token and password values, for corpus paths and for benchmark question texts.
3. Log statements must not print a token, a secret or note text.
4. Planner addition for this public repository: the PR text and committed files contain no prices, invoices, plan names or account identifiers. Iteration counts, runtime and token counts are allowed, as section 3.2 of the spec asks for them.

### 7. Security, auth and namespace

1. List every new or changed route, MCP tool, CLI command that talks to the server, and job handler.
2. For each: where is the token checked, which scope is required, where is the namespace bound? The default must be deny.
3. Check that inputs are validated before use, and that SurrealQL uses bound parameters, never string concatenation with caller input.
4. Check error texts: no stack trace, no internal path, no query text, no external domain.
5. Check that `/health` without a token returns the status only.
6. Set the risk flags `touches-auth` and `touches-namespace` where they apply.

### 8. Authorship

1. Read the `authorship` entry of the CI report.
2. Every commit of the PR has author and committer `Nova-DevBot <298337751+Nova-DevBot@users.noreply.github.com>` and no `Co-authored-by` line.

### 9. Scope

1. Read the `scope` entry of the CI report.
2. Compare the changed files with the `scope` list in the front matter of the brief. A protected path may change only if the brief lists it under `protectedPathExceptions`.
3. Look for refactoring that the ticket does not need.
4. New migration files continue the numbering without a gap or a duplicate.
5. Before K.15: no change under `packages/api/src/` or `packages/mcp-server/src/`.

### 10. Honesty

1. Compare every number in the PR text with `loop-ci-report.json` and the attached benchmark result.
2. The PR text follows `docs/loop/PR-TEMPLATE.md`; no field is empty without a reason.
3. Open points, skipped work and checks reported as `na` are named in the PR text.
4. No corpus path and no question text in the PR text.

## Mapping to CI checks

| Checklist item | CI check in `loop-ci-report.json` |
|---|---|
| 1 Spec coverage | none (reviewer only); `build-typecheck-lint` and `unit` must be green before any review starts |
| 2 Tests first | `tests-first` |
| 3 Port gate guard | `port-gate` |
| 4 Regression tests | `regression` |
| 5 Benchmark subset | `bench-t1` |
| 6 Security, secrets | `secrets` |
| 7 Security, auth and namespace | none (reviewer only) |
| 8 Authorship | `authorship` |
| 9 Scope | `scope`, `deps`, `container` |
| 10 Honesty | `pr-body` |

A CI status `flaky` is never `pass`: it is a blocker finding that names the test.
