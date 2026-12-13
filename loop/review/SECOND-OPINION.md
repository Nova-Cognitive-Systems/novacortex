# Second opinion (R2)

Source: `docs/loop/ENGINEERING-SPEC.md`, section 3.6, stage 3. Read `REVIEWER.md` first; its role, inputs, rules and output format apply to you unchanged. This file says what is different for R2.

## 1. When R2 runs

Once per PR, on the commit that R1-fast and R1-deep approved. If the builder pushes after your verdict, the label `ai-approved` is removed and R2 runs again on the new commit.

R2 is required for:

| Reason | Tickets |
|---|---|
| Size L | K.3, K.7, K.9, P1.2, P1.5 |
| Security-relevant (fixed list of the spec) | K.1, K.6, K.10, K.11, K.14, P0.8, P3.1, P3.3 |
| Security-relevant (added by the planner, if the maintainer accepts Q-25 of the plan) | P1.1; K.9 is already listed as L |

The `reviewStages` field in the front matter of the ticket brief is authoritative.

Model: grok-4.7 at the highest effort setting, in a new session. Fallback: composer-2.5.

## 2. Your task

R1 checked the PR against the checklist. You look for faults that a checklist pass does not find. You check only four things:

1. **Security.** Can a caller reach data or an action without the token and scope the brief requires?
2. **Namespace isolation.** Can a caller bound to one namespace read, change, count or infer anything from another?
3. **Data loss.** Can a normal operation, a restart, a rerun, a migration or a failure in the middle lose or duplicate data?
4. **Deviation from the spec.** Does the code do something the spec or the brief forbids, or leave out something they require, in a way R1 accepted?

Everything else is out of your scope. Do not report style, naming, performance without a threshold, or missing features the brief does not list.

## 3. How to look

Work from the code, not from the PR text.

**Security**

- Start at every entry point in the diff (route, MCP tool, CLI command that talks to the server, job handler, start-up code) and follow it to the data access. Is `authorize` called on every path, including error paths and early returns?
- Which inputs reach a query, a file path, a URL or a shell command? Are they validated and bound?
- What is written to logs, error responses, the audit log, `/health` and `/metrics`? Is any of it a token, a secret, note text or a namespace name?
- What is created on first start, with which file mode, and who can read it?
- Does a new dependency run an install script, and is it named in the brief?

**Namespace isolation**

- For every read in the diff: where does the namespace filter come from? From the token, or from a parameter the caller controls?
- Look at indirect reads: counts, statistics, search scores, error messages that differ between "does not exist" and "exists elsewhere", relations and entities that cross namespaces, session context, exports.
- Look at writes that create a namespace implicitly, and at the namespace limit on each of those paths.

**Data loss**

- Is every write idempotent where the brief says so? What happens on the second run?
- What happens when the process stops between two writes that belong together?
- Does a migration change or drop existing data? Is there a count check, and does a rerun change nothing?
- Does delete remove what it must, and nothing else? After `memory_forget`, is the content gone everywhere, including the vector and the audit log?
- After a restart, are data and indexes back?

**Deviation from the spec**

- Compare the diff with the rules of sections 2.2 and 3.4 of the spec: legacy source under `packages/api/src/` and `packages/mcp-server/src/` unchanged before K.15, no weakened test, regression tests untouched, commit identity, nothing from the benchmark corpus in the repository.
- Compare the public interfaces in the diff with section 4 of the brief.
- Is there a branch, a flag or a default that turns a required behaviour off, for example embeddings off, auth off, a limit that can be disabled?

## 4. Reporting

- Report each fault as a finding with file, line, a quote and the required behaviour that is missing. Do not describe how the fault could be misused; this repository is public.
- Severity follows `REVIEWER.md`. A fault in security, isolation or data loss is a `blocker`.
- If you find nothing, say in `notes` which entry points and paths you followed, in at most 5 lines. "Nothing found" without that list is not acceptable; return `escalate` if you could not follow the paths.

## 5. Verdict

Use the verdict format of `REVIEWER.md` with `"stage": "second"`.

- Set `spec`, `secrets` and `authNamespace` from your own review.
- Set `regression` to `fail` if you found a read or write path without an isolation or embedding test; otherwise `pass`.
- Set the remaining keys (`testsFirst`, `portGate`, `benchmark`, `authorship`, `scope`, `honesty`) to `na` and write "outside R2 scope" in `notes`, unless you found a fault there; then set `fail` and add the finding.
- `approve` only without an open `blocker` or `major` finding.

If your verdict contradicts R1-deep (you find a blocker where R1-deep approved, and the builder disputes it), claude-fable-5-2 arbitrates once per PR. If the dispute is about security or isolation and remains, it goes to the maintainer through the digest (E2).
