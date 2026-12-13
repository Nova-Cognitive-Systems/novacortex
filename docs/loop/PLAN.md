# NovaCortex rebuild: plan and sprint assignment

Planning run for `docs/loop/ENGINEERING-SPEC.md` ("new shell, old core"). Checked against `main` at commit dc861d5 (tag v1.3.2). This document is written by the planner role; it contains no code changes.

Companion files:

- `docs/loop/tickets/<id>.md`: one brief per ticket (39 files).
- `docs/loop/PR-TEMPLATE.md`: body template for builder PRs.
- `loop/review/REVIEWER.md`, `CHECKLIST.md`, `SECOND-OPINION.md`, `DIGEST-TEMPLATE.md`: the reviewer package.

## 1. Summary

- **Tickets:** 38 plus the conditional P3.5, all kept. No ticket is split or merged. Sizes: 9 S, 25 M, 5 L.
- **Check against the code:** the root scripts, the package layout, all 40 test files, the Compose files, the Dockerfiles and both CI workflows were read; the root build, the root typecheck, the lint and the test suite were run in a fresh checkout.
- **Measured on `main`:** 40 test files with 265 tests, as the spec says. Without a live stack 187 tests really run; 78 tests in 14 files need a running legacy stack (section 7.2). `npm run build` and `npm run typecheck` fail in a fresh checkout, as K.1 assumes.
- **Spec contradictions:** 35 (section 10). 9 of them hold back a ticket: the named ticket must not start before the resolution is confirmed. They are C-01 (K.1), C-03 (K.3), C-04 (P0.8), C-08 (K.3), C-09 (K.3), C-10 (K.6), C-17 (K.12), C-24 (P0.8), C-33 (P0.2).
- **Open questions:** 33, each with a proposed answer (section 9).
- **Largest findings:** the legacy API is Express, not Hono (C-01). `packages/core` cannot be ported in place while the legacy packages stay buildable (C-03). The embedded database does not allow a separate worker process (C-33). K.3 needs more files than it lists and a benchmark adapter that no ticket creates (C-08). Three known deviations are needed instead of two, and one of the two named by the spec does not exist in the file (C-09, C-10).
- **Batches:** the spec's batches stay. Three of them get sub-batches as approval points (B1a and B1b, GS-a and GS-b, G1-a and G1-b), because the stack depth limit of 3 cannot hold otherwise (C-06).

### Status of the amendments

The briefs repeat the spec for each ticket and add "planner amendments". The amendments are proposals until the maintainer has reviewed this plan. Merging the planning PR accepts the proposed resolutions and answers, except for the questions marked "explicit" in section 9; those need an answer by name. If the maintainer decides differently, the planner updates the affected briefs in a replanning run before the ticket starts (Q-30).

## 2. Refined ticket breakdown

### 2.1 Splits and merges

None. Reasons:

- Batches, the security list, the list of L tickets and the port manifest all refer to ticket ids. A split changes the R2 list and the gate conditions and needs a spec change.
- The two tickets that are too large for comfort get checkpoints inside the ticket instead. K.3 has a spike report (at most 3 iterations) and then "contract test green before the service is touched". K.7 has the 400-line rule as a built-in limit.
- Split candidates for replanning, only if the named trigger occurs: K.3 into K.3a (store) and K.3b (service and ported tests) if half its iteration limit passes without a green contract test; K.13 into K.13a (CLI and JavaScript packages) and K.13b (Python SDK) if the Python suite blocks the port gate.

### 2.2 Changes that are not splits

- **Sub-batches** as approval points: B1a, B1b, GS-a, GS-b, G1-a, G1-b (C-06).
- **Security-relevant list:** the planner adds K.9 and P1.1 (Q-25). K.9 is already reviewed by R2 as an L ticket. P1.1 becomes the 14th PR with R2.
- **Iteration limits:** P0.7, P2.6 and P3.3 have limit 6, as their stop rules say (C-23).
- **Soft dependencies** added by the planner: K.4 needs K.3 for its benchmark measurement; P3.1 needs P3.4 for its restore check; P3.2 follows P3.1 because both edit the same chart file.
- **File lists:** corrected paths (C-02) and added files where a ported test or an acceptance test needs them (C-05, C-08, C-11, C-12). Each brief lists them under "Planner amendments".

### 2.3 All tickets

Kinds: `new` is new functionality, `port` moves existing modules under the port gate, `rewrite` is written from scratch with the legacy source as reading reference, `cleanup` is K.15. Builder models are the defaults of section 6 of the spec before the calibration; the switch rule of section 6.2 may change the default for S and M tickets.

| Id | Title | Size | Limit | Kind | Security | Batch | Builder | Review | Refinement against the spec |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [P0.8](tickets/P0.8.md) | Review loop scaffold: CI entry, reviewer package, digest | M | 12 | new | yes | B1a | composer-2.5 and grok-4.7 | R1-fast, R1-deep, R2 | Reviewer package and PR template come from the planner. Verdict and digest read local files. Check names fixed. Rules for `unit`, `scope`, `deps` and `container` made precise (C-04, C-05, C-24, C-16). |
| [P0.6](tickets/P0.6.md) | Benchmark harness (fitness function of the loop, first) | M | 12 | new | no | B1a | composer-2.5 and grok-4.7 | R1-fast, R1-deep | Target adapters are loaded by name. Tests run against a stub server. Optional write latency block. Baseline names fixed (C-08, C-27, C-31). |
| [K.1](tickets/K.1.md) | Skeleton: one package, one image, one Compose file | M | 12 | new | yes | B1a | composer-2.5 and grok-4.7 | R1-fast, R1-deep, R2 | Express instead of Hono. Replaces three existing files, keeps the legacy Compose file as a copy. Adds the CI steps its test requires. Debian slim base image (C-01, C-25, C-05). |
| [K.2](tickets/K.2.md) | Port gate: manifest, runner, test-diff guard | S | 8 | new | no | B1b | composer-2.5 | R1-fast | Gate counts executed tests. Status is derived. Support files in their own block. Known deviations only with approval (C-04, C-05, C-32). |
| [K.3](tickets/K.3.md) | Storage layer: SurrealDB with vector index, without Qdrant | L | 20 | port | no | B1b | claude-fable-5-2 | R1-fast, R1-deep, R2 | Also moves the storage calls of `memory-service.ts`. Adds the `core` benchmark adapter. Legacy packages leave the root build. Two checkpoints. KD-2 (C-03, C-08, C-09, C-20). |
| [K.4](tickets/K.4.md) | Local embeddings in process | M | 12 | port | no | B1b | composer-2.5 | R1-fast, R1-deep | Keeps the pinned behaviour of the OpenAI-compatible provider. Names the allowed install script. Benchmark needs K.3 (C-15). |
| [K.5](tickets/K.5.md) | Port core: types, memory service, intelligence, decay | M | 12 | port | no | GS-a | composer-2.5 | R1-fast, R1-deep | `env-config.ts` stays untouched (KD-3). Decay unit mapped from the legacy field. Jobs are in-process tasks until P0.1 (C-09, C-34). |
| [K.6](tickets/K.6.md) | Port auth, tokens, license and namespace limit | M | 12 | port | yes | GS-a | composer-2.5 | R1-fast, R1-deep, R2 | Ports the setup route and the `lib` modules here. Limit 3 is set in the source, no known deviation. The limit test grows in K.7 and K.9 (C-10, C-11, C-12, C-35). |
| [K.7](tickets/K.7.md) | Port REST routes, split index.ts | L | 20 | port | no | GS-a | claude-fable-5-2 | R1-fast, R1-deep, R2 | More route modules than listed. Adds the REST isolation test. Processor route for `reconcile` only. `/health/qdrant` dropped (C-12, C-13, C-29). |
| [K.8](tickets/K.8.md) | Port processor, ingest/knowledge and webhooks | M | 12 | port | no | GS-b | composer-2.5 | R1-fast, R1-deep | Adds the knowledge routes and completes the processor routes. Documents the new variable (C-12, C-15). |
| [K.9](tickets/K.9.md) | MCP from scratch: HTTP, token, namespace scope | L | 20 | rewrite | yes (planner) | GS-b | claude-fable-5-2 | R1-fast, R1-deep, R2 | Security-relevant by planner addition. Session tools on an in-memory store until K.10. Adds the `mcp` benchmark adapter. KD-1 (C-21, C-08). |
| [K.10](tickets/K.10.md) | Sessions from scratch: query, namespace and persistence | M | 12 | rewrite | yes | GS-b | composer-2.5 | R1-fast, R1-deep, R2 | Replaces the in-memory store of K.9. Sessions do not consume a memory namespace (C-21). |
| [K.11](tickets/K.11.md) | Setup and first start from scratch | M | 12 | rewrite | yes | GS-b | composer-2.5 | R1-fast, R1-deep, R2 | Extends the setup route of K.6. Names test limited to new paths. Smoke test in two layers (C-11, C-18). |
| [K.12](tickets/K.12.md) | Port web UI | M | 12 | port | no | B2 | composer-2.5 | R1-fast, R1-deep | UI base path needs a decision. `.env.production` is in the repository root. Gate fails if the UI is unreachable (C-17, C-02, C-04). |
| [K.13](tickets/K.13.md) | Port CLI, sdk-js, Python SDK and hook | M | 12 | port | no | B2 | composer-2.5 | R1-fast, R1-deep | Real package paths. Version fields only, nothing published. Adds a pytest step (C-02, C-28). |
| [K.14](tickets/K.14.md) | Migration from v1.3.2 to v2 | M | 12 | new | yes | B2 | composer-2.5 | R1-fast, R1-deep, R2 | PMF path mandatory, direct database read optional. The two ported files have a different subject (C-11). |
| [P0.1](tickets/P0.1.md) | Durable job queue in SurrealDB | M | 12 | new | no | B2 | composer-2.5 | R1-fast, R1-deep | Jobs route module. In-process tasks move onto the queue. Sensitivity is a number (C-34). |
| [P0.5](tickets/P0.5.md) | Vault ingest: Markdown, idempotent, without LLM | M | 12 | new | no | B2 | composer-2.5 | R1-fast, R1-deep | Real SDK path. Path label validation. Baseline is provisional (C-02, C-27, C-23). |
| [K.15](tickets/K.15.md) | Switch over and clean up: remove legacy packages | M | 12 | cleanup | no | G0 | composer-2.5 | R1-fast, R1-deep | Removes the Qdrant adapter. Renames the workspace packages. KD-3. One Unraid template. Release workflow prepared, not run (C-19, C-18). |
| [P0.2](tickets/P0.2.md) | Worker as a mode of the same image | S | 8 | new | no | G0 | composer-2.5 | R1-fast | Worker as a client of the serving process. `bin` in the shell package. Fake clock in tests (C-33, C-16). |
| [P0.4](tickets/P0.4.md) | Enrichment schema and version model | M | 12 | new | no | G0 | composer-2.5 | R1-fast, R1-deep | PMF version rule keeps 1.1 where nothing new is exported. Filter fields are additive (C-22, C-20). |
| [P0.7](tickets/P0.7.md) | NOTICE and third-party license trail | S | 6 | new | no | G0 | composer-2.5 | R1-fast | Iteration limit 6. Needs the upstream names from the maintainer. Runs after K.15 (C-23). |
| [P1.1](tickets/P1.1.md) | Enrichment framework with LLM profiles | M | 12 | new | yes (planner) | G1-a | composer-2.5 | R1-fast, R1-deep, R2 | Security-relevant by planner addition. Sensitivity gate checked twice, missing level counts as the highest. |
| [P1.3](tickets/P1.3.md) | Time extraction: rules first, LLM afterwards | M | 12 | new | no | G1-a | composer-2.5 | R1-fast, R1-deep | Parser result stays backward compatible. Latency delta measured inside one run (C-22, C-31). |
| [P1.2](tickets/P1.2.md) | Entity extraction and resolution | L | 20 | new | no | G1-b | claude-fable-5-2 | R1-fast, R1-deep, R2 | Auth and isolation rules for the entity routes. |
| [P1.4](tickets/P1.4.md) | Fact follow-up from substrate chunks | M | 12 | new | no | G1-b | composer-2.5 | R1-fast, R1-deep | Adds a prompt variant for notes and keeps the conversation prompt. |
| [P1.6](tickets/P1.6.md) | Batch window on a rented GPU (vLLM) | M | 12 | new | no | G1-b | composer-2.5 | R1-fast, R1-deep | CLI and worker reach the queue through the server (C-33). |
| [P1.5](tickets/P1.5.md) | Observations: nightly, incremental consolidation | L | 20 | new | no | G1-b | claude-fable-5-2 | R1-fast, R1-deep, R2 | Documents the new variable. Isolation test for the observations route. |
| [P2.1](tickets/P2.1.md) | Four-way recall with fusion and query analysis | M | 12 | new | no | G2 | composer-2.5 | R1-fast, R1-deep | Fallback fixture holds ids and scores only. Overfitting rules restated. |
| [P2.5](tickets/P2.5.md) | Lexical search: German tokenization and term selection | S | 8 | new | no | G2 | composer-2.5 | R1-fast | Keeps the existing tokenizer tests. |
| [P2.6](tickets/P2.6.md) | Reranker as default after measurement | S | 6 | new | no | G2 | composer-2.5 | R1-fast | Iteration limit 6. Reranker behind a Compose profile (C-23, C-16). |
| [P2.2](tickets/P2.2.md) | Entity graph layer | M | 12 | new | no | G2 | composer-2.5 | R1-fast, R1-deep | Traversal stays inside the namespace. |
| [P2.3](tickets/P2.3.md) | Time layer | S | 8 | new | no | G2 | composer-2.5 | R1-fast | Parser result stays backward compatible (C-22). |
| [P2.4](tickets/P2.4.md) | Observation layer and answer context | M | 12 | new | no | G2 | composer-2.5 | R1-fast, R1-deep | Keeps the pinned index format of `memory_wakeup`. |
| [P3.1](tickets/P3.1.md) | Helm chart for Kubernetes (Talos) | M | 12 | new | yes | G3 | composer-2.5 | R1-fast, R1-deep, R2 | Worker and cronjob are clients of the serving pod. Restore check after P3.4 (C-33, C-26). |
| [P3.2](tickets/P3.2.md) | Metrics and coverage display | S | 8 | new | no | G3 | composer-2.5 | R1-fast | `/metrics` needs a token. Runs after P3.1 (C-26). |
| [P3.3](tickets/P3.3.md) | Namespace limit and license model | S | 6 | new | yes | G3 | composer-2.5 | R1-fast, R1-deep, R2 | Iteration limit 6. Pricing page approved separately. A changed limit touches a regression test and needs explicit approval (C-23, C-26). |
| [P3.4](tickets/P3.4.md) | Re-embed, backup and restore, admin CLI | M | 12 | new | no | G3 | composer-2.5 | R1-fast, R1-deep | Backup and re-embed act through admin routes of the running server (C-33). |
| [P3.5](tickets/P3.5.md) | Qdrant option or final removal (conditional) | S | 8 | new | no | G3 | composer-2.5 | R1-fast | If Qdrant stays, the adapter is written new (C-19). |

## 3. Dependency graph

Thick arrows and orange nodes are the critical path. Blue nodes are critical for gate GS only. Dotted arrows are soft dependencies added by the planner.

```mermaid
graph TD
  subgraph Sprint1["B1a: calibration"]
    P0_8["P0.8 (M)"]
    P0_6["P0.6 (M)"]
    K_1["K.1 (M)"]
  end
  subgraph B1b["B1b"]
    K_2["K.2 (S)"]
    K_3["K.3 (L)"]
    K_4["K.4 (M)"]
  end
  subgraph GSa["GS-a"]
    K_5["K.5 (M)"]
    K_6["K.6 (M)"]
    K_7["K.7 (L)"]
  end
  subgraph GSb["GS-b"]
    K_8["K.8 (M)"]
    K_9["K.9 (L)"]
    K_10["K.10 (M)"]
    K_11["K.11 (M)"]
  end
  subgraph B2["B2"]
    K_12["K.12 (M)"]
    K_13["K.13 (M)"]
    K_14["K.14 (M)"]
    P0_1["P0.1 (M)"]
    P0_5["P0.5 (M)"]
  end
  subgraph G0["G0"]
    K_15["K.15 (M)"]
    P0_2["P0.2 (S)"]
    P0_4["P0.4 (M)"]
    P0_7["P0.7 (S)"]
  end
  subgraph G1["G1"]
    P1_1["P1.1 (M)"]
    P1_3["P1.3 (M)"]
    P1_2["P1.2 (L)"]
    P1_4["P1.4 (M)"]
    P1_6["P1.6 (M)"]
    P1_5["P1.5 (L)"]
  end
  subgraph G2["G2"]
    P2_1["P2.1 (M)"]
    P2_5["P2.5 (S)"]
    P2_6["P2.6 (S)"]
    P2_2["P2.2 (M)"]
    P2_3["P2.3 (S)"]
    P2_4["P2.4 (M)"]
  end
  subgraph G3["G3"]
    P3_1["P3.1 (M)"]
    P3_2["P3.2 (S)"]
    P3_3["P3.3 (S)"]
    P3_4["P3.4 (M)"]
    P3_5["P3.5 (S)"]
  end
  P0_6 ==> K_1
  K_1 ==> K_2
  K_1 --> K_3
  K_2 ==> K_3
  P0_6 --> K_3
  K_1 --> K_4
  K_2 --> K_4
  K_3 ==> K_5
  K_4 --> K_5
  K_5 ==> K_6
  K_6 ==> K_7
  K_7 ==> K_8
  K_6 --> K_9
  K_7 --> K_9
  K_9 --> K_10
  K_9 --> K_11
  K_7 --> K_12
  K_11 --> K_12
  K_7 --> K_13
  K_9 --> K_13
  K_7 --> K_14
  K_13 --> K_14
  K_8 ==> P0_1
  K_8 --> P0_5
  K_8 --> K_15
  K_10 --> K_15
  K_11 --> K_15
  K_12 --> K_15
  K_13 --> K_15
  K_14 --> K_15
  P0_1 --> P0_2
  K_8 --> P0_2
  P0_1 ==> P0_4
  K_5 --> P0_4
  P0_1 --> P1_1
  P0_4 ==> P1_1
  P0_4 --> P1_3
  P1_1 ==> P1_2
  P1_1 --> P1_4
  P0_2 --> P1_6
  P1_1 --> P1_6
  P1_2 ==> P1_5
  P1_4 --> P1_5
  P1_2 ==> P2_1
  P1_3 --> P2_1
  K_3 --> P2_5
  P0_6 --> P2_6
  P2_1 --> P2_2
  P1_3 --> P2_3
  P2_1 --> P2_3
  P1_5 ==> P2_4
  P2_1 ==> P2_4
  P0_2 --> P3_1
  K_15 --> P3_1
  P0_1 --> P3_2
  P0_1 --> P3_4
  P0_4 --> P3_4
  K_4 --> P3_4
  K_3 -. benchmark .-> K_4
  P3_4 -. restore check .-> P3_1
  P3_1 -. shared file .-> P3_2
  DEC1{{"maintainer decision Q-20"}} --> P3_3
  DEC2{{"gate G2 decision Q-21"}} --> P3_5
  classDef crit fill:#ffe0b2,stroke:#e65100,stroke-width:3px;
  classDef gate fill:#e1f5fe,stroke:#0277bd,stroke-width:2px;
  class P0_6,K_1,K_2,K_3,K_5,K_6,K_7,K_8,P0_1,P0_4,P1_1,P1_2,P1_5,P2_1,P2_4 crit;
  class K_9,K_10,K_11 gate;
```

### 3.1 Critical path

- **Feature path:** P0.6, K.1, K.2, K.3, K.5, K.6, K.7, K.8, P0.1, P0.4, P1.1, P1.2, P1.5, P2.1, P2.4. That is 15 tickets with 155 expected iterations (S 5, M 9, L 15). P2.1 is on it because the gate G1 separates P1.5 from phase P2.
- **Gate GS:** after K.7 the gate waits for K.9 followed by K.10 or K.11 (24 expected iterations), which is longer than K.8 (9). K.8 is still on the feature path because P0.1 builds on it.
- **Difference to section 9 of the spec:** the spec's list omits K.6, although K.7 depends on it, and names K.8 as the end of the path to GS (C-07).
- Until K.7 the path is serial. Only P0.8, K.4 and the calibration duplicates run next to it (RD-1).

### 3.2 Dependency table

| Ticket | Size | Depends on | Soft dependency | Direct successors | Critical path | Wave |
| --- | --- | --- | --- | --- | --- | --- |
| P0.8 | M | none | - | - | no | W1 |
| P0.6 | M | none | - | K.1, K.3, P2.6 | **yes** | W1 |
| K.1 | M | P0.6 | - | K.2, K.3, K.4 | **yes** | W2 |
| K.2 | S | K.1 | - | K.3, K.4 | **yes** | W3 |
| K.3 | L | K.1, K.2, P0.6 | - | K.5, P2.5 | **yes** | W3 |
| K.4 | M | K.1, K.2 | K.3 (benchmark) | K.5, P3.4 | no | W3 |
| K.5 | M | K.3, K.4 | - | K.6, P0.4 | **yes** | W4 |
| K.6 | M | K.5 | - | K.7, K.9 | **yes** | W5 |
| K.7 | L | K.6 | - | K.8, K.9, K.12, K.13, K.14 | **yes** | W6 |
| K.8 | M | K.7 | - | P0.1, P0.5, K.15, P0.2 | **yes** | W7 |
| K.9 | L | K.6, K.7 | - | K.10, K.11, K.13 | gate GS | W7 |
| K.10 | M | K.9 | - | K.15 | gate GS | W8 |
| K.11 | M | K.9 | - | K.12, K.15 | gate GS | W8 |
| K.12 | M | K.7, K.11 | - | K.15 | no | W9 |
| K.13 | M | K.7, K.9 | - | K.14, K.15 | no | W9 |
| K.14 | M | K.7, K.13 | - | K.15 | no | W10 |
| P0.1 | M | K.8 | - | P0.2, P0.4, P1.1, P3.2, P3.4 | **yes** | W9 |
| P0.5 | M | K.8 | - | - | no | W10 |
| K.15 | M | K.8, K.10, K.11, K.12, K.13, K.14 | - | P3.1 | no | W11 |
| P0.2 | S | P0.1, K.8 | - | P1.6, P3.1 | no | W11 |
| P0.4 | M | P0.1, K.5 | - | P1.1, P1.3, P3.4 | **yes** | W11 |
| P0.7 | S | none | - | - | no | W12 |
| P1.1 | M | P0.1, P0.4 | - | P1.2, P1.4, P1.6 | **yes** | W13 |
| P1.3 | M | P0.4 | - | P2.1, P2.3 | no | W13 |
| P1.2 | L | P1.1 | - | P1.5, P2.1 | **yes** | W14 |
| P1.4 | M | P1.1 | - | P1.5 | no | W14 |
| P1.6 | M | P0.2, P1.1 | - | - | no | W14 |
| P1.5 | L | P1.2, P1.4 | - | P2.4 | **yes** | W15 |
| P2.1 | M | P1.2, P1.3 | - | P2.2, P2.3, P2.4 | **yes** | W16 |
| P2.5 | S | K.3 | - | - | no | W16 |
| P2.6 | S | P0.6 | - | - | no | W16 |
| P2.2 | M | P2.1 | - | - | no | W17 |
| P2.3 | S | P1.3, P2.1 | - | - | no | W17 |
| P2.4 | M | P1.5, P2.1 | - | - | **yes** | W17 |
| P3.1 | M | P0.2, K.15 | P3.4 (restore check) | - | no | W18 |
| P3.2 | S | P0.1 | P3.1 (shared file) | - | no | W19 |
| P3.3 | S | maintainer decision (Q-20) | - | - | no | W18 |
| P3.4 | M | P0.1, P0.4, K.4 | - | - | no | W18 |
| P3.5 | S | gate G2 measurement and decision (Q-21) | - | - | no | W19 |

## 4. Execution order in waves

Rules: at most three builder agents at once, at most two review runs at once, at most two claude-fable-5-2 runs at once (builders of L tickets, R1-deep of security-relevant tickets and replanning share these two). Priority goes to the critical path, then to the ticket with the most successors. A ticket starts only when its dependencies are merged or `ai-approved` in the stack, and when its blocking questions are answered.

| Wave | Sprint | Batch | Tickets | Builders | Notes |
| --- | --- | --- | --- | --- | --- |
| Plan | 1 | - | planning (this PR) | planner | The maintainer reviews and merges the planning PR. No builder starts before that (Q-30). |
| W1 | 1 | B1a | P0.6 (two runs), P0.8 (two runs) | 3 | Both P0.6 runs and one P0.8 run start. The second P0.8 run takes the first free slot (C-30). P0.6 has priority: it is on the critical path. |
| W2 | 1 | B1a | K.1 (two runs) | 2 | Starts after the maintainer has chosen one P0.6 solution. Both runs start from that state. |
|  |  |  | **Approval B1a** |  | Calibration result, builder default, merge of the three chosen PRs in the order P0.8, P0.6, K.1. |
| W3 | 2 | B1b | K.2, K.3, K.4 | 3 | K.3 starts with its spike. K.3 and K.4 rebase onto K.2 once it is `ai-approved` (stack depth 2). |
|  |  |  | **Approval B1b** |  | Completes batch B1. |
| W4 | 3 | GS-a | K.5 | 1 | Needs K.3 and K.4 merged, or K.4 rebased onto K.3. |
| W5 | 3 | GS-a | K.6 | 1 | Stacked on K.5. |
| W6 | 3 | GS-a | K.7 | 1 | Stacked on K.6 (stack depth 3). |
|  |  |  | **Approval GS-a** |  |  |
| W7 | 4 | GS-b | K.8, K.9 | 2 | Both on K.7. |
| W8 | 4 | GS-b | K.10, K.11 | 2 to 3 | Both stacked on K.9. K.8 may still be running. |
|  |  |  | **Gate GS** |  | Parity gate, all port gates of K.1 to K.11, regression tests, first memory in under 10 minutes. Replanning. |
| W9 | 5 | B2 | K.12, K.13, P0.1 | 3 | P0.1 runs here, not after K.15 (C-07). |
| W10 | 5 | B2 | K.14, P0.5 | 2 | K.14 stacked on K.13. |
|  |  |  | **Approval B2** |  |  |
| W11 | 6 | G0 | K.15, P0.2, P0.4 | 3 | K.15 starts after B2 is merged (six parents). |
| W12 | 6 | G0 | P0.7 | 1 | After K.15, so that the list of files with a header is final. |
|  |  |  | **Gate G0** |  | `port:gate --all` 40 of 40, B-new recorded, harness stable. Replanning. |
| W13 | 7 | G1-a | P1.1, P1.3 | 2 |  |
|  |  |  | **Approval G1-a** |  |  |
| W14 | 7 | G1-b | P1.2, P1.4, P1.6 | 3 | P1.6 needs an outside GPU endpoint only for its real run, not for the PR. |
| W15 | 7 | G1-b | P1.5 | 1 | Needs P1.2 and P1.4; P1.4 is rebased onto P1.2 if both are unmerged. |
|  |  |  | **Gate G1** |  | Replanning. |
| W16 | 8 | G2 | P2.1, P2.5, P2.6 | 3 |  |
| W17 | 8 | G2 | P2.2, P2.3, P2.4 | 3 | All stacked on P2.1. |
|  |  |  | **Gate G2** |  | Target 36 of 40. Qdrant decision (Q-21). Replanning. |
| W18 | 9 | G3 | P3.4, P3.1, P3.3 | 3 | P3.3 only after the decision Q-20; otherwise the slot stays free. P3.1 runs its restore check once P3.4 is `ai-approved`. |
| W19 | 9 | G3 | P3.2, P3.5 | 2 | P3.2 after P3.1. P3.5 only if the decision at gate G2 asks for it. |
|  |  |  | **Gate G3** |  | Deployment acceptance on the cluster is outside the loop. |

Notes:

- **Difference to section 9 of the spec:** P0.1 and P0.5 run in the B2 waves, because they belong to batch B2 and K.15 belongs to G0 (C-07). P0.7 moves behind K.15.
- **Free slots.** In waves W4 to W6 only one builder has work. P0.7 and P2.5 are the only tickets whose dependencies are met that early. They stay in their batches, because their PRs would otherwise wait through several batches and age. The orchestrator may pull one forward if it accepts the rebase work.
- **Two parents on different unmerged branches:** K.5 (K.3 and K.4) and P1.5 (P1.2 and P1.4). Each starts after the sub-batch with its parents is merged, or on a branch where the orchestrator has rebased one parent onto the other. K.15 has six parents and starts only after batch B2 is merged.
- **Rebase rule:** whoever is first in the stack wins; the second rebases and reruns the tests. A failed rebase is not an iteration.

## 5. Sprint assignment

A sprint here is a unit of work that ends with a batch approval. It has no calendar length.

| Sprint | Theme | Tickets | Ends with | Exit criteria |
| --- | --- | --- | --- | --- |
| 1 | Planning and calibration | planning; P0.8, P0.6, K.1 (each built twice) | B1a | Planning PR merged. Six calibration runs reviewed. Calibration passed. Builder default decided. B-old recorded or scheduled. |
| 2 | Port gate, storage, embeddings | K.2, K.3, K.4 | B1b | Spike report accepted. Contract test and port gates of K.3 and K.4 green. Parity against B-old measured. |
| 3 | Core, auth, REST | K.5, K.6, K.7 | GS-a | Tier 1 runs through REST. Regression set has its first members. |
| 4 | Processor, MCP, sessions, setup | K.8, K.9, K.10, K.11 | GS-b, gate GS | Gate GS conditions of section 10 of the spec. Replanning. |
| 5 | Clients, migration, queue, vault ingest | K.12, K.13, K.14, P0.1, P0.5 | B2 | All client packages run against the new API. Jobs survive a restart. |
| 6 | Switch-over and end of P0 | K.15, P0.2, P0.4, P0.7 | gate G0 | Gate G0 conditions. B-new recorded. Replanning. |
| 7 | Enrichment | P1.1, P1.3, P1.2, P1.4, P1.6, P1.5 | G1-a, G1-b, gate G1 | Gate G1 conditions. Replanning. |
| 8 | Recall | P2.1, P2.5, P2.6, P2.2, P2.3, P2.4 | gate G2 | Gate G2 conditions. Qdrant decision. Replanning. |
| 9 | Operations | P3.4, P3.1, P3.3, P3.2, P3.5 (conditional) | gate G3 | Gate G3 conditions. |

### 5.1 Sprint 1 in detail

Sprint 1 covers this planning run and the calibration A/B of P0.8, P0.6 and K.1 (sections 6.1 and 9 of the spec).

1. **Plan review.** The maintainer reviews this plan and merges the planning PR. Needed before any builder starts: Q-30. Needed before K.1 starts: Q-01. The rules C-04 and C-24 shape P0.8 and should be confirmed with the plan.
2. **Wave W1.** P0.6 and P0.8 are each built twice, once by composer-2.5 and once by grok-4.7, both in the standard variant, with the same brief, the same starting state (`main` after the planning PR is merged) and the same iteration limit (12). Each run is its own cloud agent on its own branch `loop/<ticket>-<model>`. Three builders run at once (C-30).
3. **Review in shadow mode.** Both runs of a ticket are reviewed by the same reviewer (grok-4.7, fresh session), blind to the builder model as far as the code allows: the orchestrator hands over the diff, not the branch name. `loop:ci` does not exist yet, so builders run the existing checks by hand and report each one (section 4 of the spec).
4. **Choice.** The maintainer reads both solutions of P0.6 and of P0.8 in full and chooses one of each.
5. **Wave W2.** K.1 is built twice from the chosen P0.6 state. The orchestrator may already run the chosen P0.8 `loop:ci` against both K.1 branches; that is its first real use.
6. **Calibration result.** The digest of B1a carries the table of section 6.1 of the spec: CI green on the first try, review rounds, reviewer findings by severity, benchmark delta, and resource use as tiebreaker. The maintainer applies the switch rule of section 6.2. The calibration passes if the maintainer finds no blocker that the reviewer missed; otherwise the reviewer package is revised and tried on another PR.
7. **Approval B1a.** The three chosen PRs are merged in the order P0.8, P0.6, K.1. The other three branches stay unmerged for inspection.
8. **B-old.** The real baseline run needs the corpus, a v1.3.2 stack started from the tag, and an embedding endpoint (Q-06, Q-07). The planning environment has no container runtime, so this run is expected outside the loop. Its numbers reach `main` through a baseline-only PR (Q-27). K.3 cannot pass its parity gate without B-old.

### 5.2 Gates and replanning

Every gate and sub-batch is a batch approval point with a digest (`loop/review/DIGEST-TEMPLATE.md`). At the gates GS, G0, G1, G2 and G3 the planner updates this plan and the briefs of the next phase: measured baselines, decisions taken, split candidates, new risks. Replanning starts only after the approval.

## 6. Per-ticket test plan

Every ticket writes its acceptance tests first and commits them as `test(<id>): ...` before any implementation. The table lists the new test files (short names without `tests/` and `.test.ts`), the ported files, and the checks whose applicability differs between tickets. The checks `build-typecheck-lint`, `unit`, `tests-first`, `authorship`, `secrets`, `scope`, `pr-body` and `verdict` apply to every ticket. Details, fixtures and amendments are in each brief, sections 5 to 8.

| Ticket | Tests to write first | Ported test files | `port-gate` | `regression` | `bench-t1` and threshold | `deps` | `container` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P0.8 | `loop/authorship`, `loop/ci`, `loop/verdict`, `loop/digest` | none | na (not built yet) | na (starts with K.5) | na | only if a dependency is added | no |
| P0.6 | `benchmark/score`, `benchmark/compare`, `benchmark/determinism`, `benchmark/no-leak`, `benchmark/adapters` | none | na (not built yet) | na (starts with K.5) | self-test only: two identical mini runs on the synthetic fixture | only if a dependency is added | no |
| K.1 | `shell/config`, `shell/bootstrap`, `shell/health`, `repo/root-scripts`, `repo/compose` | none | na (not built yet) | na (starts with K.5) | na | yes (new package) | yes |
| K.2 | `port/guard`, `port/gate` | none | self-test (the gate and guard tests of this ticket) | na (starts with K.5) | na | no | no |
| K.3 | `core/vector-store.contract` | 6 files, 30 tests: `core/connection-manager`, `core/semantic-search`, `core/hybrid-search`, `core/hybrid-retrieval`, `core/sparse-text`, `core/temporal-read-path` | yes: module K.3, 6 files, 30 tests | na (starts with K.5) | threshold: parity against B-old through the `core` adapter | yes (embedded engine; license and install scripts checked) | only if the Dockerfile changes |
| K.4 | `core/embedding-local`, `shell/dimension-probe` | 1 file, 6 tests: `core/embedding-service` | yes: module K.4, 1 file, 6 tests | na (starts with K.5) | threshold: tier 1 not below B-old minus 1, through the `core` adapter | yes | yes (Dockerfile changes) |
| K.5 | `core/embedding-paths`, `core/decay` | 7 files, 38 tests: `core/memory-types`, `core/env-config`, `core/context-expansion`, `core/decay-persistence`, `core/intelligence-service`, `core/llm-service`, `core/rerank-service` | yes: module K.5, 7 files, 38 tests | yes (first members: `embedding-paths`, `decay`) | threshold: tier 1 not below B-old minus 1, through the `core` adapter | no | no |
| K.6 | `api/namespace-limit`, `api/cors`, `api/health-privacy` | 6 files, 63 tests: `api/auth-middleware`, `api/auth-routes`, `api/token-service`, `api/license`, `api/tier-rate-limit`, `api/security` | yes: module K.6, 6 files, 63 tests | yes (adds `namespace-limit`) | neutral: hits identical to the base state of the branch | yes if middleware packages are added | no |
| K.7 | `api/pmf-namespace`, `repo/loc`, `api/namespace-isolation`; extends `api/namespace-limit` | 5 files, 42 tests: `api/api-integration`, `api/pmf-import-export`, `api/v101-fixes`, `api/v11-features`, `api/v111-fixes` | yes: module K.7, 5 files, 42 tests | yes (adds `tests/api/namespace-isolation`) | threshold: tier 1 through the `shell` adapter not below B-old minus 1 | yes (HTTP and OpenAPI packages) | no |
| K.8 | `api/processor-idempotent` | 3 files, 16 tests: `api/ingest-route`, `api/knowledge-upload`, `api/webhooks` | yes: module K.8, 3 files, 16 tests | yes | neutral: hits identical to the base state of the branch | yes if upload or parser packages are added | no |
| K.9 | `mcp/embedding-on`, `mcp/namespace-isolation`, `mcp/scopes`, `mcp/errors`, `mcp/readme-snippet`, `mcp/audit`; extends `api/namespace-limit` | 1 file, 4 tests: `mcp/tool-handler` | yes: module K.9, 1 file, 4 tests | yes (adds `embedding-on`, `namespace-isolation`) | threshold: tier 1 through the `mcp` adapter not below the REST value of K.7 minus 1 | yes (MCP SDK) | no |
| K.10 | `mcp/session-context`, `mcp/session-persistence` | none | yes: module K.10, new tests only | yes (adds `session-context`) | neutral: hits identical to the base state of the branch | no | no |
| K.11 | `docs/quickstart-smoke`, `repo/names` | 1 file, 3 tests: `api/setup-flow` | yes: module K.11, 1 file, 3 tests | yes | neutral: hits identical to the base state of the branch | no | yes |
| K.12 | `web/smoke` | 1 file, 13 tests: `e2e/web-proxy` | yes: module K.12, 1 file, 13 tests | yes | neutral: hits identical to the base state of the branch | yes if the shell gains the web runtime as a dependency | yes (Dockerfile changes) |
| K.13 | `repo/versions` | 7 files, 42 tests: `cli/e2e-cli-flow`, `cli/http-client`, `cli/profile-store`, `sdk/sdk-js`, `adapters/langgraph-store`, `adapters/vercel-ai`, `hook/claude-code-hook` | yes: module K.13, 7 files, 42 tests | yes | neutral: hits identical to the base state of the branch | only if a dependency changes | no |
| K.14 | `migration/legacy-fixture` | 2 files, 8 tests: `api/migration`, `cli/migrations` | yes: module K.14, 2 files, 8 tests | yes | threshold: identical hits after migration and after direct import | no | no |
| P0.1 | `core/job-queue`, `api/ingest-durability` | none | guard on the touched ported file `tests/api/ingest-route.test.ts` | yes | neutral: tier 1 identical to the baseline (0 hits lost) | no | no |
| P0.5 | `api/chunking`, `api/documents`, `cli/sync`; extends `api/namespace-isolation` | none | na unless a ported test file is touched | yes | threshold: record the provisional baseline P0, at least 30 of 40 | no | no |
| K.15 | `repo/cleanup`; extends `repo/names` | none | yes: `--all`, 40 of 40 files ported or knowingly deviating | yes | threshold: tier 1 against B-old, total at least B-old minus 1 | yes (absolute from this ticket on) | yes |
| P0.2 | `worker/drain`, `api/no-duplicate-processor` | none | na unless a ported test file is touched | yes | neutral: tier 1 unchanged | no | yes (Compose changes) |
| P0.4 | `core/enrichment-schema`, `core/enrichment-versions`, `api/pmf-v12` | none | guard on touched ported files (PMF tests of module K.7) | yes | neutral: tier 1 unchanged | no | no |
| P0.7 | `repo/notice` | none | na unless a ported test file is touched | yes | neutral: tier 1 unchanged | no | yes (Dockerfile changes) |
| P1.1 | `core/enrichment-runner`, `core/llm-profiles` | none | guard on the touched ported file `tests/core/llm-service.test.ts` | yes | neutral: tier 1 unchanged | no | no |
| P1.3 | `core/event-time`, `api/write-latency`, `core/temporal-parse` | none | guard on the touched ported file `tests/core/sparse-text.test.ts` | yes | threshold: T type stays 10 of 10 | no | no |
| P1.2 | `core/normalize-name`, `core/entity-resolver`, `api/entities`, `core/entity-step`; extends `api/namespace-isolation` | none | na unless a ported test file is touched | yes | threshold: enriched benchmark must not regress; gold set precision at least 95 percent, recall at least 80 percent | no | no |
| P1.4 | `core/facts-step`; extends `api/ingest-route` | none | guard on the touched ported file `tests/api/ingest-route.test.ts` | yes | threshold: no drop in tier 1 | no | no |
| P1.6 | `worker/window`, `cli/enrich` | none | na unless a ported test file is touched | yes | neutral: tier 1 unchanged | no | no |
| P1.5 | `core/observations`, `api/observations-asof`; extends `api/namespace-isolation` | none | na unless a ported test file is touched | yes | threshold: no drop in tier 1 | no | no |
| P2.1 | `core/recall-fallback`, `core/recall-fusion` | none | guard on touched ported files (search tests of modules K.3 and K.9) | yes | threshold: tier 1 at least baseline; with enrichment at least 35 of 40 | no | no |
| P2.5 | extends `core/sparse-text` | none | guard on the touched ported file `tests/core/sparse-text.test.ts`; `tests/core/hybrid-retrieval.test.ts` stays green | yes | threshold: F type at least 10 of 11, P type at least 8 of 10, p95 latency unchanged | no | no |
| P2.6 | extends `core/rerank-service` | none | guard on the touched ported file `tests/core/rerank-service.test.ts` | yes | threshold: rerank on gives at least plus 1 hit in the full benchmark at no more than plus 300 ms p95, otherwise the default stays off | no | yes (Compose changes) |
| P2.2 | `core/entity-leg` | none | na unless a ported test file is touched | yes | threshold: Z type at least 8 of 9, total at least 35 of 40 (7 of 9 is enough for the PR under the condition in the ticket) | no | no |
| P2.3 | `core/time-leg`; extends `core/temporal-parse` | none | guard on the touched ported file `tests/core/sparse-text.test.ts` | yes | threshold: T type stays 10 of 10; no drop in the LongMemEval subset | no | no |
| P2.4 | `core/observation-leg`, `mcp/recall-include`; extends `mcp/namespace-isolation` | none | guard on the touched ported file `tests/mcp/tool-handler.test.ts` | yes | threshold: no drop in tier 1; LongMemEval targets are proven at gate G2 | no | no |
| P3.1 | `deploy/helm-render` | none | na unless a ported test file is touched | yes | threshold: after restore on kind, tier 1 returns the same hits as before the backup | no | yes |
| P3.2 | `api/metrics` | none | na unless a ported test file is touched | yes | neutral: tier 1 unchanged | only if a metrics package is added | no |
| P3.3 | extends `api/license`, `api/namespace-limit` | none | guard on the touched ported file `tests/api/license.test.ts` | yes | neutral: tier 1 unchanged | no | no |
| P3.4 | `cli/admin-reembed`, `cli/admin-backup-restore` | none | na unless a ported test file is touched | yes | threshold: tier 1 after restore gives identical hits | no | no |
| P3.5 | extends `core/vector-store.contract` | none | na unless a ported test file is touched | yes | threshold: Qdrant stays only with at least 2 more hits or at least 5 percent better p95 at gate G2 | yes if the adapter is built | no |

Regression set (never weakened, run for every ticket from K.5 on): `tests/core/embedding-paths.test.ts`, `tests/core/decay.test.ts`, `tests/api/namespace-limit.test.ts`, `tests/api/namespace-isolation.test.ts`, `tests/mcp/embedding-on.test.ts`, `tests/mcp/namespace-isolation.test.ts`, `tests/mcp/session-context.test.ts`. A file that does not exist yet is reported as `na (not built yet)`.

Benchmark targets by phase: K tickets compare tier 1 with `b-old-mini.json` (total at least B-old minus 1, no question type loses more than 1 hit). Adapter: `core` for K.3 to K.6, `shell` from K.7, `mcp` for K.9. Neutral tickets must return hits identical to the base state of their branch. Where the corpus is not available the check is `na (corpus not available)` and the verdict item stays `unverified` until a result is attached (RM-3).

## 7. Port manifest draft

### 7.1 Mapping of the 40 test files

Checked against the files on `main`: `tests/` holds exactly 40 `*.test.ts` files with 265 tests. The count matches the spec. Each file is mapped to exactly one ticket, as in section 2.3 of the spec. "Subject under test" was verified from the imports of each file.

| No | Test file (under `tests/`) | Ticket | Tests | `expect(` calls | Needs a live stack on `main` | Subject under test | Note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `core/connection-manager.test.ts` | K.3 | 7 | 15 | no | core `lib/connection-manager.ts` (ConnectionManager, ConnectionState) |  |
| 2 | `core/semantic-search.test.ts` | K.3 | 2 | 3 | SurrealDB and Qdrant | core `MemoryService.searchByText` | Needs MemoryService on the new store (C-08). |
| 3 | `core/hybrid-search.test.ts` | K.3 | 1 | 2 | SurrealDB and Qdrant | core `MemoryService.hybridSearch` | Reads `QDRANT_VECTOR_SIZE` for a dummy vector; setup change only. |
| 4 | `core/hybrid-retrieval.test.ts` | K.3 | 4 | 16 | SurrealDB and Qdrant | core `MemoryService` hybrid mode, `migrateToHybrid` | Uses `QdrantClient` directly; suite "hybrid migration" has no counterpart without Qdrant (KD-2, C-09). |
| 5 | `core/sparse-text.test.ts` | K.3 | 10 | 22 | no | core `lib/sparse-text.ts` and `lib/temporal-parse.ts` (`parseTemporalQuery`) | Also pins `parseTemporalQuery` (`createdAfter`, `cleaned`); see C-22. |
| 6 | `core/temporal-read-path.test.ts` | K.3 | 6 | 18 | SurrealDB and Qdrant | core `MemoryService` (asOf, invalidatedAt, supersedes) | Needs MemoryService on the new store (C-08). |
| 7 | `core/embedding-service.test.ts` | K.4 | 6 | 8 | no | core `services/embedding-service.ts` (base URL, probe) | Asserts `OPENAI_API_KEY` fallback and probe states `disabled`, `ok`, `unreachable` (C-15). |
| 8 | `core/memory-types.test.ts` | K.5 | 4 | 17 | no | core `types/memory.ts` enums |  |
| 9 | `core/env-config.test.ts` | K.5 | 7 | 16 | no | core `lib/env-config.ts` (`resolveSurrealConfig`, `resolveQdrantConfig`) | Subject is removed by design; keep green in K.5, retire in K.15 (KD-3, C-09). |
| 10 | `core/context-expansion.test.ts` | K.5 | 3 | 10 | SurrealDB and Qdrant | core `MemoryService.searchByText` (expandTurns, resolveToCurrent, temporalReference) | Uses `QdrantClient` for cleanup only; setup change. |
| 11 | `core/decay-persistence.test.ts` | K.5 | 1 | 7 | SurrealDB and Qdrant | core `MemoryService.updateMemory` (effectiveSalience) |  |
| 12 | `core/intelligence-service.test.ts` | K.5 | 9 | 35 | SurrealDB and Qdrant | core `services/intelligence-service.ts` | 7 unit tests run anywhere, 2 need a live store. |
| 13 | `core/llm-service.test.ts` | K.5 | 10 | 20 | no | core `services/llm-service.ts` | Asserts `OPENAI_*` fallbacks for `LLM_*` (C-15). |
| 14 | `core/rerank-service.test.ts` | K.5 | 4 | 6 | no | core `services/rerank-service.ts` | Reads `RERANK_URL` (C-15). Extended by P2.6. |
| 15 | `api/auth-middleware.test.ts` | K.6 | 11 | 19 | no | api `middleware/auth.ts` (Express middleware signature) | Express-typed (C-01). Reads `TRUST_PROXY`. |
| 16 | `api/auth-routes.test.ts` | K.6 | 6 | 15 | no | api `routes/auth.ts`, `routes/tokens.ts` | Uses `buildTestApp` with Express installers (C-01). |
| 17 | `api/token-service.test.ts` | K.6 | 26 | 54 | no | api `services/token-service.ts` | Includes `migrateFromApiKeys` and the bootstrap flow (C-11). |
| 18 | `api/license.test.ts` | K.6 | 9 | 24 | no | api `services/license.ts` | No assertion on the value 1 exists in this file (C-10). Extended by P3.3. |
| 19 | `api/tier-rate-limit.test.ts` | K.6 | 5 | 15 | no | api `middleware/auth.ts` (`tierRateLimit`) | Builds an Express app inline (C-01). Reads `API_RATE_LIMIT`. |
| 20 | `api/security.test.ts` | K.6 | 6 | 12 | no | api `routes/setup.ts`, `routes/auth.ts`, `routes/tokens.ts`, token service | Needs the setup route already in K.6 (C-11). |
| 21 | `api/api-integration.test.ts` | K.7 | 21 | 52 | legacy REST API | api REST surface (health, stats, memories, relations, export, namespaces, dedup, embeddings) | Fails without a running API. Asserts `/health` stats (C-13), PMF version 1.1 (C-22), four fixed namespaces (C-14). |
| 22 | `api/pmf-import-export.test.ts` | K.7 | 4 | 6 | no | none (inline `detectFormat` helper mirroring the web settings page) | Self-contained; imports no product code. Port is a no-op. |
| 23 | `api/v101-fixes.test.ts` | K.7 | 8 | 15 | legacy REST API | api REST (validation, relations, pagination, PMF round trip) |  |
| 24 | `api/v11-features.test.ts` | K.7 | 5 | 17 | legacy REST API | api REST (binary and encrypted PMF, differential export, `same_as`, `/processor/run`) | Needs `POST /processor/run` in K.7 (C-12). |
| 25 | `api/v111-fixes.test.ts` | K.7 | 4 | 10 | legacy REST API | api REST (scope enforcement, PMF hash binding, importedIds) |  |
| 26 | `api/ingest-route.test.ts` | K.8 | 8 | 17 | no | api `routes/ingest.ts` (`installIngestRoutes`, `clearIngestJobs`) | Express installer (C-01). Extended by P1.4; `clearIngestJobs` must survive P0.1. |
| 27 | `api/knowledge-upload.test.ts` | K.8 | 3 | 4 | no | api `lib/validation.ts` (`checkBodySize`) | Express middleware signature (C-01). Legacy `lib/` has no path mapping (C-12). |
| 28 | `api/webhooks.test.ts` | K.8 | 5 | 19 | no | api `services/webhooks.ts` | Uses `tests/helpers/fake-surreal.ts`. |
| 29 | `mcp/tool-handler.test.ts` | K.9 | 4 | 10 | SurrealDB and Qdrant | mcp-server `tools.ts` (`ToolHandler`) | Embeddings switched on: `reEmbedded` expectation flips (KD-1). |
| 30 | `api/setup-flow.test.ts` | K.11 | 3 | 6 | no | api `routes/setup.ts` (`POST /setup/exchange`) | Route is first needed in K.6 (C-11). |
| 31 | `e2e/web-proxy.test.ts` | K.12 | 13 | 12 | web UI and API | web `/api/v1/*` proxy route and page routes | Passes vacuously when the web server is unreachable (C-04). Path collision with API root paths (C-17). |
| 32 | `cli/e2e-cli-flow.test.ts` | K.13 | 5 | 14 | no | cli binary (`packages/cli/dist/index.js`) against api setup, auth and token routes | Express installers (C-01); needs the setup route (C-11). |
| 33 | `cli/http-client.test.ts` | K.13 | 5 | 7 | no | cli `client/http.ts` |  |
| 34 | `cli/profile-store.test.ts` | K.13 | 6 | 11 | no | cli `config/profile-store.ts` |  |
| 35 | `sdk/sdk-js.test.ts` | K.13 | 4 | 10 | legacy REST API | sdk-js built client (`packages/sdk-js/dist`) against the REST API |  |
| 36 | `adapters/langgraph-store.test.ts` | K.13 | 9 | 38 | no | `packages/langgraph/src/index.ts` | Package path differs from the spec (C-02). |
| 37 | `adapters/vercel-ai.test.ts` | K.13 | 9 | 18 | no | `packages/vercel-ai/src/index.ts` | Package path differs from the spec (C-02). |
| 38 | `hook/claude-code-hook.test.ts` | K.13 | 4 | 14 | no | `packages/claude-code-hook/src/index.ts` | Package path differs from the spec (C-02). |
| 39 | `api/migration.test.ts` | K.14 | 2 | 3 | no | api `routes/admin.ts` (`POST /admin/migrate`, legacy API keys to tokens) | Subject is not the v1.3.2 to v2 migration (C-11). |
| 40 | `cli/migrations.test.ts` | K.14 | 6 | 21 | no | cli `lib/migrations.ts` (importers for third-party memory tools) | Subject is not the v1.3.2 to v2 migration (C-11). |

Sums per ticket:

| Ticket | Files | Tests |
| --- | --- | --- |
| K.3 | 6 | 30 |
| K.4 | 1 | 6 |
| K.5 | 7 | 38 |
| K.6 | 6 | 63 |
| K.7 | 5 | 42 |
| K.8 | 3 | 16 |
| K.9 | 1 | 4 |
| K.11 | 1 | 3 |
| K.12 | 1 | 13 |
| K.13 | 7 | 42 |
| K.14 | 2 | 8 |
| **Sum** | **40** | **265** |

K.1, K.2, K.10 and K.15 have no ported file and add their own tests. K.2 turns this draft into `tests/port/manifest.json`.

### 7.2 Files that need a live stack on `main`

Run on `main` with no stack and `CI_SKIP_LIVE=1`: 200 tests pass, 44 are skipped, and `api/api-integration` fails (15 failed, 6 not run). The 13 tests of `e2e/web-proxy` are among the 200 but return before their first assertion. Without `CI_SKIP_LIVE` the store-bound core suites fail instead of skipping.

The 14 stack-bound files hold 85 tests. 78 of them need the stack; the other 7 are unit tests in `core/intelligence-service` that run anywhere.

- `tests/core/semantic-search.test.ts`
- `tests/core/hybrid-search.test.ts`
- `tests/core/hybrid-retrieval.test.ts`
- `tests/core/temporal-read-path.test.ts`
- `tests/core/context-expansion.test.ts`
- `tests/core/decay-persistence.test.ts`
- `tests/core/intelligence-service.test.ts`
- `tests/api/api-integration.test.ts`
- `tests/api/v101-fixes.test.ts`
- `tests/api/v11-features.test.ts`
- `tests/api/v111-fixes.test.ts`
- `tests/mcp/tool-handler.test.ts`
- `tests/e2e/web-proxy.test.ts`
- `tests/sdk/sdk-js.test.ts`

Until one of these files is ported, the `unit` check reports it as `na (legacy stack not available)` when no stack answers (C-04). After its port it must execute every test.

### 7.3 Proposed known deviations

Changes to `knownDeviations` are never part of a batch; each entry needs the maintainer's approval (Q-04).

| Id | File | Ticket | Deviation | Origin |
| --- | --- | --- | --- | --- |
| KD-1 | `mcp/tool-handler.test.ts` | K.9 | Embeddings are switched on. The setup line that deletes `OPENAI_API_KEY` goes away and the expectation `reEmbedded` changes from `false` to `true`. | Named by the spec (section 2.2 rule 3). |
| KD-2 | `core/hybrid-retrieval.test.ts` | K.3 | The suite "hybrid migration (integration)" (1 test, 8 `expect` calls) upgrades a Qdrant collection that has no sparse vectors. Without Qdrant there is nothing to upgrade. Proposal: retire this suite; `migrateToHybrid()` stays as a no-op that reports `alreadyHybrid: true`; the other 3 tests of the file stay unchanged. | New, found by reading the file. |
| KD-3 | `core/env-config.test.ts` | K.15 | All 7 tests pin the resolution of `SURREALDB_*` and `QDRANT_*` variables, which the new configuration replaces. Proposal: K.5 leaves `env-config.ts` and its test untouched and green; K.15 retires both. Counterpart: `tests/shell/config.test.ts` (K.1). | New, follows from K.5 "replaced by packages/shell/src/config.ts". |

The deviation the spec names for `api/license.test.ts` is not needed: the file has no assertion on the value 1 (C-10).

Known gap, listed in the manifest from K.2 on: ingest jobs are held in memory until P0.1 (named by the spec in K.8).

### 7.4 Support files under `tests/`

`tests/` holds 44 files: the 40 test files and these 4, which the manifest lists in a separate block (C-32).

| File | Owner | Role today |
| --- | --- | --- |
| `tests/vitest.config.ts` | K.1 adapts (alias, includes); K.15 finalizes | Aliases `@memory-stack/core` to `packages/core/dist/index.js`; `fileParallelism: false`. |
| `tests/globalSetup.ts` | K.2 replaces its role with `tests/helpers/shell-server.ts`; K.15 removes | Creates an admin token through the legacy `TokenService` when a live API answers. |
| `tests/helpers/test-server.ts` | K.2 adds `shell-server.ts` next to it; K.6 adapts; K.15 removes | `buildTestApp` and `jsonRequest`, Express-typed. |
| `tests/helpers/fake-surreal.ts` | stays (K.6, K.8 keep using it) | In-memory fake used by token, security and webhook tests. |

### 7.5 Optional remap

`api/migration` tests the admin route that K.7 ports, and `cli/migrations` tests CLI code that K.13 covers. Neither tests the v1.3.2 to v2 migration of K.14. The draft keeps the spec's mapping, because both files turn green in K.14 as well. Moving them (K.7 would have 6 files, K.13 would have 8, K.14 none) is offered as Q-29.

## 8. Risks

### 8.1 Technical

| Id | Risk | Mitigation |
| --- | --- | --- |
| RT-1 | Embedded SurrealDB (`@surrealdb/node`, surrealkv) with HNSW and BM25 may be unstable, slow, or unavailable for one architecture; restart must bring the index back. | K.3 starts with a spike of at most 3 iterations and a written report. The `VectorStore` contract test pins behaviour. The fallback (second service) is a maintainer decision (Q-09). |
| RT-2 | K.3 is larger than listed: it also moves the storage calls of the 1,393-line `memory-service.ts` (C-08). | claude-fable-5-2 builds it from the start (L). Two checkpoints inside the ticket: spike report, then contract test green before the service is touched. Replanning splits K.3 into K.3a and K.3b if half the iteration limit passes without a green contract test. |
| RT-3 | In-process ONNX embeddings bring native dependencies with install scripts (`onnxruntime-node`), need glibc, enlarge the image and may miss the throughput target of 20 chunks per second. | K.1 uses a Debian slim base image, not Alpine. The K.4 brief lists the allowed install scripts for the `deps` check. Throughput is measured in the first K.4 iteration. |
| RT-4 | A separate worker process cannot open the embedded database (C-33). | Worker as API client (Q-31). The K.3 spike report states the single-process limit explicitly. |
| RT-5 | Serving the Next.js UI from the shell process: dynamic routes, path collisions with the API (C-17), build time and image size. | Decision Q-24 before K.12 starts. K.12 measures image size and cold start in its first iteration. |
| RT-6 | The test-diff guard may reject legitimate ports: several legacy tests build `MemoryService` with a Qdrant configuration inline, so a setup change sits inside the test file body. | K.2 compares assertions, test names and counts, not setup blocks. Inline setup moves into boot helpers. Every exit 30 is escalated, never worked around. |
| RT-7 | Flaky tests: the suite shares state today (`fileParallelism: false`), and the `unit` check runs everything twice. | One throwaway data directory per test file from K.2 on. A flaky test is a blocker and is stabilized, not weakened (section 5.1 rule 3). |
| RT-8 | Agents may lack the permission to push workflow files, and the agent environment has no container runtime. | Q-23 and Q-26. Affected checks report `na` with a reason instead of `pass`. |
| RT-9 | Migration from v1.3.2 (K.14) can lose data; a legacy SurrealDB directory cannot be read without a matching server. | PMF is the supported path, with a count check and an idempotent rerun. The trial run on a real instance is read-only and done by the maintainer. |
| RT-10 | Secrets on first start: the admin token appears once in the start log and lives in `/data/admin-token`. | K.1 tests file mode 0600 and that `/health` never returns it. R2 reviews K.1, K.6, K.10 and K.11. |
| RT-11 | The cloud agent environment used for this planning run installs a managed git hook that appends a `Co-authored-by` trailer for the invoking user to every commit. Section 3.4 of the spec forbids such lines, and the `authorship` check turns red on them. | Every agent runs the authorship command of section 3.4 before each push and rewrites its own unpushed commits if a trailer is present. The planner did this for the planning PR. The maintainer switches the trailer off for loop runs if the platform allows (Q-33). |

### 8.2 Measurement

| Id | Risk | Mitigation |
| --- | --- | --- |
| RM-1 | B-old does not exist yet. It needs the corpus outside the repository, a running v1.3.2 stack and embeddings. Below 30 of 40 the plan stops. | P0.6 is first on the critical path. If the agent environment cannot run it, the baseline is produced outside the loop and committed as numbers only. |
| RM-2 | B-old and the new stack may use different embedding models, so the parity gate would compare models instead of storage. | Q-07: same model for both, or a second B-old after the K.4 choice. |
| RM-3 | In agent environments tier 1 is `na (corpus not available)`. A parity gate could then pass without a measurement. | A verdict may not mark the benchmark `pass` without a result file. The orchestrator runs tier 1 where the corpus exists and attaches the result (ids and numbers) before `ai-approved`. Otherwise the check is `unverified`, which prevents `approve`. |
| RM-4 | Small samples: 40 questions, a tolerance of 1 hit, about 6 points of noise on the LongMemEval subset and about 9 points on the preference category. | Quality decisions only at tier 2 (section 7.1). The subset is a smoke test. A hold-out is proposed (Q-22). |
| RM-5 | Overfitting to 40 questions. | Rules of section 7.5: the agent sees ids and types only, no branching on ids, fusion weights from a grid of at most 12 per question type; the reviewer greps the diff. |
| RM-6 | Latency thresholds (p95 under 150 ms at 5,000 entries, plus 30 percent, plus 20 ms) vary with the machine. | Compare inside one run on one machine where possible. Absolute thresholds are measured on a fixed runner and reported with machine details; CI reports them `na` rather than flaky. |
| RM-7 | Tests that pass without running (C-04) would make a port look finished. | The port gate checks executed test counts per file against the manifest (265 in total). |
| RM-8 | The calibration has only three tickets, and the reviewer model (grok-4.7) is also one of the two builder models. | The maintainer reads all six solutions. The switch rule needs agreement on four metrics; a mixed result is decided by the maintainer. |

### 8.3 Dependency

| Id | Risk | Mitigation |
| --- | --- | --- |
| RD-1 | The path P0.6, K.1, K.2, K.3, K.5, K.6, K.7 is serial. Until K.7 at most one or two builders have work, and every delay moves all later tickets. | Priority for the critical path. Sub-batches shorten waiting for approval. P0.8 and K.4 fill free slots. |
| RD-2 | Maintainer decisions block tickets: Q-01 (K.1), Q-02 and KD-2 (K.3), Q-05 (K.6), Q-24 (K.12), Q-31 (P0.2), Q-20 (P3.3). | All are listed in the PR description with a proposed answer, ordered by the first ticket they block. |
| RD-3 | Outside inputs: corpus and questions, LongMemEval data, model weights, a GPU endpoint (P1.6), the gold set (P1.2), the Kubernetes cluster (P3.1). | Each brief names its outside work. Tests use synthetic fixtures and fake endpoints, so a PR never waits for an outside input; only gate measurements do. |
| RD-4 | Stacked PRs wait for batch approval and age; tickets with two parents need a rebase. | Sub-batches (C-06). Whoever is first in the stack wins, the second rebases; a failed rebase is not an iteration (section 9). |
| RD-5 | Open dependency update branches change the lockfile while builders work. | The maintainer merges or pauses them before each sub-batch starts. The `deps` check compares against the base ref (C-24). |
| RD-6 | Versions move under the plan: `surrealdb` 2.0.3 against the embedded engine, the MCP SDK for Streamable HTTP, Next.js 16. | K.3 and K.9 pin exact versions in their first iteration and record them in the PR. New dependencies go through the `deps` check. |
| RD-7 | Builders need the briefs and the reviewer package on `main`. | The planning PR is merged before Sprint 1 building starts (Q-30). |

## 9. Open questions for the maintainer

"Blocks" names the ticket that must not start without an answer. "Answered: with the plan" means merging the planning PR accepts the proposed answer. "Answered: explicit" means the question needs an answer by name, because the spec reserves it for a separate approval or because it is a product decision. The column "Decision" is filled in by the planner when the maintainer has answered.

| Id | Question | Proposed answer | Blocks | Source | Answered | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| Q-01 | Which HTTP framework does the shell use (C-01)? | Express, because the legacy code and nine ported test files are Express. | K.1 | new | with the plan | open |
| Q-02 | How is the legacy code handled while `packages/core` is ported in place (C-03)? | B-old comes from tag `v1.3.2`; `packages/api` and `packages/mcp-server` stay as unchanged reading reference and leave the root build in K.3. | K.3 | new | with the plan | open |
| Q-03 | Are the sub-batches B1a, B1b, GS-a, GS-b, G1-a and G1-b accepted as approval points (C-06)? | Yes. They keep the stack depth at 3 or below and place the first approval on the calibration read. | - | new | with the plan | open |
| Q-04 | Are the known deviations KD-1, KD-2 and KD-3 approved (C-09)? | Yes, each as described in section 7.3 of the plan. | K.3 (KD-2), K.9 (KD-1), K.15 (KD-3) | spec 2.2 rule 3 | explicit | open |
| Q-05 | Which namespace limit applies without a license key until P3.3, and does the tier name `unregistered` stay (C-10)? | Limit 3. The tier name stays in API responses so that clients do not break. | K.6 | spec K.6 | with the plan | open |
| Q-06 | Which reader and judge models are pinned for LongMemEval, and is the first paid baseline run approved? | Pin the pair of the most recent committed substrate result under `scripts/benchmark/longmemeval/`, by snapshot id, supplied through `LME_READER` and `LME_JUDGE`. The paid run is approved separately. | P0.6 (real run only) | spec P0.6 | explicit | open |
| Q-07 | With which embedding model is B-old measured? | With the model K.4 will ship, served to the legacy stack through an OpenAI-compatible local endpoint, so that the parity gate measures the storage change and not a model change. If that is not possible before K.4, measure B-old with the legacy local profile and repeat it once after the K.4 choice. | P0.6 (real run only) | new | with the plan | open |
| Q-08 | Does the package keep the working title `shell`? | Directory `packages/shell`, package name `@novacortex/shell`, private. | - | spec K.1 | with the plan | open |
| Q-09 | Embedded SurrealDB or a second service if the spike fails? | Embedded stays the target. The fallback is decided only on a failed spike and needs C-16 relaxed. | K.3 (only on failed spike) | spec K.3 | explicit | open |
| Q-10 | Which local embedding model becomes the default? | The builder measures at most three candidates on tier 1 and proposes one; start with `multilingual-e5-small`, then quantized `bge-m3`. The builder verifies the license before any download. | K.4 (final choice) | spec K.4 | explicit | open |
| Q-11 | Drop stdio for MCP or keep a deprecated adapter? | Keep the thin deprecated adapter (spec proposal). | - | spec K.9 | with the plan | open |
| Q-12 | Publish the packages or mark them "install from repository"? Drop the Perl page? | Mark them "install from repository" until a release is approved. Drop `docs/novacortex-docs/sdk/perl.md`. | K.11 | spec K.11 | with the plan | open |
| Q-13 | Is K.14 needed at all? | Yes, for the PMF path (export from v1.3.2, import into v2). Reading a legacy SurrealDB directly is optional and dropped if no installation needs it. | K.14 | spec K.14 | with the plan | open |
| Q-14 | Which sensitivity levels may leave the machine, and what applies to notes without a level? | Levels map to numbers: `oeffentlich` 0, `intern` 1, `mandant` 2, `privat` 3. Remote profiles get `maxSensitivity` 1. A note without a level counts as `privat` and stays local. | P0.5, P1.1 | spec P0.5, P1.1 | with the plan | open |
| Q-15 | Clean-room rule or copying with a header for third-party parts? | Clean-room (spec recommendation). The header convention applies only where the maintainer allows a copy. | P0.7 | spec P0.7 | explicit | open |
| Q-16 | Who reviews the entity gold set of 60 pairs, and when? | The maintainer, before P1.2 starts its vault measurement. The synthetic set in the repository is enough for the PR. | P1.2 (vault threshold only) | spec P1.2 | with the plan | open |
| Q-17 | Is the full enriched LongMemEval run booked, or does the subset stay? | Subset in PRs. The full run happens once at gate G2 with a separate approval. | - | spec P2.4 | with the plan | open |
| Q-18 | Which reranker model? | `bge-reranker-v2-m3` if its license check passes; decided after the P2.6 measurement. | P2.6 (default switch only) | spec P2.6 | explicit | open |
| Q-19 | StorageClass, publication path and timing of the deployment acceptance for the Helm chart? | Empty StorageClass (cluster default), chart pushed to OCI only with a release approval, acceptance after gate G3. | - | spec P3.1 | with the plan | open |
| Q-20 | Namespace limit option A (unlimited), B (for example 25) or C (3)? | C until there is a reason to change; then P3.3 is an ADR plus a constant. P3.3 does not start without the decision. | P3.3 | spec P3.3 | explicit | open |
| Q-21 | Keep Qdrant as an option after gate G2? | Only with a measured advantage as defined in P3.5 (spec proposal). | P3.5 | spec P3.5 | explicit | open |
| Q-22 | Is a hold-out of 10 questions created (section 7.5)? | Yes, outside the repository and before gate G1, so that no agent sees it before gate G2. | - | spec 7.5 | with the plan | open |
| Q-23 | May agents change workflow files, and when is `loop-ci.yml` activated? | Builders commit workflow changes only where the brief lists them. If the push is rejected for missing workflow permission, the builder attaches the patch to the PR and the maintainer applies it. Activation and required status checks follow after sub-batch B1a. | - | spec P0.8 | with the plan | open |
| Q-24 | Is the UI served under `/ui` or under `/` (C-17)? | `/ui`. `GET /` redirects there instead of to `/docs`; `/docs` stays reachable. | K.12 | new | with the plan | open |
| Q-25 | Are K.9 and P1.1 added to the security-relevant list? | Yes. K.9 implements token scopes and namespace isolation for MCP; P1.1 implements the gate that keeps sensitive notes away from remote endpoints. K.9 is already in R2 as an L ticket, P1.1 becomes the 14th R2 PR. | - | new | with the plan | open |
| Q-26 | Where do checks that need a container runtime run? | The planning environment has no Docker. P0.8 provisions it in `.cursor/environment.json` if the platform allows. Otherwise `container`, the quickstart smoke test and the kind smoke test run in GitHub Actions only and are reported locally as `na (no container runtime)`; the PR links the Actions run. | K.11, P3.1 | new | with the plan | open |
| Q-27 | Who writes baseline files after a merge (C-05, C-27)? | The orchestrator opens a baseline-only PR `loop/baseline-<gate>` that contains JSON with ids and numbers only; it is listed in the next digest. | - | new | with the plan | open |
| Q-28 | What is the name of the single image, and who changes the release workflow and the Unraid templates? | `ghcr.io/nova-cognitive-systems/novacortex`. K.15 prepares the workflow and one Unraid template; publishing stays a separate approval. | K.15 | new | explicit | open |
| Q-29 | Should `api/migration` move to K.7 and `cli/migrations` to K.13 in the manifest (C-11)? | Optional. The draft keeps section 2.3; both files turn green in K.14 either way. | - | new | with the plan | open |
| Q-30 | Does merging the planning PR accept the proposed resolutions? | Yes, unless the maintainer records a different decision; the planner then updates the affected briefs in a replanning run. The planning PR must be merged before the first builder starts, because the reviewer package and the briefs must be on `main`. | all | new | with the plan | open |
| Q-31 | How does a separate worker reach the embedded database (C-33)? | Through a job API of the serving process. The K.3 spike confirms the single-process limit. | P0.2 | new | with the plan | open |
| Q-32 | May token counts appear in public PR texts, as section 3.2 of the spec asks? | Yes, as counts only (input, cache read, output) together with iterations and runtime. No price, invoice, plan name or account identifier appears in any commit, file or PR text. | - | new | with the plan | open |
| Q-33 | Can the automatic `Co-authored-by` trailer of the agent environment be switched off for loop runs (RT-11)? | Yes, in the settings of the agent platform. Until then every agent removes the trailer from its own unpushed commits before pushing, and the `authorship` check catches any that slip through. | all builder runs | new | with the plan | open |

Order by urgency: Q-30, Q-33 and Q-01 before Sprint 1 building starts; Q-06 and Q-07 before the B-old run; Q-02 and Q-04 (KD-2) before K.3; Q-05 before K.6; Q-04 (KD-1) before K.9; Q-12 before K.11; Q-24 before K.12; Q-13 before K.14; Q-14 before P0.5; Q-28 and Q-04 (KD-3) before K.15; Q-31 before P0.2; Q-15 before P0.7; Q-20 before P3.3; Q-21 at gate G2.

## 10. Spec contradictions

A contradiction is a place where the spec disagrees with itself or with the code on `main`. Each has the affected tickets and a proposed resolution. The briefs already apply the proposed resolutions.

### 10.1 Index

| Id | Contradiction | Affected | Blocks |
| --- | --- | --- | --- |
| C-01 | HTTP framework: the spec keeps Hono "as in the legacy code", the legacy code is Express | K.1, K.6, K.7, K.8, K.11, K.13, K.14 | K.1 |
| C-02 | Package paths in the spec do not exist | K.13, P0.5, K.12, section 2.1 | - |
| C-03 | Legacy source must stay unchanged until K.15, but K.3 to K.5 change `packages/core` in place | K.3, K.4, K.5, K.15, P0.6, section 2.2 rule 4 | K.3 |
| C-04 | "npm test green" is not reachable without the legacy live stack, and some tests pass without running | P0.8, P0.6, K.1, K.2, CI check `unit` | P0.8 |
| C-05 | Protected paths collide with ticket file lists | K.1, K.3, K.7, P0.7, K.15, P3.1, all K tickets, section 3.2 step 8 | - |
| C-06 | Stack depth of at most 3 cannot hold if nothing merges before the batch approval | B1, GS, G1, section 3.7 | - |
| C-07 | Wave order and critical path of section 9 do not match the batches and dependencies | P0.1, P0.5, K.15, K.6, K.9, K.10, K.11 | - |
| C-08 | K.3 cannot pass its port gate or its parity gate with the files it lists | K.3, K.4, K.5, K.9, P0.6 | K.3 |
| C-09 | Ported tests bound to Qdrant cannot keep their assertions | K.3, K.5, K.15 | K.3 |
| C-10 | The `license.test.ts` deviation described by the spec does not exist in the file | K.6, P3.3, section 2.2 rule 3 | K.6 |
| C-11 | Setup route and migration tests are assigned to tickets that come too late or have a different subject | K.6, K.11, K.13, K.14, section 2.3 | - |
| C-12 | The route and module inventory of K.6 to K.8 is incomplete | K.6, K.7, K.8, section 2.1 | - |
| C-13 | `/health` may return only `{status}`, a ported test expects stats there | K.1, K.6, K.7, K.12 | - |
| C-14 | The namespace limit of 3 breaks ported tests that use more namespaces | K.6, K.7, K.9, K.13 | - |
| C-15 | "Exactly the documented variables" conflicts with variables that ported code and later tickets use | K.1, K.4, K.5, K.6, K.8, P1.1, P1.5, P2.6, P3.5 | - |
| C-16 | "Exactly one service" conflicts with optional Compose services | K.1, P0.2, P2.6, K.3 | - |
| C-17 | The UI under `/` collides with API paths that must stay backward compatible | K.7, K.12 | K.12 |
| C-18 | `tests/repo/names.test.ts` is listed as new in two tickets and cannot be green before K.15 | K.11, K.15 | - |
| C-19 | K.15 depends on a decision that is made after gate G2 | K.15, P3.5 | - |
| C-20 | The `VectorStore` interface is described in two different ways | K.3, P0.4, P1.3, P2.3, P3.5 | - |
| C-21 | K.9 tests tools that do not exist and needs session tools that K.10 rewrites | K.9, K.10 | - |
| C-22 | Later tickets change shapes that ported tests pin | P2.3, P0.4, K.3, K.7 | - |
| C-23 | Numbers differ inside single tickets | P0.7, P2.6, P3.3, P0.5 | - |
| C-24 | The `deps` check would be red from the first PR | P0.8, every ticket that changes `package.json` | P0.8 |
| C-25 | K.1 lists existing files as new and replaces the legacy default stack | K.1, K.12, K.15 | - |
| C-26 | Order and scope inside phase P3 | P3.1, P3.2, P3.3, P3.4 | - |
| C-27 | Baseline names and timing differ | P0.5, P0.6, K.15, sections 3.2 and 7.2 | - |
| C-28 | Uniform version 2.0.0 and the Python SDK | K.13, K.7 | - |
| C-29 | The regression check needs a REST isolation test that no ticket creates | K.7, CI check `regression`, gate GS | - |
| C-30 | Calibration needs four builders at once | Sprint 1, sections 6.1 and 9 | - |
| C-31 | No baseline exists for write-path latency | P0.6, P1.3, section 7.4 | - |
| C-32 | The manifest must cover "every file under tests/", which are 44, not 40 | K.2 | - |
| C-33 | A separate worker process and several API replicas contradict the embedded database | P0.2, P1.6, P3.1, K.3 | P0.2 |
| C-34 | Jobs are used before the job queue exists | K.3, K.4, K.5, K.8, P0.1 | - |
| C-35 | The namespace limit test of K.6 needs paths that later tickets create | K.6, K.7, K.9 | - |

### 10.2 Details

#### C-01 HTTP framework: the spec keeps Hono "as in the legacy code", the legacy code is Express

- **Affected:** K.1, K.6, K.7, K.8, K.11, K.13, K.14
- **Finding:** K.1 asks for a "Hono scaffold" and lists "Hono stays (as in the legacy code)" as the maintainer decision. On `main` the API is Express 4: `packages/api/src/index.ts` calls `express()`, every route and middleware file imports Express types, and no source file imports `hono` (it is only an unused dependency of `packages/api`). Nine ported test files call Express-shaped code directly: `api/auth-middleware`, `api/auth-routes`, `api/security`, `api/tier-rate-limit`, `api/knowledge-upload`, `api/ingest-route`, `api/setup-flow`, `api/migration`, `cli/e2e-cli-flow`. With Hono their bodies would have to change, which the test-diff guard rejects (exit 30).
- **Proposed resolution:** Build the shell on Express, the framework the legacy code actually uses. This matches the stated intent and keeps the nine files portable with import path and boot helper changes only. The briefs assume Express.
- **Blocks the start of:** K.1

#### C-02 Package paths in the spec do not exist

- **Affected:** K.13, P0.5, K.12, section 2.1
- **Finding:** The spec names `sdk/python/`, `hook/` and `packages/adapters/`. On `main` these are `packages/sdk-python/`, `packages/claude-code-hook/`, and the two packages `packages/langgraph/` and `packages/vercel-ai/`. K.12 lists `.env.production` under `packages/web/`; the tracked file is `.env.production` in the repository root.
- **Proposed resolution:** Use the real paths, move no package. The briefs carry the corrected paths.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-03 Legacy source must stay unchanged until K.15, but K.3 to K.5 change `packages/core` in place

- **Affected:** K.3, K.4, K.5, K.15, P0.6, section 2.2 rule 4
- **Finding:** Rule 4 freezes the legacy source so that B-old stays reproducible. Section 2.1 keeps `packages/core` at the same path and K.3 to K.5 port its files in place (no Qdrant in the core, `env-config.ts` removed). The legacy packages `packages/api` and `packages/mcp-server` compile against that same core, K.1 requires the root build and typecheck to stay green, and the GitHub Actions job "Tests (live stack)" starts the legacy API from the working tree.
- **Proposed resolution:** B-old is reproduced from the tag `v1.3.2`, never from the working tree; the legacy adapter targets an instance started from that tag. Rule 4 applies to `packages/api` and `packages/mcp-server`, which stay as unchanged reading reference. `packages/core` is changed in place from K.3 on. In K.3 the two legacy packages leave the root build and typecheck chain, and the workflow job "Tests (live stack)" is replaced by the embedded test run. Legacy unit tests that do not need the core at runtime keep running until their module is ported. Alternative: a Qdrant adapter behind `VectorStore` that keeps the legacy API runnable; more work in K.3, not recommended.
- **Blocks the start of:** K.3

#### C-04 "npm test green" is not reachable without the legacy live stack, and some tests pass without running

- **Affected:** P0.8, P0.6, K.1, K.2, CI check `unit`
- **Finding:** Measured on `main` with no stack running and `CI_SKIP_LIVE=1`: 265 tests in 40 files; 200 pass, 44 are skipped by `describe.skipIf`, and `api/api-integration` fails (15 failed, 6 not run) because it ignores `CI_SKIP_LIVE`. The 13 tests of `e2e/web-proxy` pass without executing an assertion because each returns early when the web server is unreachable. So 187 tests really run and 78 tests in 14 files need a live stack. Without `CI_SKIP_LIVE` the store-bound core suites fail instead of skipping. P0.8, P0.6, K.1 and K.2 list "existing tests: npm test green" as acceptance.
- **Proposed resolution:** Until a file is ported, the `unit` check treats the 14 stack-bound files (list in section 7.2 of the plan) as `na (legacy stack not available)` when no stack runs, and requires every other file to be green in both runs. The port gate counts executed tests per file against the manifest and fails on any skipped or vacuous test, so a ported file can no longer pass without running.
- **Blocks the start of:** P0.8

#### C-05 Protected paths collide with ticket file lists

- **Affected:** K.1, K.3, K.7, P0.7, K.15, P3.1, all K tickets, section 3.2 step 8
- **Finding:** The `scope` check turns red when a protected path changes outside P0.8, K.2 and P0.6. But K.1 must add build and typecheck steps to `.github/workflows/ci.yml` (its acceptance test checks for them, the file list omits the file); K.7 creates `scripts/port/loc-check.mjs`; P0.7, K.15 and P3.1 list workflow files; K tickets need to touch `tests/port/manifest.json` (K.6 knownDeviation, K.8 known gap); and closure writes `scripts/benchmark/baselines/` after merge.
- **Proposed resolution:** Each brief carries a machine-readable `protectedPathExceptions` list; `check-scope.mjs` accepts a protected path only if the brief of that ticket names it. Manifest status is derived by the gate, not stored. A K ticket may edit only its own module entry. `knownDeviations` change only in a separate PR with the maintainer's approval per entry. Baselines are written by a separate baseline-only PR (Q-27).
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-06 Stack depth of at most 3 cannot hold if nothing merges before the batch approval

- **Affected:** B1, GS, G1, section 3.7
- **Finding:** B1 contains the chain P0.6, K.1, K.2, K.3 (depth 4). GS contains K.5, K.6, K.7, K.9, K.10 (depth 5). G1 contains P1.1, P1.2, P1.5 plus P1.4 as a second parent of P1.5. Several tickets have two unmerged parents on different branches (K.5 on K.3 and K.4; P1.5 on P1.2 and P1.4), which a linear stack cannot express.
- **Proposed resolution:** Use sub-batches as approval points, which section 1 already allows: B1a (P0.8, P0.6, K.1, the calibration read), B1b (K.2, K.3, K.4), GS-a (K.5, K.6, K.7), GS-b (K.8, K.9, K.10, K.11), G1-a (P1.1, P1.3), G1-b (P1.2, P1.4, P1.6, P1.5). A ticket with two unmerged parents waits for the sub-batch merge, or the orchestrator rebases the second parent onto the first.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-07 Wave order and critical path of section 9 do not match the batches and dependencies

- **Affected:** P0.1, P0.5, K.15, K.6, K.9, K.10, K.11
- **Finding:** Section 9 runs K.15 (batch G0) before P0.1 and P0.5 (batch B2). The critical path to GS is listed as P0.6, K.1, K.2, K.3, K.5, K.7, K.8, but K.7 depends on K.6, and gate GS also needs K.9 followed by K.10 and K.11, which is the longer tail.
- **Proposed resolution:** P0.1 and P0.5 run in the B2 waves next to K.12 to K.14. The critical path used in this plan is P0.6, K.1, K.2, K.3, K.5, K.6, K.7, then K.9 and K.10 or K.11 for the gate, and K.8, P0.1, P0.4, P1.1, P1.2, P1.5, P2.1, P2.4 for the feature phases.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-08 K.3 cannot pass its port gate or its parity gate with the files it lists

- **Affected:** K.3, K.4, K.5, K.9, P0.6
- **Finding:** Four of the six K.3 test files exercise `MemoryService` (`searchByText`, `hybridSearch`, `asOf`), whose port the spec lists under K.5. The parity gates of K.3, K.4 and K.5 need tier 1 against the new stack, but the `shell` adapter talks to a REST API that only exists after K.7. K.9 asks for tier 1 "via MCP adapter", which no ticket creates. The LongMemEval runner imports the core and a Qdrant client directly.
- **Proposed resolution:** K.3 moves the storage calls of `memory-service.ts` onto `VectorStore`; K.5 keeps the write-path embedding, decay and the remaining services. P0.6 loads target adapters by name from `scripts/benchmark/adapters/`; K.3 adds `core.mjs` (in process), K.9 adds `mcp.mjs`. P0.6 gives the LongMemEval runner the same `--target` switch.
- **Blocks the start of:** K.3

#### C-09 Ported tests bound to Qdrant cannot keep their assertions

- **Affected:** K.3, K.5, K.15
- **Finding:** The spec names two `knownDeviations` as examples. Reading the files shows more: `core/hybrid-retrieval` contains a suite that migrates a Qdrant collection, and `core/env-config` pins `SURREALDB_*` and `QDRANT_*` resolution while K.5 removes that module. Under the guard rules these cannot turn green by setup changes alone.
- **Proposed resolution:** Approve KD-2 and KD-3 (section 7.3 of the plan) together with KD-1. Without approval K.3 stops with exit 30 on the migration suite.
- **Blocks the start of:** K.3

#### C-10 The `license.test.ts` deviation described by the spec does not exist in the file

- **Affected:** K.6, P3.3, section 2.2 rule 3
- **Finding:** The spec says `license.test.ts` asserts the limit 1 and should be raised to 3 as a knownDeviation. The file contains no assertion on that value (it checks 10 for the pro tier and the tier name `unregistered`). The value 1 is `TIER_LIMITS.unregistered` in `packages/api/src/services/license.ts`. The docs differ among themselves: `docs/novacortex-docs/index.md` lists unregistered 1 and free 3; `README.md` says the free tier needs no key and has 3.
- **Proposed resolution:** No knownDeviation is needed. K.6 sets the limit without a key to 3 in the ported `license.ts` and pins it in the new `tests/api/namespace-limit.test.ts`. The maintainer confirms the value and whether the tier name `unregistered` stays in API responses (Q-05).
- **Blocks the start of:** K.6

#### C-11 Setup route and migration tests are assigned to tickets that come too late or have a different subject

- **Affected:** K.6, K.11, K.13, K.14, section 2.3
- **Finding:** `api/security` (K.6) and `cli/e2e-cli-flow` (K.13) install the setup route `POST /setup/exchange`, which the spec creates in K.11. `api/migration` tests `POST /admin/migrate` (legacy API keys to tokens) and `cli/migrations` tests importers for third-party memory tools; both are mapped to K.14, whose subject is the move from v1.3.2 to v2. K.6 says not to port `legacy-api-keys`, while `api/token-service` and `api/migration` exercise `TokenService.migrateFromApiKeys`.
- **Proposed resolution:** K.6 ports the minimal legacy setup route and `migrateFromApiKeys` (it reads the `api_keys` table; the `legacy-api-keys` service itself is not ported). K.11 extends the setup route and gates `api/setup-flow`. The manifest draft keeps the mapping of section 2.3; moving `api/migration` to K.7 and `cli/migrations` to K.13 is offered as Q-29.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-12 The route and module inventory of K.6 to K.8 is incomplete

- **Affected:** K.6, K.7, K.8, section 2.1
- **Finding:** K.7 lists routes for memories, search, namespaces, buckets, admin and PMF. `packages/api/src/index.ts` also serves `/stats`, `/processor/*`, `/license/*`, `/federation/*`, `/knowledge/*`, `/agent/knowledge/*`, `/health/qdrant`, `/openapi.json` and `/`. `api/v11-features` (K.7) calls `POST /processor/run`, but the processor is ported in K.8. K.6 ports `middleware/{auth,rate-limit,cors}.ts` "from packages/api/src/middleware/", which contains only `auth.ts` and `error-handler.ts`. The legacy `packages/api/src/lib/` (errors, logger, retry, validation) has no target path.
- **Proposed resolution:** Amended file lists: K.6 adds `packages/shell/src/lib/{errors,logger}.ts` and `http/middleware/error-handler.ts` and creates `rate-limit.ts` and `cors.ts` from code in `auth.ts` and `index.ts`. K.7 adds route modules `stats`, `license`, `federation`, `processor` (task `reconcile` only), `lib/{retry,validation}.ts`. K.8 adds `routes/knowledge.ts` and completes `routes/processor.ts`. `/health/qdrant` is dropped and noted in CHANGELOG.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-13 `/health` may return only `{status}`, a ported test expects stats there

- **Affected:** K.1, K.6, K.7, K.12
- **Finding:** K.1 and K.6 require a minimal public `/health`. `api/api-integration` (K.7) sends its token and expects `status` to be `healthy` and `stats.totalMemories` to exist; `e2e/web-proxy` expects `healthy` as well.
- **Proposed resolution:** `/health` without a token returns exactly `{"status":"healthy"}`. With a valid token that holds `memories:read` it adds `stats` (counters only, no namespace names). Both requirements and the ported assertions hold.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-14 The namespace limit of 3 breaks ported tests that use more namespaces

- **Affected:** K.6, K.7, K.9, K.13
- **Finding:** K.6 enforces the limit on every creation path, including implicit creation. `api/api-integration` writes to four fixed namespaces, and the live suites create fresh namespaces per file or per test.
- **Proposed resolution:** The boot helper for ported tests starts each test file on its own throwaway data directory and, where a file needs more than three namespaces, activates an ephemeral signed test license (the way `api/license.test.ts` already creates one). Test bodies stay unchanged.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-15 "Exactly the documented variables" conflicts with variables that ported code and later tickets use

- **Affected:** K.1, K.4, K.5, K.6, K.8, P1.1, P1.5, P2.6, P3.5
- **Finding:** K.1 documents 12 variables, rejects every other one in the schema test and treats `OPENAI_*` as legacy with a warning. Ported tests pin behaviour on `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `RERANK_URL`, `API_RATE_LIMIT`, `TRUST_PROXY`, `NOVACORTEX_LICENSE_PUBKEY` and `LICENSE_SIGNING_KEY`. Later tickets add `NOVACORTEX_RUN_PROCESSOR`, `ENRICH_PROFILES`, `ENRICH_OBS_MAX_PER_WINDOW`, `RERANK_TOPN` and `EMBEDDINGS_STORE`. `EMBEDDING_URL` has no matching key variable.
- **Proposed resolution:** `configuration.md` gets a core table (the 12 variables) and an advanced table. The schema test checks the union. A ticket that introduces a variable adds its row and lists the docs file. Library services in `packages/core` keep the fallbacks their ported tests pin; the shell maps its own variables onto them and warns about legacy names. Add `EMBEDDING_API_KEY` (optional) as an advanced variable.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-16 "Exactly one service" conflicts with optional Compose services

- **Affected:** K.1, P0.2, P2.6, K.3
- **Finding:** K.1 tests that `docker-compose.yml` has exactly one service, and the `container` check requires the same. P0.2 adds an optional `worker` service and P2.6 an optional `rerank` service, both behind Compose profiles. The K.3 fallback would add SurrealDB as a second service.
- **Proposed resolution:** The test and the check count services that are active without a profile, which is what `docker compose config` prints by default. The K.3 fallback needs the maintainer to relax the rule explicitly.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-17 The UI under `/` collides with API paths that must stay backward compatible

- **Affected:** K.7, K.12
- **Finding:** K.12 serves the UI "by the shell under /". The UI has pages at `/`, `/memories`, `/namespaces`, `/knowledge` and `/processor`; the API serves `GET` on the same paths and K.7 must keep them. The Next.js app has dynamic routes, so a plain static export does not cover it, and a second process is not allowed.
- **Proposed resolution:** Serve the UI under the base path `/ui` (the ported test only needs a different base URL) and keep the API paths unchanged; `GET /`, which redirects to `/docs` today, redirects to `/ui`, and `/docs` stays reachable. Mount the Next.js request handler in the shell process. The maintainer decides between `/ui` and a content-negotiated `/` (Q-24).
- **Blocks the start of:** K.12

#### C-18 `tests/repo/names.test.ts` is listed as new in two tickets and cannot be green before K.15

- **Affected:** K.11, K.15
- **Finding:** K.11 and K.15 both create `tests/repo/names.test.ts`. K.11 asserts that the string `memory-stack` appears nowhere except CHANGELOG, but the packages are named `@memory-stack/core`, `@memory-stack/api` and `@memory-stack/cli`, the root package is `memory-stack`, the frozen legacy sources contain the name, and the spec and this plan mention it too.
- **Proposed resolution:** K.11 creates the test for the new paths only (`packages/shell`, `README.md`, the quickstart and configuration docs, `Dockerfile`, `docker-compose.yml`). K.15 widens it to the whole repository except `CHANGELOG.md` and `docs/loop/`, and renames the workspace packages to `@novacortex/*`, which changes import specifiers only.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-19 K.15 depends on a decision that is made after gate G2

- **Affected:** K.15, P3.5
- **Finding:** K.15 (gate G0) removes `qdrant.ts` "if the P3.5 decision says so, otherwise move to optional/". That decision is made after G2.
- **Proposed resolution:** K.15 removes the file and the dependency; the tag and the history keep them. If P3.5 decides for Qdrant, it writes `vector-qdrant.ts` against `VectorStore`, as section 2.1 already says.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-20 The `VectorStore` interface is described in two different ways

- **Affected:** K.3, P0.4, P1.3, P2.3, P3.5
- **Finding:** The K.3 file note lists `filterByTime` and `reindex`; the signature under Interfaces has neither. `Filter` and `Hit` are not defined. The interface "does not change", yet P0.4, P1.3 and P2.3 add `eventStart` and `eventEnd` as indexed and filterable fields.
- **Proposed resolution:** The signature under Interfaces is authoritative, plus `reindex()`. Time filtering goes through `Filter`. The K.3 brief defines `Filter` and `Hit`. Adding optional fields to `Filter` and to `meta` is not an interface change.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-21 K.9 tests tools that do not exist and needs session tools that K.10 rewrites

- **Affected:** K.9, K.10
- **Finding:** The isolation test names the reading tools "search, recall, get, list, wakeup, session_*". The 15 legacy tools contain no `get` or `list` tool. K.9 must expose all 15 tools including the four session tools, which K.10 then rewrites.
- **Proposed resolution:** The isolation test iterates over every tool the registry marks as reading: `memory_search`, `memory_recall`, `memory_export`, `memory_status`, `memory_wakeup`, `memory_current`, `session_start`, `session_get_context`. K.9 ships the session tools against a small store interface with an in-memory implementation and namespace filter; K.10 replaces the store and the context logic.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-22 Later tickets change shapes that ported tests pin

- **Affected:** P2.3, P0.4, K.3, K.7
- **Finding:** P2.3 lets `parseTemporalQuery` return `{start, end, confidence}` instead of `createdAfter`; `core/sparse-text` pins `createdAfter` and `cleaned`. P0.4 introduces PMF v1.2; `api/api-integration` pins the export header version `1.1`.
- **Proposed resolution:** Both changes are additive. `parseTemporalQuery` keeps `createdAfter` and `cleaned` and adds the new fields. A PMF export carries version `1.2` only when it contains a v1.2 section; otherwise it stays `1.1`.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-23 Numbers differ inside single tickets

- **Affected:** P0.7, P2.6, P3.3, P0.5
- **Finding:** P0.7, P2.6 and P3.3 state iteration limit 8 in the header and "at most 6" under stop. P0.5 names 10 minutes for first indexing under the threshold and 20 minutes under stop; gate G0 says 20.
- **Proposed resolution:** The lower, ticket-specific limit of 6 applies. For P0.5, 10 minutes is the target and 20 minutes the escalation limit.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-24 The `deps` check would be red from the first PR

- **Affected:** P0.8, every ticket that changes `package.json`
- **Finding:** The check requires `npm audit` without high or critical findings. `npm audit --omit=dev` on `main` reports high and critical advisories today, and the triage is part of K.15.
- **Proposed resolution:** Until K.15 is merged the check compares against the audit result of the base ref and is red only for advisories the PR adds. After K.15 it is absolute, with the documented exception list.
- **Blocks the start of:** P0.8

#### C-25 K.1 lists existing files as new and replaces the legacy default stack

- **Affected:** K.1, K.12, K.15
- **Finding:** `Dockerfile`, `docker-compose.yml` and `docs/novacortex-docs/configuration.md` exist on `main`. K.1 describes the image as "shell plus built web" although K.12 adds the web build. Replacing the root Compose file removes the supported v1.3.2 stack from `main` long before v2 is usable.
- **Proposed resolution:** K.1 replaces the three files. The legacy Compose content is kept as `docker-compose.legacy.yml` until K.15 removes it. The K.1 image contains the shell only; K.12 adds the web build.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-26 Order and scope inside phase P3

- **Affected:** P3.1, P3.2, P3.3, P3.4
- **Finding:** P3.2 edits `servicemonitor.yaml`, which P3.1 creates, yet section 9 lists P3.2 first. The benchmark threshold of P3.1 uses backup and restore from P3.4. P3.3 changes the pricing page, which section 3.7 excludes from every batch.
- **Proposed resolution:** Order P3.4, then P3.1, then P3.2. The pricing page change of P3.3 is prepared in its PR but approved separately.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-27 Baseline names and timing differ

- **Affected:** P0.5, P0.6, K.15, sections 3.2 and 7.2
- **Finding:** Section 7.2 compares against `p0-mini.json`, P0.6 stores `b-old-{mini,full}.json`. P0.5 records "baseline P0" before K.15, while P0.6 and gate G0 define B-new as measured after K.15. P0.6 commits baselines in its PR, section 3.2 writes them only after merge.
- **Proposed resolution:** K tickets compare against `b-old-mini.json`. P0.5 records a provisional value. B-new is measured on `main` after K.15 and stored as `p0-{mini,full}.json`. Baseline files reach `main` through a baseline-only PR (Q-27).
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-28 Uniform version 2.0.0 and the Python SDK

- **Affected:** K.13, K.7
- **Finding:** Versions on `main`: most packages 1.3.2, `@novacortex/sdk` 0.2.0, the Python SDK 1.1.0. K.13 sets all to 2.0.0, while releases and publication are never part of a batch. The Python SDK has its own pytest suite (`packages/sdk-python/tests`, 2 files) that is outside `tests/`, outside the manifest and not run by `npm test`.
- **Proposed resolution:** K.13 changes version fields only; nothing is published or tagged. K.13 runs the pytest suite as an additional acceptance step and reports the result.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-29 The regression check needs a REST isolation test that no ticket creates

- **Affected:** K.7, CI check `regression`, gate GS
- **Finding:** The check and gate GS require namespace isolation across all reading tools in REST, MCP and sessions. MCP and sessions get named tests in K.9 and K.10; REST gets none.
- **Proposed resolution:** K.7 adds `tests/api/namespace-isolation.test.ts` for all reading REST routes.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-30 Calibration needs four builders at once

- **Affected:** Sprint 1, sections 6.1 and 9
- **Finding:** P0.6 and P0.8 run in parallel and each is built twice, which is four builder runs; the limit is three.
- **Proposed resolution:** Start both P0.6 runs and one P0.8 run; the second P0.8 run takes the first free slot.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-31 No baseline exists for write-path latency

- **Affected:** P0.6, P1.3, section 7.4
- **Finding:** P1.3 and section 7.4 limit the write path to p95 plus 20 ms against P0. The P0.6 result schema records query latency only.
- **Proposed resolution:** P0.6 adds an optional `write: {p50, p95}` block to the result schema. P1.3 additionally measures the delta inside one test run (event-time parsing off and on).
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-32 The manifest must cover "every file under tests/", which are 44, not 40

- **Affected:** K.2
- **Finding:** `tests/` holds 40 `*.test.ts` files and 4 support files (`vitest.config.ts`, `globalSetup.ts`, `helpers/test-server.ts`, `helpers/fake-surreal.ts`).
- **Proposed resolution:** The manifest covers the 40 test files exactly once and lists the 4 support files in a separate `support` block.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-33 A separate worker process and several API replicas contradict the embedded database

- **Affected:** P0.2, P1.6, P3.1, K.3
- **Finding:** The architecture is one process with embedded SurrealDB on one data directory. P0.2 adds a `worker` service of the same image and speaks of several API replicas; P3.1 adds an optional worker deployment and an enrichment cronjob. A second process cannot open the same embedded database.
- **Proposed resolution:** The worker mode is a client of the serving process: it claims, heartbeats and completes jobs through a job API of the shell (scope `admin:*`) and never opens the database. The K.3 spike confirms whether the embedded engine allows a second process. If the fallback (SurrealDB as a second service) is chosen, the worker may connect directly.
- **Blocks the start of:** P0.2

#### C-34 Jobs are used before the job queue exists

- **Affected:** K.3, K.4, K.5, K.8, P0.1
- **Finding:** K.3 and K.4 create a "reindex job" and K.5 a job of kind `embedding-backfill`. The durable queue is built in P0.1, after gate GS.
- **Proposed resolution:** Before P0.1 a job is an in-process task behind a small `enqueue(kind, key)` function, with at most one task per key. The need for a reindex is also persisted in the schema metadata so that it survives a restart. P0.1 moves these tasks onto the queue.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

#### C-35 The namespace limit test of K.6 needs paths that later tickets create

- **Affected:** K.6, K.7, K.9
- **Finding:** K.6 tests that the fourth namespace fails the same way through REST, an MCP write call and PMF import. The REST namespace routes and PMF import arrive in K.7, MCP in K.9.
- **Proposed resolution:** K.6 tests the single enforcement function through `createMemory` and `importMemories`. K.7 adds the REST and PMF cases and K.9 the MCP case to the same test file, which is part of the regression set.
- **Blocks the start of:** nothing; the resolution is applied in the briefs

## 11. Checks before finishing this planning run

- The planning PR changes only files under `docs/loop/` and `loop/review/`.
- 39 ticket briefs exist under `docs/loop/tickets/`.
- The port manifest draft covers all 40 test files under `tests/` exactly once; the count matches v1.3.2.
- All commits carry the `Nova-DevBot` identity.
