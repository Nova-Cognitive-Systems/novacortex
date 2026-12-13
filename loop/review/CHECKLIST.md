# Review checklist

Source: `docs/loop/ENGINEERING-SPEC.md`, section 5 (checklist) and section 4 (CI checks). Used by R1-fast and R1-deep on every PR. R2 uses `loop/review/SECOND-OPINION.md`.

This file is a protected path. Builders do not change it.

## How to use

- Each item gets exactly one status: `pass`, `fail`, `na` or `unverified`.
- `na` needs a reason in the verdict's `notes`.
- `unverified` needs a reason and prevents `approve`.
- A `fail` needs a finding with evidence (file and line, quote, or CI report entry).
- The column "Verdict key" names the field in `checks` of the verdict JSON.

## Items

| No | Item | Verdict key | Evidence | Blocker when |
|---|---|---|---|---|
| 1 | Spec coverage: every line of goal, interfaces and acceptance tests is implemented. No unlisted public interface. | `spec` | diff against the ticket brief | something is missing, or something was added without being listed |
| 2 | Tests first: the test commit comes first, the tests were red for the right reason, all named tests are present. | `testsFirst` | CI `tests-first`, git history | a test is missing or was weakened later |
| 3 | Port gate guard: no `.skip`, `.todo`, `.only`, no fewer `expect(`, no changed expected values, no higher timeouts, no deleted tests. `knownDeviations` unchanged without approval. | `portGate` | test file diff, CI `port-gate` | any weakening |
| 4 | Regression tests: embeddings on for MCP write paths, namespace isolation in all reading tools, session context with query and namespace all run unchanged. New write or read paths have their own counterpart. | `regression` | CI `regression`, diff | a new path without a test, or a weakened test |
| 5 | Benchmark subset: `compare.mjs` result, delta per question type, distance to the threshold. Neutral tickets are identical to the baseline. | `benchmark` | CI `bench-t1` | below the threshold |
| 6 | Security, secrets: no keys, tokens or passwords in code, fixtures, logs or PR text. Log output carries no token values. | `secrets` | diff, CI `secrets` | a hit |
| 7 | Security, auth and namespace: every new route and tool checks token and namespace scope (default deny). Inputs are validated. No string concatenation in SurrealQL. Error texts carry no internals. | `authNamespace` | diff, ticket interfaces | a check is missing |
| 8 | Authorship: all commits are `Nova-DevBot`, no co-author lines. | `authorship` | CI `authorship` | any deviation |
| 9 | Scope: files are within the ticket, no unrelated refactoring, migration numbers are consecutive. | `scope` | CI `scope`, diff | over 20 percent of the diff outside the file list, or a protected path changed by a ticket that may not change it |
| 10 | Honesty: numbers in the PR text match the CI report, open points are named, no vault paths or question texts. | `honesty` | PR text, CI report | any deviation |

## How to check each item

**1. Spec coverage.** Go through the brief sections "Goal", "Interfaces" and "Acceptance tests" line by line. For each line, name the file and line that implements it and the test that covers it. List every exported function, route, tool, CLI flag and environment variable in the diff and confirm that the brief names it. For a new environment variable see refinement PR-1.

**2. Tests first.** Read the `tests-first` entry of the CI report. Confirm in the git history that the first commit of the branch is `test(<id>): ...` and touches only test files and fixtures. Confirm that the tests failed at that commit because the function was missing, not because of a typo or a wrong import. Compare the list of test files in the brief with the files in the diff.

**3. Port gate guard.** Applies to K tickets and to every ticket that touches a file listed in `tests/port/manifest.json`. For each such file, diff it against the base. Allowed: import paths, boot helpers, fixture locations, base URL. Forbidden: fewer `expect(`, `it(` or `test(` calls, a new `.skip`, `.todo` or `.only`, a changed expected value, a higher timeout, a deleted test or file. A change to `knownDeviations` in the manifest needs a reference to the maintainer's approval. For skipped tests see refinement PR-2.

**4. Regression tests.** Read the `regression` entry of the CI report. The check applies from K.5 on. The set of regression tests grows with the port (refinement PR-3). Confirm that none of these files changed in a weakening way. For every new write path, look for a test that proves a vector exists afterwards. For every new read path, look for a test that proves another namespace never appears.

**5. Benchmark subset.** Read the `bench-t1` entry. For a ticket with a threshold: `compare.mjs` exit 0 and the delta per question type. For a neutral ticket: hits identical to the baseline. If the entry is `na (corpus not available)`, the status is `na` and the PR text must say so. Flag `near-threshold` when the result is exactly at the threshold. Grep the diff for branches on question ids, note titles or note paths.

**6. Secrets.** Read the `secrets` entry. Search the diff for token prefixes, key material, passwords, private URLs and absolute home paths. Check new log statements: no token value, no Authorization header, no note content. Check fixtures: synthetic only.

**7. Auth and namespace.** For every new or changed route and MCP tool: find the call into the shared authorization function, the required scope and the namespace binding. Default is deny. Check that request bodies and parameters are validated by a schema. Check every SurrealQL statement for bound parameters. Check error responses for stack traces, file paths, query text and external domains.

**8. Authorship.** Read the `authorship` entry. It covers author name, author email, committer name, committer email and the commit message body of every commit of the PR.

**9. Scope.** Read the `scope` entry. Compare the changed files with the "Files" section of the brief. Protected paths are `scripts/loop/`, `loop/review/`, `.github/workflows/`, `tests/port/`, `scripts/port/` and `scripts/benchmark/baselines/`. By the spec they may change only in P0.8, K.2 and P0.6. For other tickets see refinement PR-4. Check that new migration files continue the numbering without a gap.

**10. Honesty.** Compare every number in the PR text with the CI report and the baseline files. Check that failed attempts, skipped steps, `na` results and open questions are stated. Check that the PR text contains no vault path, no note title, no question text and no cost, billing or account information.

## Mapping to CI checks

| CI check (`loop-ci-report.json`) | Checklist item |
|---|---|
| `build`, `typecheck`, `lint` | precondition for any review |
| `unit` | precondition; `flaky` is a blocker |
| `tests-first` | 2 |
| `port-gate` | 3 |
| `regression` | 4 |
| `bench-t1` | 5 |
| `authorship` | 8 |
| `secrets` | 6 |
| `scope` | 9 |
| `deps` | 6, 9 (new dependency: license, audit, install scripts) |
| `container` | 7 (process does not run as root), 9 |
| `pr-body` | 10 |
| `verdict` | decides the approval label, not a review item |

A reviewer does not start while a CI check is `fail`. CI contains only what a program can decide. Everything else is this checklist.

## Plan refinements

These four points refine the spec. They come from `docs/loop/PLAN.md`, section "Spec contradictions". Each applies once the maintainer has accepted the named contradiction id. Until then the spec text applies, and a case that depends on the refinement is an `escalate` verdict, not a `fail`.

| Id | Refinement | Plan reference |
|---|---|---|
| PR-1 | A ticket that introduces an environment variable also changes `packages/shell/src/config.ts`, `docs/novacortex-docs/configuration.md` and `tests/shell/config.test.ts`. A variable missing from one of the three is a `spec` finding. | C-23 |
| PR-2 | A ported test that is skipped at run time, or that returns early without asserting, does not count as ported. Removing a skip condition is an allowed change because it strengthens the test. | C-14 |
| PR-3 | Regression set by stage: from K.5 `tests/core/embedding-paths.test.ts`; from K.7 `tests/api/namespace-isolation.test.ts`; from K.9 `tests/mcp/embedding-on.test.ts` and `tests/mcp/namespace-isolation.test.ts`; from K.10 `tests/mcp/session-context.test.ts`. | C-21 |
| PR-4 | A protected file may change in another ticket only if that ticket's brief lists exactly that file under "Files". In `tests/port/manifest.json` a K ticket may change only the status and target paths of its own module. | C-19 |
