# NovaCortex rebuild: plan and sprint assignment

Planning document for the build loop "new shell, old core". Written by the planner. Source of truth: `docs/loop/ENGINEERING-SPEC.md`. Ticket briefs: `docs/loop/tickets/<id>.md` (51 files: 39 from the planning run; K.16 and K.17, added later, section 18; K.18 to K.24, the retrieval lane, section 19; K.25 to K.27, the answer wave, section 20). Reviewer package: `loop/review/`.

Checked against `main` at commit `dc861d5` (package version 1.3.2; the `tests/` tree is the tree of tag `v1.3.2`).

## 1. How to read this plan

- The spec wins. Where this plan deviates from the spec, the deviation has an id (C-nn) in section 12 and a proposed resolution. Merging this planning PR accepts those proposed resolutions and the proposed answers in section 11, except for questions marked **explicit** there; those still need an answer by name (Q-30). Until this PR is merged, builders treat the spec text as binding.
- Ticket briefs may repeat spec text and add planner amendments. Where an amendment conflicts with repeated spec text, the amendment in the brief and in this plan applies once the planning PR is merged; until then, builders stop and ask (K.1 preamble).
- Open questions have an id (Q-nn) in section 11, each with a proposed answer and the point by which the answer is needed.
- Risks have an id (RT, RM, RD) in section 10.
- This plan gives no calendar estimates. A sprint is a unit of batch approval, not a time box. The only time limits are those of the spec (sections 5.1 and 8).
- Planning changes no code. This PR adds files under `docs/loop/` and `loop/review/` only.

## 2. What the check against main found

| Fact | Result | Consequence |
|---|---|---|
| Test files under `tests/` matching `*.test.ts` | 40 files, 265 tests (counted with the vitest JSON reporter) | matches spec 2.2 and 2.3 |
| Other tracked files under `tests/` | 4 (`globalSetup.ts`, `vitest.config.ts`, `helpers/fake-surreal.ts`, `helpers/test-server.ts`) | boot helpers, not in the manifest |
| `npm test` without the legacy stack | 200 passed, 15 failed, 50 not run | C-18 |
| Tests that need SurrealDB and Qdrant (most also the API) | 65 tests in 13 files | C-18, Q-08 |
| Tests that pass without asserting | 13 (`tests/e2e/web-proxy.test.ts`) | C-14 |
| Root `npm run typecheck` | prints the TypeScript help, exit 1 | K.1 repairs it; C-18 |
| Root `npm run build` | exit 2, workspaces build alphabetically | K.1 repairs it; C-18 |
| Root `npm run lint` | exit 0, 14 warnings | none |
| HTTP framework of the legacy API | Express 4; `hono` declared but not imported | C-01, Q-01 |
| `packages/api/src/index.ts` | 1,891 lines | matches the spec |
| MCP tools in `packages/mcp-server` | 15, stdio transport only | matches the spec |
| Package directories | `api`, `claude-code-hook`, `cli`, `core`, `langgraph`, `mcp-server`, `sdk-js`, `sdk-python`, `vercel-ai`, `web` | C-16 |
| Root `Dockerfile`, root `docker-compose.yml`, `docs/novacortex-docs/configuration.md` | exist | C-08 |
| Compose files | six: default, `dev`, `dokploy`, `gpu`, `traefik`, `unraid`; the default file has seven services, two of them under a profile | K.1 replaces the default, K.15 removes the rest |
| CI workflows | `ci.yml` (lint and typecheck per package, tests against a live stack, two image builds, audit, Unraid template check), `release.yml` (two images on a tag) | K.1, K.15, P0.7, P3.1 change them; C-19 |
| Namespace limits in code | unregistered 1, free 3, pro 10, enterprise 999 | C-10, Q-06 |
| `npm audit --omit=dev` on `main` | high: 20, critical: 3 (inherited; cleared in K.15) | C-36 |
| `.cursor/environment.json` | does not exist | P0.8 creates it |
| Docker in the planner's run environment | not available | Q-08 |

## 3. Refined ticket breakdown

The planning run split no ticket and merged none: 38 tickets plus the conditional P3.5 gave 39 briefs. Their ids are those of spec section 12.

Two tickets were added after the planning run: K.16 and K.17 (section 18, C-39). They are not in the spec; their briefs are the source of truth. With them there are 41 briefs. K.17 is one ticket with one brief; it is delivered in four PRs (C-40).

Seven more tickets were added for the retrieval lane: K.18 to K.24 (section 19, C-41). They are not in the spec either; their briefs are the source of truth. With them there are 48 briefs. They overlap with the P2 tickets of the spec; the P2 briefs are not changed here and are replanned after the lane (C-42).

Three more tickets were added for the answer wave: K.25 to K.27 (section 20, C-46). They are not in the spec either; their briefs are the source of truth. With them there are 51 briefs. They overlap with P1 and P2 tickets of the spec (C-47). The briefs of P0.5, P1.1, P1.4 and P1.5 get one plan note each with the sensitivity requirement of C-47, and nothing else in them changes; the briefs of P2.1 and P2.4 are not changed.

Splits that were considered and rejected:

- K.3 into a spike ticket and an implementation ticket. Rejected: the spike decides the design of the same PR, and a separate ticket would add one level to a stack that is already at the limit. The brief has a spike checkpoint with a report instead.
- K.7 into one ticket per route group. Rejected: the route groups share `app.ts`, the auth wiring and the OpenAPI document; the ported test files span several groups. The brief has six checkpoints instead.
- K.13 into one ticket per package. Rejected: the packages change the same way (base URL, version), and one manifest module is easier to gate.
- K.15 into removal and rename. Rejected: `names.test.ts` and `cleanup.test.ts` need both in one state.
- K.10 merged into K.9. Rejected: K.10 is on the fixed security list and gets its own second opinion.

Ticket ids are used by the batches, the verdicts, the manifest and the digest. Keeping them stable was preferred over a finer cut.

What changed is the scope of some tickets: files and tests that the check against `main` showed to be necessary. Each change names its contradiction id.

| Id | Title | Size | Type | Security | Batch | Refinement |
|---|---|---|---|---|---|---|
| [P0.8](tickets/P0.8.md) | Review loop scaffold: CI entry, reviewer package, digest | M | new tooling | yes | B1 (sub-batch B1a) | Reviewer package is delivered by planning (C-33). The checks must handle the state of `main` (C-18) and read allowed files from the brief (C-19). |
| [P0.6](tickets/P0.6.md) | Benchmark harness (fitness function of the loop, first) | M | new tooling | no | B1 (sub-batch B1a) | Two baseline families (C-28). The store setup of the LongMemEval runner goes behind one function (C-35). |
| [K.1](tickets/K.1.md) | Skeleton: one package, one image, one Compose file | M | new skeleton | yes | B1 (sub-batch B1a) | Files added: `.github/workflows/ci.yml`, README notice (C-08, C-19). Compose test wording refined (C-22). |
| [K.2](tickets/K.2.md) | Port gate: manifest, runner, test-diff guard | S | new tooling | no | B1 (sub-batch B1b) | One test added: a skipped test fails the gate (C-14). Manifest follows section 2.3; three changes wait for Q-05. |
| [K.3](tickets/K.3.md) | Storage layer: SurrealDB with vector index, without Qdrant | L | port and new subsystem | no | B1 (sub-batch B1b) | Files added: `memory-service.ts` for the store wiring (C-04), the LongMemEval runner for the store selection (C-35). Two store paths until K.15 (C-03). One contract test added. |
| [K.4](tickets/K.4.md) | Local embeddings in process | M | port and new provider | no | B1 (sub-batch B1b) | Reindex job through the sink interface (C-06). No change of scope. |
| [K.5](tickets/K.5.md) | Port core: types, memory service, intelligence, decay | M | port | no | GS (sub-batch GSa) | The resolver functions of `env-config.ts` stay (C-11). `memory-service.ts` wiring moved to K.3. |
| [K.6](tickets/K.6.md) | Port auth, tokens, license and namespace limit | M | port | yes | GS (sub-batch GSa) | Files added: setup route, `lib/*`, error handler, license, federation and stats routes (C-09, C-17). No known deviation for `license.test.ts` (C-10). |
| [K.7](tickets/K.7.md) | Port REST routes, split index.ts | L | port | no | GS (sub-batch GSa) | Tests added: REST namespace isolation, route inventory (C-17, C-21). Chat import route moved to K.8. |
| [K.8](tickets/K.8.md) | Port processor, ingest/knowledge and webhooks | M | port | no | GS (sub-batch GSb) | Files added: knowledge and processor routes, chat import route, the variable in the config (C-17, C-23). |
| [K.9](tickets/K.9.md) | MCP from scratch: HTTP, token, namespace scope | L | rewrite | no | GS (sub-batch GSb) | MCP mode of the harness shell adapter (C-34). Needs the approval of Q-07 before work starts. |
| [K.10](tickets/K.10.md) | Sessions from scratch: query, namespace and persistence | M | rewrite | yes | GS (sub-batch GSb) | Port gate is a guard-only run (C-26). No change of scope. |
| [K.11](tickets/K.11.md) | Setup and first start from scratch | M | rewrite | yes | GS (sub-batch GSb) | `names.test.ts` scoped to user-facing files (C-15). The setup route comes from K.6. |
| [K.12](tickets/K.12.md) | Port web UI | M | port | no | B2 | One test added: the UI origin is reachable in the gate run (C-14). |
| [K.13](tickets/K.13.md) | Port CLI, sdk-js, Python SDK and hook | M | port | no | B2 | Actual paths (C-16). Python tests reported in the PR. |
| [K.14](tickets/K.14.md) | Migration from v1.3.2 to v2 | M | new, with two ported test files | yes | B2 | Its two ported files test other modules (C-09). Reduced form proposed (Q-12). |
| [K.15](tickets/K.15.md) | Switch over and clean up: remove legacy packages | M | removal and cleanup | no | G0 | Deletes `qdrant.ts` (C-07). Widens `names.test.ts` (C-15). Removes Qdrant from the LongMemEval runner (C-35). Fuller file list. |
| [K.16](tickets/K.16.md) | Stabilize v2 export ordering by id | S | fix | no | B3 (sub-batch B3a) | Added after the planning run (C-39). All four export paths, the NDJSON stream route among them, read their pages by a cursor on `memoryId`, not by salience and offset. Review stages fast and deep. |
| [K.17](tickets/K.17.md) | Polish Web UI with NovaCortex brand tokens and Apple HIG | L | polish | no | B3 (sub-batches B3a and B3b) | Added after the planning run (C-39). Delivered in four PRs; review stages fast and deep, no second opinion (C-40). The marketing pages stay untouched (C-31). |
| [K.18](tickets/K.18.md) | LongMemEval retrieval-coverage harness | S | new | no | B4 (sub-batch B4a) | Added for the retrieval lane (C-41). A free run without reader and judge measures whether the evidence is in the context; the result is the gate of the lane (C-45). |
| [K.19](tickets/K.19.md) | Recall pipeline: rerank stage before context expansion | M | fix | no | B4 (sub-batch B4a) | Added for the retrieval lane (C-41). The reranker runs before the neighbour turns are added, behind a provider interface. No adaptive result count: it was measured and dropped. |
| [K.20](tickets/K.20.md) | Local cross-encoder as a rerank provider | L | new | yes (planner) | B4 (sub-batch B4c) | Added for the retrieval lane (C-41). Conditional on an entry gate (C-44). Decision D1, `onnxruntime-node` and a Debian-slim image, is approved (Q-34). Model by measurement (Q-35). |
| [K.21](tickets/K.21.md) | LongMemEval harness: answer protocol v2 | S | extend | no | B4 (sub-batch B4b) | Added for the retrieval lane (C-41). Harness only. Paid runs need a go-ahead (Q-36). |
| [K.22](tickets/K.22.md) | LongMemEval harness: event time and chronological answer context | S | extend | no | B4 (sub-batch B4b) | Added for the retrieval lane (C-41). The harness, and one fix in the store adapter of the core: a source time that the caller supplies is stored. The time layer of the product stays with P1.3 and P2.3 (C-42). Paid runs need a go-ahead (Q-36). |
| [K.23](tickets/K.23.md) | One-hop expansion over typed relations | M | new | yes (planner) | B4 (sub-batch B4b) | Added for the retrieval lane (C-41). Off by default, one namespace only. Not a lever for the LongMemEval headline. |
| [K.24](tickets/K.24.md) | LongMemEval: lane configuration, full run and documentation | S | extend | no | B4 (sub-batch B4c) | Added for the retrieval lane (C-41). The full run is paid and needs a go-ahead (Q-36); the headline changes only under the rule of the brief. |
| [K.25](tickets/K.25.md) | Preference memory: a user profile extracted at ingest and used in answers | L | new | yes (planner) | B5 (sub-batch B5b) | Added for the answer wave (C-46). Preferences, habits and personal facts are extracted from the user's messages, each with a quoted evidence, and stored as tagged memories. A search option, off by default, returns them as a group of their own; the answer service uses them. The gate run is paid and needs a go-ahead (Q-37). |
| [K.26](tickets/K.26.md) | Answer service: notes before an answer, and no abstention without a check | L | new | yes (planner) | B5 (sub-batch B5a) | Added for the answer wave (C-46). The core gets an answer service and the shell the route `POST /answer`; the harness can measure the product path. Built first: K.25 and K.27 extend it, and it delivers the question sets of the wave. The gate run is paid and needs a go-ahead (Q-37). |
| [K.27](tickets/K.27.md) | Counting and aggregation across sessions: enumerate, then compute | L | extend | no | B5 (sub-batch B5b) | Added for the answer wave (C-46). Size L: 21 files in the scope. Review stages fast, deep and second (C-48). The answer lists every occurrence with its date before it computes. An optional decomposition into sub-searches is off by default and is recommended only if the gate shows a gain. The gate run is paid, needs a go-ahead (Q-37) and is made after the rebase onto the merged K.25. |
| [P0.1](tickets/P0.1.md) | Durable job queue in SurrealDB | M | new | no | B2 | Replaces the in-memory job sink (C-06). |
| [P0.5](tickets/P0.5.md) | Vault ingest: Markdown, idempotent, without LLM | M | new | no | B2 | Baseline is provisional until G0 (C-28). One isolation and path test added. |
| [P0.2](tickets/P0.2.md) | Worker as a mode of the same image | S | new | no | G0 | Extends the Compose test (C-22). |
| [P0.4](tickets/P0.4.md) | Enrichment schema and version model | M | new | no | G0 | Runs in parallel with K.15 in W11; package scope rename lands in K.15, P0.4 resolves any path overlap in its own PR. |
| [P0.7](tickets/P0.7.md) | NOTICE and third-party license trail | S | new | no | G0 | Limit 6 iterations (C-27). |
| [P1.1](tickets/P1.1.md) | Enrichment framework with LLM profiles | M | new | yes (added) | G1 (sub-batch G1a) | Added to the security-relevant list. One default-deny test added. |
| [P1.3](tickets/P1.3.md) | Time extraction: rules first, LLM afterwards | M | new | no | G1 (sub-batch G1a) | `temporal-parse.test.ts` is new here (C-13). |
| [P1.2](tickets/P1.2.md) | Entity extraction and resolution | L | new | no | G1 (sub-batch G1b) | One isolation test added. |
| [P1.4](tickets/P1.4.md) | Fact follow-up from substrate chunks | M | new | no | G1 (sub-batch G1b) | No change. |
| [P1.6](tickets/P1.6.md) | Batch window on a rented GPU (vLLM) | M | new | no | G1 (sub-batch G1b) | No change. |
| [P1.5](tickets/P1.5.md) | Observations: nightly, incremental consolidation | L | new | no | G1 (sub-batch G1b) | One isolation test added. |
| [P2.1](tickets/P2.1.md) | Four-way recall with fusion and query analysis | M | new | no | G2 | Delivers five leg slots (C-32). |
| [P2.5](tickets/P2.5.md) | Lexical search: German tokenization and term selection | S | new | no | G2 | Additive change only (C-13). |
| [P2.6](tickets/P2.6.md) | Reranker as default after measurement | S | measurement and small change | no | G2 | Limit 6 iterations (C-27). Config files added (C-23). |
| [P2.2](tickets/P2.2.md) | Entity graph layer | M | new | no | G2 | One isolation test added. |
| [P2.3](tickets/P2.3.md) | Time layer | S | new | no | G2 | Additive return value (C-13). |
| [P2.4](tickets/P2.4.md) | Observation layer and answer context | M | new | no | G2 | One isolation test added. |
| [P3.1](tickets/P3.1.md) | Helm chart for Kubernetes (Talos) | M | new | yes | G3 | Soft dependency on P3.4 (C-30). |
| [P3.2](tickets/P3.2.md) | Metrics and coverage display | S | new | no | G3 | Soft dependency on P3.1 (C-30). Access rule for `/metrics` is Q-29. |
| [P3.3](tickets/P3.3.md) | Namespace limit and license model | S | small change after a decision | yes | G3 | Limit 6 iterations (C-27). Pricing page excluded (C-31). |
| [P3.4](tickets/P3.4.md) | Re-embed, backup and restore, admin CLI | M | new | yes (added) | G3 | Added to the security-relevant list. Soft dependency on P1.1 (C-30). One test added. |
| [P3.5](tickets/P3.5.md) | Qdrant option or final removal (conditional) | S | conditional | no | G3 (conditional) | Adapter path under `optional/` (C-07). |

### Security-relevant tickets

Fixed list of spec 3.6: K.1, K.6, K.10, K.11, K.14, P0.8, P3.1, P3.3. Planning may add tickets and does:

- P1.1: it holds the sensitivity gate, the only control that keeps restricted notes away from a remote LLM endpoint.
- P3.4: a backup contains the secrets and the admin token of `/data`, and a restore overwrites data.
- K.20: it adds a native dependency with an install script, changes the base image, and downloads a model at run time that it must verify.
- K.23: it returns memories that the query did not match, and a relation can end in another namespace.
- K.26: a new route sends stored memories to the configured model endpoint and returns model output, and a read token can cause model calls.
- K.25: it stores personal statements about the user as their own kind of memory, and a search returns memories that the query did not rank.

With the five L tickets (K.3, K.7, K.9, P1.2, P1.5) this gives 20 PRs with a second opinion (R2): 13 from the spec, two added in the planning run (P1.1 and P3.4), two added with the retrieval lane (K.20, size L and security-relevant, and K.23, security-relevant) and three added with the answer wave (K.25 and K.26, both size L and security-relevant, and K.27, size L). In the answer wave the stage `second` is also a required stage of every ticket by the routing of the wave, and its model is claude-fable-5-2 (C-48). The maintainer may veto the additions (Q-24). K.17 is size L as the sum of four PRs and gets no second opinion (C-40).

## 4. Dependency graph

Thick arrows mark the critical path. Dotted arrows are soft dependencies added by this plan. Red nodes are on the critical path.

```mermaid
graph TD
  P0_8["P0.8"]
  P0_6["P0.6"]
  K_1["K.1"]
  K_2["K.2"]
  K_3["K.3"]
  K_4["K.4"]
  K_5["K.5"]
  K_6["K.6"]
  K_7["K.7"]
  K_8["K.8"]
  K_9["K.9"]
  K_10["K.10"]
  K_11["K.11"]
  K_12["K.12"]
  K_13["K.13"]
  K_14["K.14"]
  K_15["K.15"]
  K_16["K.16"]
  K_17["K.17"]
  K_18["K.18"]
  K_19["K.19"]
  K_20["K.20"]
  K_21["K.21"]
  K_22["K.22"]
  K_23["K.23"]
  K_24["K.24"]
  K_25["K.25"]
  K_26["K.26"]
  K_27["K.27"]
  P0_1["P0.1"]
  P0_5["P0.5"]
  P0_2["P0.2"]
  P0_4["P0.4"]
  P0_7["P0.7"]
  P1_1["P1.1"]
  P1_3["P1.3"]
  P1_2["P1.2"]
  P1_4["P1.4"]
  P1_6["P1.6"]
  P1_5["P1.5"]
  P2_1["P2.1"]
  P2_5["P2.5"]
  P2_6["P2.6"]
  P2_2["P2.2"]
  P2_3["P2.3"]
  P2_4["P2.4"]
  P3_1["P3.1"]
  P3_2["P3.2"]
  P3_3["P3.3"]
  P3_4["P3.4"]
  P3_5["P3.5"]
  DEC(["maintainer decision"])
  G2(["gate G2"])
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
  K_8 --> K_15
  K_10 --> K_15
  K_11 --> K_15
  K_12 --> K_15
  K_13 --> K_15
  K_14 --> K_15
  K_14 --> K_16
  K_15 --> K_16
  K_12 --> K_17
  K_15 --> K_17
  K_15 --> K_18
  K_15 --> K_19
  K_18 -.-> K_19
  K_18 --> K_20
  K_19 --> K_20
  K_18 --> K_21
  K_18 --> K_22
  K_21 -.-> K_22
  K_19 --> K_23
  K_18 -.-> K_23
  K_18 --> K_24
  K_19 --> K_24
  K_21 --> K_24
  K_22 --> K_24
  K_20 -.-> K_24
  K_23 -.-> K_24
  K_24 --> K_26
  K_24 --> K_25
  K_26 --> K_25
  K_24 --> K_27
  K_26 --> K_27
  K_25 -.-> K_27
  K_8 ==> P0_1
  K_8 --> P0_5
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
  DEC --> P3_3
  G2 --> P3_5
  P2_4 --> G2
  K_3 -. benchmark measurement .-> K_4
  P3_4 -.-> P3_1
  P3_1 -.-> P3_2
  P1_1 -.-> P3_4
  classDef crit fill:#fde2e2,stroke:#c0392b,stroke-width:2px;
  class P0_6,K_1,K_2,K_3,K_5,K_6,K_7,K_8,P0_1,P0_4,P1_1,P1_2,P1_5,P2_1,P2_4 crit;
```

Critical path: P0.6, K.1, K.2, K.3, K.5, K.6, K.7, K.8, P0.1, P0.4, P1.1, P1.2, P1.5, then P2.1 and P2.4. The spec lists the path to gate GS without K.6; K.7 depends on K.6 (C-25). P0.8 runs in parallel to P0.6 and is needed before the first AI review.

Near-critical: K.9, K.10 and K.11 for gate GS; K.13, K.14 and K.15 for gate G0.

| Ticket | Depends on | Soft dependencies (plan) | Unblocks | Critical path | Batch |
|---|---|---|---|---|---|
| P0.8 | none |  |  |  | B1 (sub-batch B1a) |
| P0.6 | none |  | K.1, K.3, P2.6 | yes | B1 (sub-batch B1a) |
| K.1 | P0.6 |  | K.2, K.3, K.4 | yes | B1 (sub-batch B1a) |
| K.2 | K.1 |  | K.3, K.4 | yes | B1 (sub-batch B1b) |
| K.3 | K.1, K.2, P0.6 |  | K.5, P2.5 | yes | B1 (sub-batch B1b) |
| K.4 | K.1, K.2 | K.3 (benchmark: K.4 measures with the B-old embedding endpoint; only the model changes in K.4, RM-3) | K.5, P3.4 |  | B1 (sub-batch B1b) |
| K.5 | K.3, K.4 |  | K.6, P0.4 | yes | GS (sub-batch GSa) |
| K.6 | K.5 |  | K.7, K.9 | yes | GS (sub-batch GSa) |
| K.7 | K.6 |  | K.8, K.9, K.12, K.13, K.14 | yes | GS (sub-batch GSa) |
| K.8 | K.7 |  | K.15, P0.1, P0.5, P0.2 | yes | GS (sub-batch GSb) |
| K.9 | K.6, K.7 |  | K.10, K.11, K.13 |  | GS (sub-batch GSb) |
| K.10 | K.9 |  | K.15 |  | GS (sub-batch GSb) |
| K.11 | K.9 |  | K.12, K.15 |  | GS (sub-batch GSb) |
| K.12 | K.7, K.11 |  | K.15, K.17 |  | B2 |
| K.13 | K.7, K.9 |  | K.14, K.15 |  | B2 |
| K.14 | K.7, K.13 |  | K.15, K.16 |  | B2 |
| K.15 | K.8, K.10, K.11, K.12, K.13, K.14 |  | P3.1, K.16, K.17, K.18, K.19 |  | G0 |
| K.16 | K.14, K.15 |  |  |  | B3 (sub-batch B3a) |
| K.17 | K.12, K.15 |  |  |  | B3 (sub-batches B3a and B3b) |
| K.18 | K.15 |  | K.20, K.21, K.22, K.24 |  | B4 (sub-batch B4a) |
| K.19 | K.15 | K.18 (measurement report) | K.20, K.23, K.24 |  | B4 (sub-batch B4a) |
| K.20 | K.18, K.19; decision D1 (Q-34, approved); entry gate (C-44) |  |  |  | B4 (sub-batch B4c) |
| K.21 | K.18 |  | K.24 |  | B4 (sub-batch B4b) |
| K.22 | K.18 | K.21 (same file) | K.24 |  | B4 (sub-batch B4b) |
| K.23 | K.19 | K.18 (coverage check) |  |  | B4 (sub-batch B4b) |
| K.24 | K.18, K.19, K.21, K.22 | K.20, K.23 | K.25, K.26, K.27 |  | B4 (sub-batch B4c) |
| K.25 | K.24, K.26 |  |  |  | B5 (sub-batch B5b) |
| K.26 | K.24 |  | K.25, K.27 |  | B5 (sub-batch B5a) |
| K.27 | K.24, K.26 | K.25 (same files; gate run and merge after K.25) |  |  | B5 (sub-batch B5b) |
| P0.1 | K.8 |  | P0.2, P0.4, P1.1, P3.2, P3.4 | yes | B2 |
| P0.5 | K.8 |  |  |  | B2 |
| P0.2 | P0.1, K.8 |  | P1.6, P3.1 |  | G0 |
| P0.4 | P0.1, K.5 |  | P1.1, P1.3, P3.4 | yes | G0 |
| P0.7 | none |  |  |  | G0 |
| P1.1 | P0.1, P0.4 |  | P1.2, P1.4, P1.6 | yes | G1 (sub-batch G1a) |
| P1.3 | P0.4 |  | P2.1, P2.3 |  | G1 (sub-batch G1a) |
| P1.2 | P1.1 |  | P1.5, P2.1 | yes | G1 (sub-batch G1b) |
| P1.4 | P1.1 |  | P1.5 |  | G1 (sub-batch G1b) |
| P1.6 | P0.2, P1.1 |  |  |  | G1 (sub-batch G1b) |
| P1.5 | P1.2, P1.4 |  | P2.4 | yes | G1 (sub-batch G1b) |
| P2.1 | P1.2, P1.3 |  | P2.2, P2.3, P2.4 | yes | G2 |
| P2.5 | K.3 |  |  |  | G2 |
| P2.6 | P0.6 |  |  |  | G2 |
| P2.2 | P2.1 |  |  |  | G2 |
| P2.3 | P1.3, P2.1 |  |  |  | G2 |
| P2.4 | P1.5, P2.1 |  |  | yes | G2 |
| P3.1 | P0.2, K.15 | P3.4 |  |  | G3 |
| P3.2 | P0.1 | P3.1; P1.1, P2.1 |  |  | G3 |
| P3.3 | maintainer decision (Q-21); implied by the gate order: K.6 |  |  |  | G3 |
| P3.4 | P0.1, P0.4, K.4 | P1.1 |  |  | G3 |
| P3.5 | gate G2 (measurement) and the maintainer's decision; implied by the gate order: K.3, K.15 |  |  |  | G3 (conditional) |

## 5. Execution order in waves

Rules of spec sections 3.7, 6 and 9: at most three builder agents at once, at most two review runs at once, at most two claude-fable-5-2 runs at once, stack depth at most 3. A ticket starts only when all its dependencies are merged or `ai-approved` below it in the stack. Nothing lands in `main` before the batch approval.

| Wave | Sprint | Tickets | Base | Approval after the wave |
|---|---|---|---|---|
| W0 | Plan | planning (this PR) | `main` | plan review by the maintainer |
| W1 | 1 | P0.6 twice and P0.8 twice (calibration A/B). Three builders at once: both P0.6 runs and one P0.8 run first, the second P0.8 run when a slot is free. | `main` |  |
| W2 | 1 | K.1 twice (calibration A/B) | the chosen P0.6 branch | B1a |
| W3 | 2 | K.2, K.3 (starts with the spike), K.4 | `main` after B1a; K.3 and K.4 move onto K.2 once it is `ai-approved` | B1b (B1 complete) |
| W4 | 3 | K.5 | `main` after B1b |  |
| W5 | 3 | K.6 | stacked on K.5 |  |
| W6 | 3 | K.7 | stacked on K.6 | GSa |
| W7 | 4 | K.8, K.9 | `main` after GSa |  |
| W8 | 4 | K.10, K.11 | stacked on K.9 | GSb (gate GS) |
| W9 | 5 | K.12, K.13, P0.1 | `main` after gate GS |  |
| W10 | 5 | K.14, P0.5 | K.14 stacked on K.13; P0.5 on `main` | B2 |
| W11 | 6 | K.15, P0.7, P0.2, P0.4 | `main` after B2; P0.4 runs in parallel with K.15 (not stacked on it) | gate G0 |
| W12 | 7 | P1.1, P1.3 | `main` after gate G0 | G1a |
| W13 | 7 | P1.2, P1.4, P1.6 | `main` after G1a; P1.4 moves onto P1.2 once it is `ai-approved` |  |
| W14 | 8 | P1.5 | stacked on P1.2 and P1.4 | G1b (gate G1) |
| W15 | 9 | P2.1, P2.5, P2.6 | `main` after gate G1 |  |
| W16 | 9 | P2.2, P2.3, P2.4 | stacked on P2.1 | gate G2 |
| W17 | 10 | P3.4, P3.1, P3.3 (after the decision) | `main` after gate G2 |  |
| W18 | 10 | P3.2, P3.5 (conditional) | P3.2 stacked on P3.1 | gate G3 |
| W19 | 6 | K.16; K.17 parts a, b and c | `main` after K.15 is merged; K.17 part b stacked on part a, part c on part b | B3a (K.16, K.17 parts a and b) |
| W20 | 6 | K.17 part d (part c is rebased) | `main` after B3a; part d stacked on part c | B3b (K.17 parts c and d) |
| W21 | 6 | K.18, K.19 | `main` | B4a |
| W22 | 6 | K.21, K.22, K.23 | `main` after B4a; before that, K.21 and K.22 stacked on K.18 and K.23 stacked on K.19, once the PR below is `ai-approved` | B4b |
| W23 | 6 | K.20 (only after the entry gate; decision D1 is approved) | `main` after B4a |  |
| W24 | 6 | K.24 | `main` after B4b; K.20 below it in the stack if it is `ai-approved` and not merged | B4c |
| W25 | 6 | K.26 | `main` after K.24 is merged | B5a |
| W26 | 6 | K.25, K.27 | `main` after B5a; before that, stacked on K.26 once it is `ai-approved` | B5b |

Notes on the order:

- Waves W4 to W6 are serial, because K.5, K.6 and K.7 form a chain. Free builder slots in these waves go to fix rounds of earlier PRs.
- No wave has two L tickets building at the same time (K.3 in W3, K.7 in W6, K.9 in W7, P1.2 in W13, P1.5 in W14). W26 of the answer wave is the one exception; the note on W26 below gives the reason.
- P0.1 and P0.5 depend on K.8 only. They run alongside K.12 to K.14 and are approved in B2, as the batch table of the spec says (C-25).
- P0.7 has no dependency. It stays with K.15 as in the spec, because both change `ci.yml` and the `Dockerfile`.
- P2.5 depends on K.3 only and P2.6 on P0.6 only. They stay in W15, because their thresholds are measured on the enriched benchmark.
- P0.4 runs in W11 in parallel with K.15 (dependencies P0.1 and K.5 only). The package scope rename is part of K.15; P0.4 rebases if both PRs touch the same paths.
- Whoever is first in a stack wins; the second rebases and reruns the tests. A failed rebase alone is not an iteration.
- W19 and W20 were added after the planning run (section 18). Their numbers are names, not positions: W19 starts as soon as K.15 is merged, next to the replanning after gate G0 and next to W12. They do not block W12, and gate G1 does not wait for them.
- The limits of this section hold across W19, W20 and the waves that run next to them: at most three builders, at most two claude-fable-5-2 runs. K.16 and K.17 take two builder slots at most, because the parts of K.17 are built one after the other. A ticket on the critical path (P1.1) gets the third slot first.
- K.16 changes three source files, in the export paths only: `memory-service.ts` and `adapters/surrealdb.ts` of `packages/core` (the export pager) and `packages/shell/src/http/routes/pmf.ts` (the stream route). It adds two test files. K.17 changes `packages/web/**` and adds `tests/web/design-tokens.test.ts`. They share no file with each other or with W12. P1.2 (W13) also changes `adapters/surrealdb.ts`: whoever is merged first wins, the second rebases.
- W21 to W24 were added for the retrieval lane (section 19). Their numbers are names, not positions: W21 starts as soon as the briefs are on `main`. The lane runs next to whatever other wave is open and does not block a gate.
- The lane builds with claude-fable-5-2 (C-43), and at most two claude-fable-5-2 runs may be open at once. W21 has two builders. W22 has three tickets: two start, the third when a slot is free; K.21 and K.22 go first, because K.24 needs them. K.20 and a W22 ticket may build at the same time within the same limit.
- Files that more than one lane ticket changes: `scripts/benchmark/longmemeval/run.mjs` (K.18, then K.20, K.21, K.22), `docs/benchmarks/longmemeval.md` (all but K.23), `packages/core/src/services/memory-service.ts` (K.19, then K.20 and K.23), `packages/core/src/types/memory.ts` (K.19, K.23), `packages/core/src/adapters/surrealdb.ts` (K.22 changes `create`, K.23 adds a relation query; both in W22). Whoever is approved first wins, the second rebases. P2.1, P2.2 and P2.6 of the spec change some of the same files later (C-42).
- W25 and W26 were added for the answer wave (section 20). Their numbers are names, not positions: W25 starts as soon as the briefs and K.24 are on `main`. The wave runs next to whatever other wave is open and does not block a gate.
- K.26 is built alone and first, because K.25 and K.27 extend the answer service it creates and use the question sets it commits. W26 has two builders, both claude-fable-5-2 (Q-38); with them the limit of two claude-fable-5-2 runs at once is reached, so no other ticket with that builder starts next to W26. The stage `second` of the wave is a claude-fable-5-2 run too (C-48) and counts against the same limit: it starts when a slot is free, which is the case while the builder of that PR waits for its review. If both builders of W26 are running when a PR of the wave is ready for the stage, the stage waits for the first free slot and has priority over a new builder run.
- K.25 and K.27 are both size L, so W26 has two L tickets building at the same time. The rule above is set aside for this wave, for three reasons: both tickets extend the one service of K.26, each in a named part of its own, and neither changes the reply grammar; the limit of two claude-fable-5-2 runs holds; and the paid gate runs are not parallel, because K.27 makes its gate run after K.25 is merged (section 20). Building K.27 only after K.25 would keep the rule and leave a builder slot unused for the whole build of K.25. The load falls on the review: the stage `second` of the two PRs does not run at the same time, because K.27 is ready for it only after K.25 is merged.
- Files that K.25 and K.27 both change: `packages/core/src/services/answer/protocol.ts` and `answer-service.ts`, `packages/core/src/services/memory-service.ts`, `packages/core/src/types/memory.ts`, `packages/core/src/index.ts`, `packages/shell/src/http/routes/answer.ts` and `openapi/paths/answer.ts`, `scripts/benchmark/longmemeval/run.mjs` and its README, `docs/novacortex-docs/api-reference/answer.md`, `docs/benchmarks/longmemeval-gates.md` and `CHANGELOG.md`. The changes are additive: each ticket adds a named part to the protocol text, one option to the service and the route, and its own flags to the harness. The reply grammar of the answer and its parser (`notes.ts`) are K.26's alone: K.26 implements the whole grammar, with entry labels of more than one kind, further labels, a value and a `COMPUTE:` line, and K.25 and K.27 use it without changing it. The merge order is K.25, then K.27: K.27 rebases onto the merged K.25, adds the test of the two tickets together and makes its gate run on the rebased head (section 20). The planner may swap the order with a change of both briefs. P1.4, P1.5, P2.1 and P2.4 of the spec change some of the same files later (C-47).

### Batches and sub-batches

The spec's batches are B1, GS, B2, G0, G1, G2 and G3. Three of them hold dependency chains longer than the allowed stack depth (C-20). Proposed sub-batches, each with its own digest and approval:

| Batch (spec) | Sub-batch | PRs | Longest stack |
|---|---|---|---|
| B1 | B1a | P0.8, P0.6, K.1 | 2 (P0.6, K.1) |
| B1 | B1b | K.2, K.3, K.4 | 2 (K.2, then K.3 or K.4) |
| Gate GS | GSa | K.5, K.6, K.7 | 3 |
| Gate GS | GSb | K.8, K.9, K.10, K.11 | 2 (K.9, then K.10 or K.11) |
| B2 | B2 | K.12, K.13, K.14, P0.1, P0.5 | 2 (K.13, K.14) |
| Gate G0 | G0 | K.15, P0.2, P0.4, P0.7 | 1 (no P0.4 stack on K.15) |
| Gate G1 | G1a | P1.1, P1.3 | 1 |
| Gate G1 | G1b | P1.2, P1.4, P1.6, P1.5 | 3 (P1.2, P1.4, P1.5) |
| Gate G2 | G2 | P2.1 to P2.6 | 2 |
| Gate G3 | G3 | P3.1 to P3.4, conditional P3.5 | 2 (P3.1, P3.2) |
| B3 (added, not in the spec) | B3a | K.16, K.17 parts a and b | 2 (K.17 part a, part b); part c is built on top (depth 3) and approved in B3b |
| B3 (added, not in the spec) | B3b | K.17 parts c and d | 2 (K.17 part c, part d) |
| B4 (added, not in the spec) | B4a | K.18, K.19 | 1 |
| B4 (added, not in the spec) | B4b | K.21, K.22, K.23 | 2 (K.18, then K.21 or K.22; K.19, then K.23), if B4a is not merged yet |
| B4 (added, not in the spec) | B4c | K.20, K.24 | 2 (K.20, K.24) |
| B5 (added, not in the spec) | B5a | K.26 | 1 |
| B5 (added, not in the spec) | B5b | K.25, K.27 | 2 (K.26, then K.25 or K.27), if B5a is not merged yet |

The gate criteria of spec section 10 are evaluated at the last sub-batch of a gate. Replanning starts only after that approval.

B3 is a batch without a gate. It has no gate criteria and no replanning. Its two digests ask for one approval each. If a K.17 part is not `ai-approved` when the rest of B3a is, the digest goes out with what is ready, and the maintainer approves that (approval form of spec 3.7, here: "Approve batch B3a without K.17 part b"). The part then moves to B3b. K.16 does not wait for K.17.

B4 is a batch without a gate as well: no gate criteria, no replanning of its own. Each of its three digests asks for one approval. A ticket that is not `ai-approved` when the rest of its sub-batch is moves to the next digest. K.20 may drop out of B4c without code (C-44); B4c is then K.24 alone. A go-ahead for a paid run is never part of a batch approval (spec 3.7, Q-36).

B5 is a batch without a gate too: no gate criteria, no replanning of its own. It has three digests, each of which asks for one approval: B5a with K.26, then B5b in two parts, K.25 first and K.27 after it, because the gate run of K.27 is made on the head rebased onto the merged K.25 (section 20). The digest of a ticket names its gate result, or `na (paid run not approved)`; whether a PR is merged without a gate result is a decision of the maintainer (Q-37). A go-ahead for a paid gate run is never part of a batch approval (spec 3.7, Q-37).

## 6. Sprint assignment

| Sprint | Content | Approval | Exit |
|---|---|---|---|
| 1 | Planning; calibration A/B of P0.8, P0.6 and K.1 | B1a | Plan accepted. One solution chosen per calibration ticket. B-old recorded, or documented as produced outside the loop. Reviewer calibration passed. Routing decided by the switch rule of spec 6.2. |
| 2 | K.2, K.3, K.4 | B1b (B1 complete) | Port gate and guard exist. Storage spike decided (embedded or second service). Embedding model chosen. |
| 3 | K.5, K.6, K.7 | GSa | REST runs on the shell. First tier 1 with `--target shell`. |
| 4 | K.8, K.9, K.10, K.11 | GSb (gate GS) | Gate GS criteria of spec section 10. Replanning. |
| 5 | K.12, K.13, K.14, P0.1, P0.5 | B2 | UI, clients and migration on the shell. Durable queue. Vault ingest. |
| 6 | K.15, P0.7, P0.2, P0.4 | gate G0 | 40 of 40 test files ported or knowingly deviating. B-new and baseline P0 recorded. Tier 2. Replanning. |
| 6 (follow-up, after K.15 is merged) | K.16, K.17 | B3a, then B3b | Exports are complete and free of duplicates under concurrent salience changes. The web UI uses the brand tokens, has a dark and a light mode and meets WCAG AA. Not part of gate G0. |
| 6 (retrieval lane, after the briefs are merged) | K.18, K.19, then K.21, K.22, K.23, then K.20, K.24 | B4a, B4b, B4c | The evidence coverage of a LongMemEval search is measured without paid calls. A reranker runs before the neighbour turns and can be a local model. The harness has a second answer protocol and a chronological context. The lane result is documented with its configuration; a new headline needs an approved full run. Not part of a gate. |
| 6 (answer wave, after K.24 and the briefs are merged) | K.26, then K.25, K.27 | B5a, B5b | The product answers a question from its memories: with quoted notes, with a refusal only after a check, from the user's stated preferences, and for counts from a dated list. Each of the three changes is measured on a fixed question set of the lane run against a control set; a full run is a separate decision (Q-39). Not part of a gate. |
| 7 | P1.1, P1.3, then P1.2, P1.4, P1.6 | G1a | Enrichment framework and the first steps. |
| 8 | P1.5; full vault enrichment in a batch window | G1b (gate G1) | Gate G1 criteria. Replanning. |
| 9 | P2.1, P2.5, P2.6, then P2.2, P2.3, P2.4 | gate G2 | Gate G2 criteria. Qdrant decision (P3.5). Replanning. |
| 10 | P3.4, P3.1, P3.3, then P3.2, P3.5 | gate G3 | Gate G3 criteria. Deployment acceptance is outside the loop. |

| Ticket | Sprint | Wave | Batch |
|---|---|---|---|
| P0.8 | 1 | W1 | B1 (sub-batch B1a) |
| P0.6 | 1 | W1 | B1 (sub-batch B1a) |
| K.1 | 1 | W2 | B1 (sub-batch B1a) |
| K.2 | 2 | W3 | B1 (sub-batch B1b) |
| K.3 | 2 | W3 | B1 (sub-batch B1b) |
| K.4 | 2 | W3 | B1 (sub-batch B1b) |
| K.5 | 3 | W4 | GS (sub-batch GSa) |
| K.6 | 3 | W5 | GS (sub-batch GSa) |
| K.7 | 3 | W6 | GS (sub-batch GSa) |
| K.8 | 4 | W7 | GS (sub-batch GSb) |
| K.9 | 4 | W7 | GS (sub-batch GSb) |
| K.10 | 4 | W8 | GS (sub-batch GSb) |
| K.11 | 4 | W8 | GS (sub-batch GSb) |
| K.12 | 5 | W9 | B2 |
| K.13 | 5 | W9 | B2 |
| K.14 | 5 | W10 | B2 |
| K.15 | 6 | W11 | G0 |
| K.16 | 6 | W19 | B3 (sub-batch B3a) |
| K.17 | 6 | W19 | B3 (sub-batch B3a; parts c and d: B3b) |
| K.18 | 6 | W21 | B4 (sub-batch B4a) |
| K.19 | 6 | W21 | B4 (sub-batch B4a) |
| K.20 | 6 | W23 | B4 (sub-batch B4c) |
| K.21 | 6 | W22 | B4 (sub-batch B4b) |
| K.22 | 6 | W22 | B4 (sub-batch B4b) |
| K.23 | 6 | W22 | B4 (sub-batch B4b) |
| K.24 | 6 | W24 | B4 (sub-batch B4c) |
| K.25 | 6 | W26 | B5 (sub-batch B5b) |
| K.26 | 6 | W25 | B5 (sub-batch B5a) |
| K.27 | 6 | W26 | B5 (sub-batch B5b) |
| P0.1 | 5 | W9 | B2 |
| P0.5 | 5 | W10 | B2 |
| P0.2 | 6 | W11 | G0 |
| P0.4 | 6 | W11 | G0 |
| P0.7 | 6 | W11 | G0 |
| P1.1 | 7 | W12 | G1 (sub-batch G1a) |
| P1.3 | 7 | W12 | G1 (sub-batch G1a) |
| P1.2 | 7 | W13 | G1 (sub-batch G1b) |
| P1.4 | 7 | W13 | G1 (sub-batch G1b) |
| P1.6 | 7 | W13 | G1 (sub-batch G1b) |
| P1.5 | 8 | W14 | G1 (sub-batch G1b) |
| P2.1 | 9 | W15 | G2 |
| P2.5 | 9 | W15 | G2 |
| P2.6 | 9 | W15 | G2 |
| P2.2 | 9 | W16 | G2 |
| P2.3 | 9 | W16 | G2 |
| P2.4 | 9 | W16 | G2 |
| P3.1 | 10 | W17 | G3 |
| P3.2 | 10 | W18 | G3 |
| P3.3 | 10 | W17 | G3 |
| P3.4 | 10 | W17 | G3 |
| P3.5 | 10 | W18 | G3 (conditional) |

### Sprint 1 in detail

Sprint 1 covers the planning run and the calibration A/B of P0.8, P0.6 and K.1 (spec sections 6.1 and 9).

1. The maintainer reviews and merges this planning PR (Q-30). That merge accepts proposed resolutions and answers marked **with the plan**, including Q-01 (Express). Needed for Sprint 1 builds: Q-02, Q-08, Q-09 and Q-31. Needed before Sprint 2: Q-03, Q-04, Q-05, Q-07.
2. Start four calibration runs, at most three at once: `loop/P0.6-composer-2.5`, `loop/P0.6-grok-4.7`, `loop/P0.8-composer-2.5`, then `loop/P0.8-grok-4.7`. Same brief, same starting state, same iteration limits. P0.6 has priority because it is on the critical path.
3. Until a P0.8 solution exists, builders run the existing checks by hand and report each result (spec section 4). `build` and `typecheck` use the fallback of C-18.
4. Review: both runs of a ticket are reviewed by the same reviewer (grok-4.7, fresh context), blind to the builder model as far as the code allows. The reviewer runs in shadow mode: the maintainer reads both solutions of each ticket in full.
5. Choose one P0.8 solution. Its `loop:ci` produces the CI reports for the P0.6 and K.1 PRs from then on.
6. Choose one P0.6 solution. Run B-old with it (Q-09). If the run is not possible inside the loop, record that in the PR; the baseline is produced outside.
7. Start both K.1 runs from the chosen P0.6 state: `loop/K.1-composer-2.5` and `loop/K.1-grok-4.7`.
8. Digest for sub-batch B1a with the calibration table of spec 6.1 (CI green on first try, review rounds, findings by severity, benchmark delta; resource use only as the tiebreaker). The maintainer approves; merge order P0.8, P0.6, K.1. The losing branches stay for inspection and are not merged.
9. Apply the switch rule of spec 6.2 once and record the result. Calibration passes if the maintainer finds no blocker that the reviewer missed; otherwise the reviewer package is revised and the calibration is repeated on another PR.

## 7. Per-ticket test plan

Checks that apply to every ticket are not repeated in the table: `build`, `typecheck`, `lint`, `unit`, `tests-first`, `authorship`, `secrets`, `scope`, `pr-body`, `verdict`. The column "Additional checks" lists the rest. `bench-t1` has four modes: threshold (a `compare.mjs` threshold), identical (hits equal to the baseline), self-test (P0.6), neutral (identical once a baseline exists). The full list per ticket, with the stop criterion, is in the brief.

| Ticket | Tests to write first (new files) | Ported test files (spec 2.3) | Existing tests extended or kept green | Additional checks | Benchmark threshold |
|---|---|---|---|---|---|
| P0.8 | `tests/loop/authorship.test.ts`<br>`tests/loop/ci.test.ts`<br>`tests/loop/verdict.test.ts`<br>`tests/loop/digest.test.ts` | none |  | deps | Not relevant. |
| P0.6 | `tests/benchmark/score.test.ts`<br>`tests/benchmark/compare.test.ts`<br>`tests/benchmark/determinism.test.ts`<br>`tests/benchmark/no-leak.test.ts`<br>`tests/benchmark/adapters.test.ts` | none |  | bench-t1 (self-test), deps | Self-test: tier mini twice on the same state, identical hits. |
| K.1 | `tests/shell/config.test.ts`<br>`tests/shell/bootstrap.test.ts`<br>`tests/shell/health.test.ts`<br>`tests/repo/root-scripts.test.ts`<br>`tests/repo/compose.test.ts` | none |  | bench-t1 (neutral), deps, container | Not relevant. Regression protection: tier 0 and the existing tests keep running unchanged while they are not ported. |
| K.2 | `tests/port/guard.test.ts`<br>`tests/port/gate.test.ts` | none |  | port-gate, bench-t1 (neutral), deps | Not relevant. |
| K.3 | `tests/core/vector-store.contract.test.ts` | `tests/core/connection-manager.test.ts` (7)<br>`tests/core/semantic-search.test.ts` (2)<br>`tests/core/hybrid-search.test.ts` (1)<br>`tests/core/hybrid-retrieval.test.ts` (4)<br>`tests/core/sparse-text.test.ts` (10)<br>`tests/core/temporal-read-path.test.ts` (6) |  | port-gate, bench-t1 (threshold), deps | Tier 1 with the SurrealDB store against B-old: total at least B-old minus 1, no question type loses more than 1 hit. Search latency p95 at most +30 percent. LongMemEval subset of 50 as smoke test: no drop of more than 12 points. |
| K.4 | `tests/core/embedding-local.test.ts`<br>`tests/shell/dimension-probe.test.ts` | `tests/core/embedding-service.test.ts` (6) |  | port-gate, bench-t1 (threshold), deps, container | Tier 1: total not below B-old minus 1. Embedding throughput at least 20 chunks per second on CPU (assumption). |
| K.5 | `tests/core/embedding-paths.test.ts`<br>`tests/core/decay.test.ts` | `tests/core/memory-types.test.ts` (4)<br>`tests/core/env-config.test.ts` (7)<br>`tests/core/context-expansion.test.ts` (3)<br>`tests/core/decay-persistence.test.ts` (1)<br>`tests/core/intelligence-service.test.ts` (9)<br>`tests/core/llm-service.test.ts` (10)<br>`tests/core/rerank-service.test.ts` (4) |  | port-gate, regression, bench-t1 (threshold) | Tier 1 must not fall below B-old minus 1. |
| K.6 | `tests/api/namespace-limit.test.ts`<br>`tests/api/cors.test.ts`<br>`tests/api/health-privacy.test.ts` | `tests/api/auth-middleware.test.ts` (11)<br>`tests/api/auth-routes.test.ts` (6)<br>`tests/api/token-service.test.ts` (26)<br>`tests/api/license.test.ts` (9)<br>`tests/api/tier-rate-limit.test.ts` (5)<br>`tests/api/security.test.ts` (6) |  | port-gate, regression, bench-t1 (neutral), deps | Not relevant. |
| K.7 | `tests/api/pmf-namespace.test.ts`<br>`tests/repo/loc.test.ts`<br>`tests/api/namespace-isolation.test.ts`<br>`tests/api/route-inventory.test.ts` | `tests/api/api-integration.test.ts` (21)<br>`tests/api/pmf-import-export.test.ts` (4)<br>`tests/api/v101-fixes.test.ts` (8)<br>`tests/api/v11-features.test.ts` (5)<br>`tests/api/v111-fixes.test.ts` (4) | `tests/api/namespace-limit.test.ts` | port-gate, regression, bench-t1 (threshold), deps | Tier 1 through the REST adapter: not below B-old minus 1. |
| K.8 | `tests/api/processor-idempotent.test.ts` | `tests/api/ingest-route.test.ts` (8)<br>`tests/api/knowledge-upload.test.ts` (3)<br>`tests/api/webhooks.test.ts` (5) | `tests/shell/config.test.ts` | port-gate, regression, bench-t1 (neutral) | Not relevant. |
| K.9 | `tests/mcp/embedding-on.test.ts`<br>`tests/mcp/namespace-isolation.test.ts`<br>`tests/mcp/scopes.test.ts`<br>`tests/mcp/errors.test.ts`<br>`tests/mcp/readme-snippet.test.ts`<br>`tests/mcp/audit.test.ts` | `tests/mcp/tool-handler.test.ts` (4) | `tests/api/namespace-limit.test.ts` | port-gate, regression, bench-t1 (threshold), deps | Tier 1 through the MCP adapter: total not below the REST value of K.7 minus 1. |
| K.10 | `tests/mcp/session-context.test.ts`<br>`tests/mcp/session-persistence.test.ts` | none |  | port-gate, regression, bench-t1 (neutral) | Not relevant. |
| K.11 | `tests/docs/quickstart-smoke.test.ts`<br>`tests/repo/names.test.ts` | `tests/api/setup-flow.test.ts` (3) |  | port-gate, regression, bench-t1 (neutral), container | Not relevant. |
| K.12 | `tests/web/smoke.test.ts` | `tests/e2e/web-proxy.test.ts` (13) |  | port-gate, regression, bench-t1 (neutral), deps, container | Not relevant. |
| K.13 | `tests/repo/versions.test.ts` | `tests/cli/e2e-cli-flow.test.ts` (5)<br>`tests/cli/http-client.test.ts` (5)<br>`tests/cli/profile-store.test.ts` (6)<br>`tests/sdk/sdk-js.test.ts` (4)<br>`tests/adapters/langgraph-store.test.ts` (9)<br>`tests/adapters/vercel-ai.test.ts` (9)<br>`tests/hook/claude-code-hook.test.ts` (4) |  | port-gate, regression, bench-t1 (neutral), deps | Not relevant. |
| K.14 | `tests/migration/legacy-fixture.test.ts` | `tests/api/migration.test.ts` (2)<br>`tests/cli/migrations.test.ts` (6) |  | port-gate, regression, bench-t1 (threshold) | Tier 1 after migrating a test vault: same hits as after a direct import. |
| K.15 | `tests/repo/cleanup.test.ts` | none | `tests/repo/names.test.ts` | port-gate, regression, bench-t1 (threshold), deps, container | Tier 1 against B-old: total at least B-old minus 1. After this ticket B-new is measured with the same command as B-old (P0.6). |
| K.16 | `tests/core/export-ordering.test.ts`<br>`tests/api/export-stream-ordering.test.ts` | none | guard: `tests/api/api-integration.test.ts`, `tests/api/v101-fixes.test.ts`, `tests/api/v11-features.test.ts`, `tests/api/v111-fixes.test.ts`, `tests/core/temporal-read-path.test.ts`, `tests/migration/legacy-fixture.test.ts` | port-gate (guard), regression, bench-t1 (neutral) | Not relevant. |
| K.17 | `tests/web/design-tokens.test.ts` (created in part a, grows in parts b, c and d) | none | `tests/web/smoke.test.ts`<br>`tests/e2e/web-proxy.test.ts` (both unchanged) | port-gate (guard), regression, bench-t1 (neutral) | Not relevant. |
| K.18 | `tests/benchmark/lme-coverage.test.ts` | none | `tests/benchmark/determinism.test.ts` (unchanged) | regression, bench-t1 (neutral) | Records the coverage baseline of the gate set (`coverage-baseline.json`). No paid call. |
| K.19 | `tests/core/recall-rerank-stage.test.ts` | none | guard: `tests/core/rerank-service.test.ts`, `tests/core/context-expansion.test.ts`, `tests/core/temporal-read-path.test.ts`, `tests/core/hybrid-search.test.ts`, `tests/core/hybrid-retrieval.test.ts`, `tests/core/semantic-search.test.ts` | port-gate (guard), regression, bench-t1 (neutral) | Gate set without a reranker equals the coverage baseline. Measurement report with the two candidate models for K.20. |
| K.20 | `tests/core/rerank-local.test.ts` | none | `tests/shell/config.test.ts` (extended)<br>`tests/core/embedding-local.test.ts` (one assertion)<br>guard: `tests/core/rerank-service.test.ts`, `tests/core/embedding-service.test.ts`, `tests/core/context-expansion.test.ts` | port-gate (guard), regression, bench-t1 (identical), deps, container | Entry gate on the gate set before any code (C-44). After the build: coverage as through the HTTP provider, p95 at most 400 ms above the run without a reranker, memory limits of the brief. |
| K.21 | `tests/benchmark/lme-protocol.test.ts` | none | `tests/benchmark/determinism.test.ts` (unchanged) | regression, bench-t1 (neutral) | Free: gate set equals the coverage baseline. Paid, only with the go-ahead (Q-36): preference questions at least 50 percent, at most one abstention question lost; otherwise `na (paid run not approved)`. |
| K.22 | `tests/benchmark/lme-context.test.ts`<br>`tests/core/source-timestamp.test.ts` | none | `tests/benchmark/determinism.test.ts` (unchanged)<br>guard: `tests/core/temporal-read-path.test.ts`, `tests/core/hybrid-search.test.ts`, `tests/core/hybrid-retrieval.test.ts`, `tests/core/semantic-search.test.ts`, `tests/core/context-expansion.test.ts`, `tests/core/intelligence-service.test.ts`, `tests/core/decay-persistence.test.ts`, `tests/migration/legacy-fixture.test.ts` | port-gate (guard), regression, bench-t1 (neutral) | Free: gate set equals the coverage baseline, and every returned memory of a dated session carries the session date as its source time. Paid, only with the go-ahead (Q-36): temporal-reasoning at least 3 points above the rank order, multi-session at most 2 points below; otherwise `na (paid run not approved)`. |
| K.23 | `tests/core/relation-expansion.test.ts` | none | `tests/api/namespace-isolation.test.ts` (extended)<br>guard: `tests/core/context-expansion.test.ts`, `tests/core/temporal-read-path.test.ts`, `tests/core/intelligence-service.test.ts`, `tests/core/hybrid-search.test.ts`, `tests/core/hybrid-retrieval.test.ts`, `tests/core/semantic-search.test.ts` | port-gate (guard), regression, bench-t1 (neutral) | Gate set equals the coverage baseline. Latency limits of the brief. |
| K.24 | `tests/benchmark/lme-results.test.ts` | none | `tests/benchmark/no-leak.test.ts`, `tests/repo/names.test.ts` (unchanged) | regression, bench-t1 (neutral) | Free: full coverage run over 500 questions. Paid, only with the go-ahead (Q-36): the full run, reported as measured; the headline changes only from 86.0 percent overall and without a loss of more than 2 points on a question type. |
| K.25 | `tests/core/profile-extraction.test.ts`<br>`tests/core/profile-search.test.ts`<br>`tests/api/profile-route.test.ts`<br>`tests/mcp/profile-search.test.ts`<br>`tests/benchmark/lme-profile.test.ts` | none | `tests/core/answer-service.test.ts` (extended)<br>`tests/core/vector-store.contract.test.ts` (extended)<br>`tests/core/answer-reply-grammar.test.ts`, `tests/benchmark/lme-gate-records.test.ts`, `tests/benchmark/lme-results.test.ts` (unchanged)<br>guard: `tests/core/context-expansion.test.ts`, `tests/core/intelligence-service.test.ts`, `tests/core/temporal-read-path.test.ts`, `tests/core/hybrid-search.test.ts`, `tests/core/hybrid-retrieval.test.ts`, `tests/core/semantic-search.test.ts`, `tests/api/ingest-route.test.ts`, `tests/mcp/tool-handler.test.ts` | port-gate (guard), regression, bench-t1 (neutral) | Free: gate set equals the coverage baseline; latency limits and extraction estimate of the brief. Paid, only with the go-ahead (Q-37): at least 20 of the 30 preference questions and at least 6 more than the gate record of the merged K.26 for the same questions, at least 57 of the 60 control questions, no cut context, and a record with the source hash of the head; otherwise `na (paid run not approved)`. |
| K.26 | `tests/core/answer-service.test.ts`<br>`tests/core/answer-reply-grammar.test.ts`<br>`tests/api/answer-route.test.ts`<br>`tests/mcp/answer-guidance.test.ts`<br>`tests/benchmark/lme-answer-service.test.ts`<br>`tests/benchmark/lme-gate-records.test.ts`<br>`tests/benchmark/lme-subsets.test.ts` | none | `tests/benchmark/lme-protocol.test.ts`, `tests/benchmark/lme-results.test.ts`, `tests/benchmark/determinism.test.ts`, `tests/api/route-inventory.test.ts` (unchanged)<br>guard: `tests/core/llm-service.test.ts`, `tests/core/intelligence-service.test.ts`, `tests/api/ingest-route.test.ts`, `tests/mcp/tool-handler.test.ts` | port-gate (guard), regression, bench-t1 (neutral) | Free: the set sizes that `subsets.mjs` derives from the result file of K.24 equal the expected ones (30, 30, 32, 28, 60), and the context check reports no cut context for the 155 questions. Paid, only with the go-ahead (Q-37): at least 12 of the 32 wrongly refused questions, at least 26 of the 30 abstention questions, at least 57 of the 60 control questions, net gain at least 8 with each question counted once, no cut context, and a record with the source hash of the head; the preference questions and the wrong multi-session answers run without a threshold, as the baseline of K.25 and the reference for K.27; otherwise `na (paid run not approved)`. |
| K.27 | `tests/core/multi-query-search.test.ts`<br>`tests/core/answer-aggregation.test.ts`<br>`tests/api/answer-decompose.test.ts`<br>`tests/benchmark/lme-decompose.test.ts` | none | the tests of K.26 for the answer service, the reply grammar, the route, the harness and the gate records, and `tests/benchmark/lme-results.test.ts` (unchanged); `packages/core/src/services/answer/notes.ts` unchanged (a review check with `git diff --quiet`, not a test)<br>guard: `tests/core/context-expansion.test.ts`, `tests/core/hybrid-search.test.ts`, `tests/core/hybrid-retrieval.test.ts`, `tests/core/semantic-search.test.ts`, `tests/core/temporal-read-path.test.ts`, `tests/core/llm-service.test.ts`, `tests/mcp/tool-handler.test.ts` | port-gate (guard), regression, bench-t1 (neutral) | Free: gate set equals the coverage baseline; latency limit of the brief. Paid, only with the go-ahead (Q-37): made on the head rebased onto the merged K.25: of the 28 wrong multi-session answers of the lane run at least 8, and at least 4 more than a baseline pass on the base commit for the same questions, in the better of two variants, at least 57 of the 60 control questions in the same variant, no cut context, and records with the source hash of the head and of the base; otherwise `na (paid run not approved)`. |
| P0.1 | `tests/core/job-queue.test.ts`<br>`tests/api/ingest-durability.test.ts` | none | `tests/api/ingest-route.test.ts` | port-gate, regression, bench-t1 (identical) | No benchmark influence expected. Tier 1 must stay identical to the baseline (0 hits lost). |
| P0.5 | `tests/api/chunking.test.ts`<br>`tests/api/documents.test.ts`<br>`tests/cli/sync.test.ts` | none |  | regression, bench-t1 (threshold) | First full tier full run in substrate mode: record baseline P0. Lower bound 30/40. First indexing of the full internal corpus in at most 10 minutes; otherwise escalate or check parallelism. |
| P0.2 | `tests/worker/drain.test.ts`<br>`tests/api/no-duplicate-processor.test.ts` | none | `tests/repo/compose.test.ts` | regression, bench-t1 (identical), deps, container | Tier 1 unchanged. |
| P0.4 | `tests/core/enrichment-schema.test.ts`<br>`tests/core/enrichment-versions.test.ts`<br>`tests/api/pmf-v12.test.ts` | none | `tests/api/pmf-import-export.test.ts`<br>`tests/core/memory-types.test.ts`<br>`tests/core/temporal-read-path.test.ts` | port-gate, regression, bench-t1 (identical) | Tier 1 unchanged (the schema must not change search). |
| P0.7 | `tests/repo/notice.test.ts` | none |  | regression, bench-t1 (neutral), container | Not relevant. |
| P1.1 | `tests/core/enrichment-runner.test.ts`<br>`tests/core/llm-profiles.test.ts` | none | `tests/core/llm-service.test.ts`<br>`tests/shell/config.test.ts` | port-gate, regression, bench-t1 (identical) | Tier 1 unchanged. |
| P1.3 | `tests/core/event-time.test.ts`<br>`tests/api/write-latency.test.ts`<br>`tests/core/temporal-parse.test.ts` | none | `tests/core/sparse-text.test.ts` | port-gate, regression, bench-t1 (threshold) | Benchmark T type stays 10/10 (tier 1 and full). |
| P1.2 | `tests/core/normalize-name.test.ts`<br>`tests/core/entity-resolver.test.ts`<br>`tests/api/entities.test.ts`<br>`tests/core/entity-step.test.ts` | none |  | regression, bench-t1 (threshold) | With the vault: gold set of 60 reviewed pairs, precision at least 95 percent, recall at least 80 percent. The enriched benchmark must not regress (the retrieval layer comes in P2.2). |
| P1.4 | `tests/core/facts-step.test.ts` | none | `tests/api/ingest-route.test.ts`<br>`tests/core/intelligence-service.test.ts` | port-gate, regression, bench-t1 (threshold) | No drop in the benchmark (tier 1 and full). |
| P1.6 | `tests/worker/window.test.ts`<br>`tests/cli/enrich.test.ts` | none |  | regression, bench-t1 (neutral) | Throughput measurement outside the loop: at least 600 sections per hour, otherwise escalate (the target is a hypothesis). |
| P1.5 | `tests/core/observations.test.ts`<br>`tests/api/observations-asof.test.ts` | none | `tests/shell/config.test.ts`<br>`tests/api/v11-features.test.ts` | port-gate, regression, bench-t1 (threshold) | No drop in the benchmark. Quality by a sample of 20 observations (evidence present and supports the statement), reviewed by the maintainer. |
| P2.1 | `tests/core/recall-fallback.test.ts`<br>`tests/core/recall-fusion.test.ts` | none |  | regression, bench-t1 (threshold) | Tier 1 and full: total at least the baseline; from here on with enrichment at least 35/40. |
| P2.5 | none | none | `tests/core/sparse-text.test.ts`<br>`tests/core/hybrid-retrieval.test.ts` | port-gate, regression, bench-t1 (threshold) | Benchmark F type at least 10/11, P type at least 8/10, p95 latency unchanged. |
| P2.6 | none | none | `tests/core/rerank-service.test.ts`<br>`tests/shell/config.test.ts`<br>`tests/repo/compose.test.ts` | port-gate, regression, bench-t1 (threshold), container | Rerank on: at least +1 hit in the full benchmark at no more than +300 ms p95; otherwise the default stays off. The result is documented either way. |
| P2.2 | `tests/core/entity-leg.test.ts` | none |  | regression, bench-t1 (threshold) | Full enriched benchmark: Z type at least 8/9, total at least 35/40. An interim 7/9 is enough for the PR if the remaining iterations demonstrably depend on entity quality (P1.2). |
| P2.3 | `tests/core/time-leg.test.ts` | none | `tests/core/temporal-parse.test.ts`<br>`tests/core/sparse-text.test.ts` | port-gate, regression, bench-t1 (threshold) | Benchmark T type stays 10/10. LongMemEval temporal-reasoning at least 85 percent, proven only in the full run at the gate; in the PR: no drop in the subset. |
| P2.4 | `tests/core/observation-leg.test.ts`<br>`tests/mcp/recall-include.test.ts` | none | `tests/mcp/tool-handler.test.ts` | port-gate, regression, bench-t1 (threshold) | Full LongMemEval at the gate: single-session-preference at least 40 percent, multi-session at least 78 percent. The preference category has only 30 questions, so the noise is at least plus or minus 9 points. Benchmark: no drop. |
| P3.1 | `tests/deploy/helm-render.test.ts` | none |  | regression, bench-t1 (threshold), container | After a restore on kind, tier 1 returns the same hits as before the backup (see P3.4). |
| P3.2 | `tests/api/metrics.test.ts` | none |  | regression, bench-t1 (neutral) | Not relevant. |
| P3.3 | none | none | `tests/api/license.test.ts`<br>`tests/api/namespace-limit.test.ts` | port-gate, regression, bench-t1 (neutral) | Not relevant. |
| P3.4 | `tests/cli/admin-reembed.test.ts`<br>`tests/cli/admin-backup-restore.test.ts` | none |  | regression, bench-t1 (threshold) | Tier 1 after a restore: identical hits as before. |
| P3.5 | none | none | `tests/core/vector-store.contract.test.ts`<br>`tests/shell/config.test.ts` | regression, bench-t1 (threshold) | Qdrant stays only if it brings at least 2 hits in the benchmark or at least 5 percent p95 latency advantage at gate G2. |

Rules for all tests:

- The first commit of a branch holds the tests only and is red for the right reason.
- A ported file changes only in import paths, boot helpers, fixture locations and base URL. A file from an earlier ticket may grow, never shrink.
- A test with time-dependent behaviour uses an injected clock.
- A test never needs the network, the vault or a paid endpoint. Fixtures are synthetic.
- Every new read path gets a test that a second namespace never appears. Every new write path gets a test that a vector exists afterwards.
- A threshold that depends on the machine is measured as a comparison inside one run.

### 7.3 Proposed known deviations

Changes to `knownDeviations` are never part of a batch; each entry needs the maintainer's explicit approval before the builder changes the assertion (Q-07).

| Id | File | Ticket | Deviation | Origin |
|---|---|---|---|---|
| KD-1 | `tests/mcp/tool-handler.test.ts` | K.9 | Embeddings are switched on. The setup line that deletes `OPENAI_API_KEY` goes away and the expectation `reEmbedded` changes from `false` to `true`. | Spec section 2.2 rule 3 (Q-07). |
| KD-2 | `tests/core/hybrid-retrieval.test.ts` | K.3 | The suite "hybrid migration (integration)" upgrades a Qdrant collection that has no sparse vectors. Without Qdrant there is nothing to upgrade. Proposal: retire this suite; `migrateToHybrid()` stays as a no-op that reports `alreadyHybrid: true`; the other tests of the file stay unchanged. | C-11; **explicit maintainer approval required** before K.3 changes the assertion. |
| KD-3 | `tests/core/env-config.test.ts` | K.15 | All seven tests pin `SURREALDB_*` and `QDRANT_*` resolution, which the shell config replaces. Proposal: K.5 leaves `env-config.ts` and this test untouched and green; K.15 retires both. Counterpart: `tests/shell/config.test.ts` (K.1). | C-11; **explicit maintainer approval required** before K.15 retires the file. |

The deviation the spec names for `tests/api/license.test.ts` is not needed: the file has no assertion on the limit 1 (C-10).

### 7.4 Support files under `tests/`

`tests/` holds 44 tracked files: the 40 port-manifest test files and these four support files. K.2 lists them in a separate manifest block (C-38).

| File | Owner ticket | Role on `main` |
|---|---|---|
| `tests/vitest.config.ts` | K.1 adapts (alias, includes); K.15 finalizes | Aliases `@memory-stack/core` to `packages/core/dist/index.js`; `fileParallelism: false`. |
| `tests/globalSetup.ts` | K.2 replaces its role with `tests/helpers/shell-server.ts`; K.15 removes | Creates an admin token through the legacy `TokenService` when a live API answers. |
| `tests/helpers/test-server.ts` | K.2 adds `shell-server.ts` next to it; K.6 adapts; K.15 removes | `buildTestApp` and `jsonRequest`, Express-typed. |
| `tests/helpers/fake-surreal.ts` | stays through the port (K.6, K.8 keep using it) | In-memory fake used by token, security and webhook tests. |

## 8. Port manifest draft

All 40 files exist on `main` under the names of spec section 2.3. Each is mapped to exactly one ticket. The column "Ticket" is the mapping of the spec and is binding for K.2. The column "Proposed" shows the three changes of C-09, which take effect only if the maintainer accepts Q-05.

"Live" is the number of tests in the file that cannot run on `main` without the legacy stack. For `tests/e2e/web-proxy.test.ts` it is the number of tests that pass without asserting.

| No | Test file | Tests | Live | Ticket | Proposed | Module under test on `main` |
|---|---|---|---|---|---|---|
| 1 | `tests/core/connection-manager.test.ts` | 7 | 0 | K.3 |  | `@memory-stack/core`: `ConnectionManager` |
| 2 | `tests/core/semantic-search.test.ts` | 2 | 2 | K.3 |  | `@memory-stack/core`: `MemoryService.searchByText` |
| 3 | `tests/core/hybrid-search.test.ts` | 1 | 1 | K.3 |  | `@memory-stack/core`: `MemoryService` |
| 4 | `tests/core/hybrid-retrieval.test.ts` | 4 | 4 | K.3 |  | `@memory-stack/core`: `MemoryService`; Qdrant client in the setup |
| 5 | `tests/core/sparse-text.test.ts` | 10 | 0 | K.3 |  | `@memory-stack/core`: `buildSparseVector`, `tokenizeForSparse`, `parseTemporalQuery` |
| 6 | `tests/core/temporal-read-path.test.ts` | 6 | 6 | K.3 |  | `@memory-stack/core`: `MemoryService` (supersedes, `asOf`, PMF v1.1) |
| 7 | `tests/core/embedding-service.test.ts` | 6 | 0 | K.4 |  | `@memory-stack/core`: `EmbeddingService` |
| 8 | `tests/core/memory-types.test.ts` | 4 | 0 | K.5 |  | `@memory-stack/core`: `MemoryType`, `RelationType` |
| 9 | `tests/core/env-config.test.ts` | 7 | 0 | K.5 |  | `@memory-stack/core`: `resolveSurrealConfig`, `resolveQdrantConfig`, `CONFIG_DEFAULTS` |
| 10 | `tests/core/context-expansion.test.ts` | 3 | 3 | K.5 |  | `@memory-stack/core`: `MemoryService`; Qdrant client in the setup |
| 11 | `tests/core/decay-persistence.test.ts` | 1 | 1 | K.5 |  | `@memory-stack/core`: `MemoryService.updateMemory` |
| 12 | `tests/core/intelligence-service.test.ts` | 9 | 2 | K.5 |  | `@memory-stack/core`: `IntelligenceService`, `MemoryService` |
| 13 | `tests/core/llm-service.test.ts` | 10 | 0 | K.5 |  | `@memory-stack/core`: `LLMService` |
| 14 | `tests/core/rerank-service.test.ts` | 4 | 0 | K.5 |  | `@memory-stack/core`: `RerankService` |
| 15 | `tests/api/auth-middleware.test.ts` | 11 | 0 | K.6 |  | `packages/api/src/middleware/auth.ts`, `services/token-service.ts` |
| 16 | `tests/api/auth-routes.test.ts` | 6 | 0 | K.6 |  | `routes/auth.ts`, `routes/tokens.ts` through `tests/helpers/test-server.ts` |
| 17 | `tests/api/token-service.test.ts` | 26 | 0 | K.6 |  | `services/token-service.ts` |
| 18 | `tests/api/license.test.ts` | 9 | 0 | K.6 |  | `services/license.ts` |
| 19 | `tests/api/tier-rate-limit.test.ts` | 5 | 0 | K.6 |  | `middleware/auth.ts` (`tierRateLimit`) on `express()` |
| 20 | `tests/api/security.test.ts` | 6 | 0 | K.6 |  | `routes/setup.ts`, `routes/auth.ts`, `routes/tokens.ts`, `services/token-service.ts` |
| 21 | `tests/api/api-integration.test.ts` | 21 | 21 | K.7 |  | running REST API (`packages/api/src/index.ts`, `routes/memories.ts`) |
| 22 | `tests/api/pmf-import-export.test.ts` | 4 | 0 | K.7 |  | none (format detection logic inside the test) |
| 23 | `tests/api/v101-fixes.test.ts` | 8 | 8 | K.7 |  | running REST API |
| 24 | `tests/api/v11-features.test.ts` | 5 | 5 | K.7 | K.8 | running REST API, including `POST /processor/run` |
| 25 | `tests/api/v111-fixes.test.ts` | 4 | 4 | K.7 |  | running REST API |
| 26 | `tests/api/ingest-route.test.ts` | 8 | 0 | K.8 |  | `routes/ingest.ts` |
| 27 | `tests/api/knowledge-upload.test.ts` | 3 | 0 | K.8 |  | `lib/validation.ts` (`checkBodySize`) |
| 28 | `tests/api/webhooks.test.ts` | 5 | 0 | K.8 |  | `services/webhooks.ts` |
| 29 | `tests/mcp/tool-handler.test.ts` | 4 | 4 | K.9 |  | `packages/mcp-server/src/tools.ts` (`ToolHandler`) with `MemoryService` |
| 30 | `tests/api/setup-flow.test.ts` | 3 | 0 | K.11 |  | `routes/setup.ts` |
| 31 | `tests/e2e/web-proxy.test.ts` | 13 | 13 | K.12 |  | running web UI (`WEB_URL`) and its `/api/v1` proxy; returns early if unreachable |
| 32 | `tests/cli/e2e-cli-flow.test.ts` | 5 | 0 | K.13 |  | `packages/cli/dist/index.js` (spawned) with the setup, auth and tokens routes |
| 33 | `tests/cli/http-client.test.ts` | 5 | 0 | K.13 |  | `packages/cli/src/client/http.ts` |
| 34 | `tests/cli/profile-store.test.ts` | 6 | 0 | K.13 |  | `packages/cli/src/config/profile-store.ts` |
| 35 | `tests/sdk/sdk-js.test.ts` | 4 | 4 | K.13 |  | `packages/sdk-js/dist/index.js` against the running REST API |
| 36 | `tests/adapters/langgraph-store.test.ts` | 9 | 0 | K.13 |  | `packages/langgraph/src/index.ts` |
| 37 | `tests/adapters/vercel-ai.test.ts` | 9 | 0 | K.13 |  | `packages/vercel-ai/src/index.ts` |
| 38 | `tests/hook/claude-code-hook.test.ts` | 4 | 0 | K.13 |  | `packages/claude-code-hook/src/index.ts` |
| 39 | `tests/api/migration.test.ts` | 2 | 0 | K.14 | K.7 | `routes/admin.ts` (`POST /admin/migrate`) |
| 40 | `tests/cli/migrations.test.ts` | 6 | 0 | K.14 | K.13 | `packages/cli/src/lib/migrations.ts` (converters for other formats) |
| | Sum | 265 | 78 | | | |

| Ticket | Files (spec) | Tests (spec) | Files (proposed) | Tests (proposed) |
|---|---|---|---|---|
| K.3 | 6 | 30 | 6 | 30 |
| K.4 | 1 | 6 | 1 | 6 |
| K.5 | 7 | 38 | 7 | 38 |
| K.6 | 6 | 63 | 6 | 63 |
| K.7 | 5 | 42 | 5 | 39 |
| K.8 | 3 | 16 | 4 | 21 |
| K.9 | 1 | 4 | 1 | 4 |
| K.11 | 1 | 3 | 1 | 3 |
| K.12 | 1 | 13 | 1 | 13 |
| K.13 | 7 | 42 | 8 | 48 |
| K.14 | 2 | 8 | 0 | 0 |
| Sum | 40 | 265 | 40 | 265 |

K.1, K.2, K.10 and K.15 have no ported file and add their own tests. K.16 and K.17 were added after the port; they have no manifest module and add their own tests. The same holds for K.18 to K.24 and for K.25 to K.27.

Draft of the other manifest fields:

- `knownDeviations`: KD-1 (`tests/mcp/tool-handler.test.ts`, Q-07), KD-2 (`tests/core/hybrid-retrieval.test.ts`, K.3, explicit approval), KD-3 (`tests/core/env-config.test.ts`, K.15, explicit approval). See section 7.3. One assertion of `tests/api/api-integration.test.ts` may still need a separate entry (C-12).
- `knownGaps`: ingest jobs are in memory from K.8 until P0.1.
- `needsLiveStack`: true for the 14 files with a "Live" number above 0 (13 need the legacy stack, `tests/e2e/web-proxy.test.ts` needs a running UI), until their ticket ports them.
- Boot helpers that change with the port, not listed as tests: `tests/globalSetup.ts`, `tests/vitest.config.ts`, `tests/helpers/test-server.ts`, `tests/helpers/fake-surreal.ts`.
- Outside the manifest: `packages/sdk-python/tests/` (pytest, two test files). K.13 runs them and reports the result.

## 9. Gates

The criteria are those of spec section 10. This table adds where each criterion is produced.

| Gate | Last sub-batch | Produced by | Needs outside work |
|---|---|---|---|
| GS | GSb | port gates of K.3 to K.11; parity run of K.7 with `--target shell`; regression set complete after K.10; smoke test of K.11 | B-old (Q-09); a container run for the 10-minute criterion (Q-08) |
| G0 | G0 | `port:gate --all` in K.15; two identical harness runs; B-new and baseline P0 (C-28) | tier 2 on the full corpus; full LongMemEval (Q-10) |
| G1 | G1b | tests of P1.1 to P1.6; rerun with 0 LLM calls | entity gold set; batch window on a GPU endpoint; sample of 20 observations |
| G2 | G2 | thresholds of P2.1 to P2.6 | enriched tier 2; full LongMemEval (Q-26); hold-out (Q-17); Qdrant decision |
| G3 | G3 | helm lint, kubeconform, kind smoke; backup and restore | acceptance on the cluster (Q-27) |

Never part of a batch, always a separate approval: pricing page, release, tag, publication, paid benchmark runs, changes to `knownDeviations`, deployment acceptance on Kubernetes (Talos).

## 10. Risks

### Technical

| Id | Risk | Affected | Mitigation |
|---|---|---|---|
| RT-1 | Embedded SurrealDB with HNSW and full-text search does not run, or is not stable, in the container. | K.3, P3.1 | Spike of at most 3 iterations before any other K.3 work. Fallback: SurrealDB as a second service in the same Compose file behind the same `VectorStore` interface. The connection manager supports both modes from the start. |
| RT-2 | Nearest-neighbour search and the namespace filter interact: a filter after the cut returns too few hits or the wrong ones. | K.3, K.7, K.9 | A contract test with two namespaces of very different size. Namespace isolation is part of the store contract and of the regression set. |
| RT-3 | The vector index is slow to come back after a restart, or the p95 at 5,000 entries misses 150 ms. | K.3, K.11, P3.1 | The restart test and the p95 test are part of the contract test. Cold start time is measured in the spike and counts against the 10 minutes of K.11. |
| RT-4 | Two store paths in the core for the duration of the port add complexity and can leave dead code. | K.3 to K.15 | No new feature goes onto the Qdrant path. K.15 removes it, and `tests/repo/cleanup.test.ts` proves the removal. |
| RT-5 | If the shell is built on a framework other than Express, the guard triggers across K.6, K.8, K.11 and K.13. | K.1, K.6, K.8, K.11, K.13 | Q-01 is answered before K.1 starts. The K.1 tests talk HTTP only. |
| RT-6 | In-process ONNX embeddings: image size, cold start, CPU throughput below 20 chunks per second, native install scripts. | K.4, K.11 | At most three candidates, checksum on download, throughput reported with the machine class, install scripts listed in the PR for the `deps` check. |
| RT-7 | Serving the Next.js UI from the shell process may need the Next runtime in the image and collides with REST paths. | K.12 | Q-20 and Q-02 are answered before K.12. A smoke test proves the UI and `/api/v1` on one origin. |
| RT-8 | K.7 is large: 1,891 lines of `index.ts`, 821 lines of `routes/memories.ts`, 1,305 lines of OpenAPI paths. | K.7 | Six checkpoints inside the ticket, the route inventory test, the limit of 20 iterations, and the escalation rule for changed response shapes. |
| RT-9 | A lease claim in SurrealDB is not atomic under concurrent claimers. | P0.1, P0.2, P1.6 | A test with concurrent claimers. The spec's escalation: decide between transactions and optimistic locking. |
| RT-10 | The scope rename in K.15 touches the import line of 16 test files. | K.15 | Mechanical replacement; the PR shows that only import lines changed; the guard allows import path changes. |
| RT-11 | The admin token appears in a start log; a log attached to a PR or a CI report would publish it. | K.1, K.11, P0.8 | Tests use temporary data directories. Start logs are never attached. The `secrets` check scans artifacts and prints no matched value. |
| RT-12 | Tests that depend on wall-clock time (decay, TTL, leases, time windows) turn flaky, and a flaky test blocks approval. | K.5, K.10, P0.1, P0.2, P1.1, P1.6 | Every brief with time-dependent behaviour asks for an injected clock. |
| RT-13 | Six modules open their own SurrealDB client (the core adapter and the token, webhook, knowledge, bucket and legacy key services). An embedded engine has one owner per data directory. | K.3, K.6, K.7, K.8 | The spike of K.3 checks whether several handles can share one data directory inside one process. Either way the connection manager owns the connection and the ported services receive the handle. A second process must not open the same embedded data directory (C-37). |

### Measurement

| Id | Risk | Affected | Mitigation |
|---|---|---|---|
| RM-1 | Forty questions are a small sample. One hit is 2.5 points. The tolerance "minus 1" can hide a regression or block on noise. | all parity gates | The determinism test of P0.6, two identical runs before a baseline is recorded, and the per-type rule (no type loses more than 1 hit). |
| RM-2 | Overfitting to the 40 questions. | P2.1 to P2.6 | The rules of section 7.5: the harness prints ids only, weights come from a grid of at most 12 combinations, the reviewer greps for branches on ids and paths. A hold-out set (Q-17). |
| RM-3 | B-old mixes two changes if the store and the embedding model change together. | K.3, K.4 | K.3 measures with the embedding endpoint of B-old. K.4 changes only the model. The model id is part of every result file. |
| RM-4 | The corpus is not available in agent environments. Tier 1 is then `na`, and a parity gate is unproven at PR time. | all tickets with a threshold | The orchestrator runs tier 1 outside before the digest. The digest shows `na` as `na`. A gate does not pass on `na`. |
| RM-5 | LongMemEval subset noise of about 6 points; the preference category has 30 questions and at least 9 points of noise. | P2.3, P2.4 | The subset is a smoke test only. Quality decisions use tier 2 at the gates. |
| RM-6 | Skipped and vacuous tests inflate the port coverage. | K.2, all K tickets | The run-time rule of C-14 in the gate. |
| RM-7 | Latency thresholds (150 ms, plus 20 ms, plus 30 percent, plus 300 ms) depend on the machine. | K.3, P1.3, P2.5, P2.6 | Compare two measurements of the same run on the same machine. Report the machine class with every absolute number. |
| RM-8 | The reviewer misses blockers, especially when builder and reviewer are the same model family. | all | Calibration in Sprint 1 with the reviewer in shadow mode, a sample of 1 in 5 per batch, and the pause rule of section 3.7. |

### Dependency

| Id | Risk | Affected | Mitigation |
|---|---|---|---|
| RD-1 | Maintainer decisions block tickets. | see the column "Needed before" of the open questions | Each question has a proposed answer and a latest point. Q-01 to Q-09 are needed in Sprint 1 or 2. |
| RD-2 | Work outside the loop: corpus and vault, LongMemEval data, the gold set (P1.2), a GPU endpoint (P1.6), the cluster (P3.1). | P0.6, P0.5, P1.2, P1.4, P1.5, P1.6, P3.1 | Each brief names the outside work. A PR reports what could not run as `na`; the gate decides. |
| RD-3 | The path to gate GS is one long chain (K.5, K.6, K.7, then K.9, then K.10 and K.11). A rejected lower PR forces rebases above it. | GS | Sub-batches GSa and GSb, stack depth 3, and replanning after GSa if K.7 slips. |
| RD-4 | P0.8 is needed before the first AI review, and the calibration result decides the routing of every later ticket. | Sprint 1 | P0.8 and P0.6 start first. The maintainer reads both solutions of each calibration ticket. The switch rule of section 6.2 is applied once, at the end of Sprint 1. |
| RD-5 | Docker is not available in a builder environment. | P0.8, K.1, K.4, K.11, K.12, K.15, P0.2, P0.7, P2.6, P3.1 | Q-08. Checks that need Docker report `na`, and the orchestrator runs them before the digest. |
| RD-6 | At most two claude-fable-5-2 runs at once, while L tickets build with it and security tickets are deep-reviewed with it. | K.3, K.7, K.9, P1.2, P1.5 | The wave plan never schedules two L builds at the same time. |
| RD-7 | New third-party parts: the embedded database engine, the ONNX runtime and a model, the Next.js runtime in the image, a newer MCP SDK. | K.3, K.4, K.9, K.12, P0.7 | The `deps` check per PR, the license trail of P0.7, and Q-14 and Q-28 for the two choices that need a decision. |
| RD-8 | Dependency update branches change the lockfile and workflows during the port. | all | Q-33. The `deps` check compares `npm audit --omit=dev` against the base ref until K.15 (C-36). |
| RD-9 | The agent environment appends a `Co-authored-by` line to commits through a managed hook. Every builder PR would fail `authorship`. | all | Q-31. The working rules of every brief tell the builder to check the commit messages before each push. |

## 11. Open questions for the maintainer

Each question has a proposed answer. Merging the planning PR accepts answers marked **with the plan** (Q-30). Answers marked **explicit** in section 11 still need a decision by name.

| Id | Question | Needed before |
|---|---|---|
| Q-30 | Does merging the planning PR accept proposed resolutions? | before the first builder run (Sprint 1) |
| Q-01 | HTTP framework of the shell | K.1 starts (Sprint 1); answered **with the plan** on merge (Q-30) |
| Q-02 | URL layout in one process | K.1 starts; at the latest K.6 |
| Q-03 | How the core changes while the legacy packages are frozen | K.3 starts |
| Q-04 | Sub-batches | end of Sprint 1 |
| Q-05 | Three changes to the mapping of section 2.3 | K.2 starts |
| Q-06 | Which tier gets the namespace limit 3 | K.6 starts |
| Q-07 | Approval of the known deviation in tool-handler.test.ts | K.2 starts; at the latest K.9 |
| Q-08 | Docker and cluster tools in the builder environment | P0.8 starts |
| Q-09 | What defines B-old | the B-old run (Sprint 1) |
| Q-10 | LongMemEval reader and judge; first paid run | the B-old run; at the latest gate G0 |
| Q-11 | Package name and npm scope | K.15 starts (K.1 uses the working title) |
| Q-12 | Is K.14 needed | B2 starts |
| Q-13 | stdio for MCP | K.9 starts |
| Q-14 | Embedded SurrealDB or a second service; license of the embedded engine | during K.3, after the spike report |
| Q-15 | API key for an external embedding endpoint | K.1 starts; at the latest K.4 |
| Q-16 | Sensitivity: default bound and mapping | P0.5 starts |
| Q-17 | Hold-out of 10 questions | gate G1 |
| Q-18 | Clean-room rule | K.3 starts; at the latest P0.7 |
| Q-19 | Package publication and the Perl page | K.11 starts |
| Q-20 | How the shell serves the UI | K.12 starts |
| Q-21 | Namespace limit and license model (P3.3) | gate G2 |
| Q-22 | Federation, telemetry and the Swagger UI | K.6 starts |
| Q-23 | Public texts: PR template, resource metrics, digests | P0.8 starts |
| Q-24 | Two additions to the security-relevant list | gate G0 |
| Q-25 | README notice while main is rebuilt | K.1 starts |
| Q-26 | Full enriched LongMemEval run | gate G2 |
| Q-27 | Helm chart: StorageClass, publication, acceptance | P3.1 starts |
| Q-28 | Model choices after measurement | K.4 and P2.6 |
| Q-29 | Who may read /metrics | P3.2 starts |
| Q-33 | Dependency update branches during the port | Sprint 2 |
| Q-31 | Commit trailer added by the agent environment | the first builder run (Sprint 1) |
| Q-32 | How does a separate worker reach the embedded database? | P0.2 starts (Sprint 6) |
| Q-34 | Decision D1: `onnxruntime-node` for the reranker and Debian-slim as the image base | K.20 starts; **explicit**, answered: approved on 2026-12-29 |
| Q-35 | Which reranker model is shipped, and is the reranker a default | after the entry gate of K.20; the default after K.24; **explicit** |
| Q-36 | Paid LongMemEval runs of the lane, and how a change of the method is disclosed | each paid run of K.21, K.22 and K.24; **explicit** |
| Q-37 | Paid gate runs of the answer wave, and a merge without a gate result | each gate run of K.25, K.26 and K.27; **explicit** |
| Q-38 | Routing of the answer wave: claude-fable-5-2 as a required review stage | K.26 starts |
| Q-39 | Full LongMemEval run with the answer service after the wave | after B5b; **explicit** |
| Q-40 | What happens to a preference that changes | after the gate result of K.25 |

### Q-30: Does merging the planning PR accept proposed resolutions?

- Question: The briefs repeat spec text and add planner amendments. When does a proposed resolution or answer bind builders?
- Proposed answer: Merging this planning PR accepts every proposed resolution in section 12 and every proposed answer in section 11 that is not marked **explicit**. That includes Q-01 (Express, not Hono). Questions marked explicit still need an answer by name in section 11. If the maintainer decides differently after merge, the planner updates the affected briefs in a replanning run before the blocked ticket starts.
- Needed before: the first builder run

### Q-01: HTTP framework of the shell

- Question: The spec assumes Hono is the legacy framework. The legacy code uses Express 4, and ported tests bind the Express middleware contract (C-01). Which framework does the shell use?
- Proposed answer: Express 4. A change of framework becomes its own ticket after K.15, if still wanted. **Answered with the plan** when the planning PR merges (Q-30); K.1 does not wait for a separate sign-off.
- Needed before: K.1 starts (Sprint 1)

### Q-02: URL layout in one process

- Question: UI pages and REST routes share four paths (C-02). Where does REST live?
- Proposed answer: REST under `/api/v1`; `/health` also at the root; `/mcp` at the root; UI at `/`.
- Needed before: K.1 starts; at the latest K.6

### Q-03: How the core changes while the legacy packages are frozen

- Question: See C-03. Is a second store path in the core acceptable for the duration of the port?
- Proposed answer: Yes: two store paths until K.15, the SurrealDB path selected explicitly, the Qdrant path only for legacy callers. K.15 removes the Qdrant path.
- Needed before: K.3 starts

### Q-04: Sub-batches

- Question: The stack depth limit and the batch sizes do not fit (C-20). Are the sub-batches B1a, B1b, GSa, GSb, G1a, G1b accepted as approval points?
- Proposed answer: Yes. The gate criteria are evaluated at the last sub-batch of each gate.
- Needed before: end of Sprint 1

### Q-05: Three changes to the mapping of section 2.3

- Question: Three test files test a module that another ticket ports (C-09). May the manifest map `api/migration` to K.7, `cli/migrations` to K.13 and `api/v11-features` to K.8?
- Proposed answer: Yes. K.14 then has new tests only, and the sum stays 40.
- Needed before: K.2 starts

### Q-06: Which tier gets the namespace limit 3

- Question: K.6 says "the documented value (3)". On `main` there are four tiers: unregistered 1, free 3, pro 10, enterprise 999 (C-10).
- Proposed answer: Without a license key the limit is 3, including `default`. Pro and enterprise stay as they are. The tier names stay until P3.3 decides the model.
- Needed before: K.6 starts

### Q-07: Approval of the known deviation in tool-handler.test.ts

- Question: The spec wants embeddings on in `tests/mcp/tool-handler.test.ts`. That changes one setup line and one expected value (`reEmbedded` becomes true). Section 2.2 rule 3 needs the maintainer's approval per entry.
- Proposed answer: Approve this one entry now. K.2 records it in the manifest with the reference. No other entry is known today; C-11 and C-12 may produce requests.
- Needed before: K.2 starts; at the latest K.9

### Q-08: Docker and cluster tools in the builder environment

- Question: The `container` check, the live legacy stack for 65 tests, the docs smoke test (K.11) and the kind smoke test (P3.1) need Docker; P3.1 also needs `helm`, `kubeconform` and `kind`. The planner's run environment has no Docker.
- Proposed answer: Provide Docker in `.cursor/environment.json` if the platform allows it. Otherwise these checks are `na` in builder runs, and the orchestrator runs them outside and attaches the results before the digest. A gate never passes on `na`.
- Needed before: P0.8 starts

### Q-09: What defines B-old

- Question: The legacy stack has embeddings off by default and offers a hosted model or a local model through a sidecar. The corpus is internal. The ingestion path for a vault does not exist in v1.3.2. Which embedding model, which ingestion path, and who runs it?
- Proposed answer: Legacy stack from tag `v1.3.2` with its documented local embedding profile on CPU, substrate mode, chunking in the harness, one memory per chunk through the REST API. The maintainer or the orchestrator runs it where the corpus is. Only ids and numbers are committed.
- Needed before: the B-old run (Sprint 1)

### Q-10: LongMemEval reader and judge; first paid run

- Question: Spec decision in P0.6.
- Proposed answer: Keep the reader and judge pair of the most recent committed run under `scripts/benchmark/longmemeval/`, pinned by model snapshot, so that old and new numbers stay comparable. The paid run is approved separately.
- Needed before: the B-old run; at the latest gate G0

### Q-11: Package name and npm scope

- Question: `shell` is a working title. The scopes are mixed: `@memory-stack/core`, `@memory-stack/cli`, `@novacortex/sdk` and others.
- Proposed answer: The directory stays `packages/shell`; its npm name is `@novacortex/server`. `@memory-stack/core` and `@memory-stack/cli` become `@novacortex/core` and `@novacortex/cli` in K.15.
- Needed before: K.15 starts (K.1 uses the working title)

### Q-12: Is K.14 needed

- Question: Spec decision in K.14.
- Proposed answer: Yes, in a reduced form: PMF export from v1.3.2, import with a count check. Reading a legacy SurrealDB directly is built only if the trial on a real instance shows that PMF is not enough.
- Needed before: B2 starts

### Q-13: stdio for MCP

- Question: Spec decision in K.9.
- Proposed answer: Keep a thin deprecated adapter, as the spec proposes.
- Needed before: K.9 starts

### Q-14: Embedded SurrealDB or a second service; license of the embedded engine

- Question: Spec decision in K.3. In addition: the client package and the embedded engine binary can have different licenses, and the `deps` check asks for compatibility with Apache-2.0.
- Proposed answer: Embedded, if the spike passes on amd64 and the engine license allows shipping it in the image. arm64 is checked at deployment acceptance. Otherwise the second service in the same Compose file.
- Needed before: during K.3, after the spike report

### Q-15: API key for an external embedding endpoint

- Question: K.1 has `EMBEDDING_URL` but no key variable (C-23).
- Proposed answer: Add an optional `EMBEDDING_API_KEY` as a 13th core variable.
- Needed before: K.1 starts; at the latest K.4

### Q-16: Sensitivity: default bound and mapping

- Question: Spec decision in P0.5 and P1.1, plus the mapping of C-29.
- Proposed answer: Only `oeffentlich` and `intern` may go to a remote endpoint. Mapping 0 to 3 as in C-29. A missing value counts as `privat`.
- Needed before: P0.5 starts

### Q-17: Hold-out of 10 questions

- Question: Open decision of section 7.5.
- Proposed answer: Yes. The maintainer writes them outside the repository before gate G1. No agent sees them before gate G2.
- Needed before: gate G1

### Q-18: Clean-room rule

- Question: Spec decision in P0.7.
- Proposed answer: Confirm the clean-room rule, as the spec recommends.
- Needed before: K.3 starts; at the latest P0.7

### Q-19: Package publication and the Perl page

- Question: Spec decision in K.11.
- Proposed answer: Mark the packages "install from repository" until a release decision. Drop `docs/novacortex-docs/sdk/perl.md`.
- Needed before: K.11 starts

### Q-20: How the shell serves the UI

- Question: The UI is a Next.js app with a dynamic route and a proxy route handler. "One process" allows two designs: a static export served as files, or the Next request handler inside the shell process. The package also holds marketing pages (pricing, benchmark, landing).
- Proposed answer: Run the Next request handler inside the shell process on the same port, remove the proxy route, serve REST under `/api/v1`. Leave the marketing pages as they are in K.12; decide their place separately.
- Needed before: K.12 starts

### Q-21: Namespace limit and license model (P3.3)

- Question: Spec decision in P3.3: option A (unlimited), B (for example 25) or C (3).
- Proposed answer: If no decision exists at gate G2, option C stays and P3.3 delivers the ADR only.
- Needed before: gate G2

### Q-22: Federation, telemetry and the Swagger UI

- Question: These exist on `main` and have no ticket (C-17).
- Proposed answer: Port the federation routes with K.6 (the license test pins federation as a pro feature). Keep `/openapi.json` and `/docs`. Do not port OpenTelemetry; P3.2 covers metrics.
- Needed before: K.6 starts

### Q-23: Public texts: PR template, resource metrics, digests

- Question: Section 3.2 asks for "resources used (tokens, runtime)" in PR texts, and section 6.2 describes pool monitoring and records routing switches in the digest. The repository is public and must carry no cost, billing or account information. The location of the PR template is not specified.
- Proposed answer: The PR template lives in `docs/loop/PR-TEMPLATE.md` (checked by P0.8 `pr-body`). Token counts and runtime are technical metrics and may appear in PR texts. Prices, plans, quotas and pool states appear nowhere in the repository, in PRs or in digests that are posted publicly.
- Needed before: P0.8 starts

### Q-24: Two additions to the security-relevant list

- Question: Section 3.6 lets planning add tickets. P1.1 holds the sensitivity gate for remote endpoints. P3.4 copies the secrets of `/data` into a backup and overwrites data on restore.
- Proposed answer: Add P1.1 and P3.4. Fifteen PRs then get the second opinion.
- Needed before: gate G0

### Q-25: README notice while main is rebuilt

- Question: After K.1 the root Compose file no longer starts the released product (C-08).
- Proposed answer: Yes: three lines in `README.md` in K.1 that point to v1.3.2.
- Needed before: K.1 starts

### Q-26: Full enriched LongMemEval run

- Question: Spec decision in P2.4.
- Proposed answer: Book the full run once at gate G2, because the gate criterion needs it. PRs use the subset as a smoke test.
- Needed before: gate G2

### Q-27: Helm chart: StorageClass, publication, acceptance

- Question: Spec decision in P3.1.
- Proposed answer: Default `persistence.storageClass` empty (cluster default). Publish the chart only with a release. Acceptance on the cluster after the G3 digest.
- Needed before: P3.1 starts

### Q-28: Model choices after measurement

- Question: Spec decisions in K.4 (embedding model) and P2.6 (reranker).
- Proposed answer: The builder proposes with numbers, at most three candidates. The maintainer picks after the license check.
- Needed before: K.4 and P2.6

### Q-29: Who may read /metrics

- Question: The spec does not say (C-30). K.6 keeps counters out of public endpoints.
- Proposed answer: A token with `admin:*`, or a separate internal port that the NetworkPolicy opens for Prometheus only.
- Needed before: P3.2 starts

### Q-33: Dependency update branches during the port

- Question: The repository has open dependency update branches that change the lockfile and workflow files. Each merge forces rebases, and workflow files are protected paths.
- Proposed answer: Hold dependency update PRs until gate GS. K.15 triages `npm audit` for the new layout and clears inherited high/critical advisories (C-36 backlog).
- Needed before: Sprint 2

### Q-31: Commit trailer added by the agent environment

- Question: In the planner's run environment a managed commit hook appends a `Co-authored-by` line to every commit. Spec 3.4 forbids such lines, and the `authorship` check turns red on them. The planner removed the line from its own unpushed commits before pushing.
- Proposed answer: Switch the trailer off in the agent platform settings for this repository. Until then every builder removes the line from its own unpushed commits before each push, and `authorship` stays the safety net.
- Needed before: the first builder run (Sprint 1)

### Q-32: How does a separate worker reach the embedded database?

- Question: P0.2 adds a worker mode and optional Compose service. The embedded SurrealDB engine allows one owner per data directory (C-37).
- Proposed answer: The worker is a client of the serving process: it claims, heartbeats and completes jobs through the shell job API and never opens the embedded data directory. If the K.3 spike chooses a remote SurrealDB service instead, direct connection from the worker is allowed.
- Needed before: P0.2 starts

### Q-34: Decision D1: onnxruntime-node for the reranker and Debian-slim as the image base

- Question: K.20 runs the cross-encoder on `onnxruntime-node` and moves the image from Alpine to Debian-slim, because that runtime does not load on Alpine (K.4, F-1). The embeddings stay on the WASM runtime. May the core get this native dependency, with its install script, and may the image base change?
- Proposed answer: Yes. Measured in the planning run for 30 candidates of 128 tokens on four cores: the WASM runtime needs 4.2 seconds on one thread and 1.3 seconds on four, with about 740 to 800 MB of added memory; `onnxruntime-node` needs 0.2 to 0.6 seconds with about 200 MB. On WASM a local reranker is too slow and too large for a search. The cost of the change: a larger base image, one dependency with an install script (the GPU download is switched off), and `linux/amd64` libraries of about 43 MB.
- Status: **explicit**, answered. The maintainer approved decision D1 on 2026-12-29: `onnxruntime-node` for the reranker and Debian-slim as the image base. The embeddings stay on the WASM runtime. The approval does not start K.20: the ticket keeps its entry gate (C-44) and the model decision (Q-35), and the orchestrator starts a builder only when a candidate has passed the gate.
- Needed before: K.20 starts

### Q-35: Which reranker model is shipped, and is the reranker a default

- Question: K.20 names two candidates: a multilingual cross-encoder (about 119 MB quantized) and an English one (about 23 MB). In the planning measurements on an offline rebuild, the multilingual model gained about 5 points of multi-session coverage at `limit` 10 and lost about 5 on temporal-reasoning questions; the English model gained about 14 and about 5. A higher search depth without a reranker gained more than either. The product is used in German and English.
- Proposed answer: Measure both with the harness of K.18 through the HTTP provider of K.19 before any code of K.20 (entry gate, C-44). Ship the model that passes. If only the English model passes, ship it as an opt-in that the documentation marks as English, and keep the HTTP provider for other languages. If none passes, K.20 ends without code. The reranker stays off by default; whether it becomes a default is decided with the numbers of K.24, together with P2.6 of the spec.
- Status: **explicit**.
- Needed before: the model after the entry gate of K.20; the default after K.24

### Q-36: Paid LongMemEval runs of the lane, and how a change of the method is disclosed

- Question: A run with a reader and a judge calls paid model endpoints, for a mini run as for a full run. K.21, K.22 and K.24 can each use one. K.21 and K.22 also change the method of the measurement (reader protocol, judge prompts, context order), not the product.
- Proposed answer: No paid run without a go-ahead by name in the run prompt of the ticket, with reader, judge, embedding source and question set. Proposed runs: one mini run that covers K.21 and K.22 together (the preference and abstention questions, and a subset of temporal-reasoning and multi-session questions, old against new), and one full run in K.24 with the reader of the published headline. Without a go-ahead a ticket reports `na (paid run not approved)` and is not held for it. A number measured with the new protocol or the official judge prompts is published only next to its configuration and the published numbers; the published numbers and result files stay.
- Status: **explicit**, per run. This extends Q-10 and Q-26 to the lane.
- Needed before: each paid run

### Q-37: Paid gate runs of the answer wave, and a merge without a gate result

- Question: Each ticket of the answer wave proves its effect on a fixed question set with a paid reader and judge: 155 questions for K.26, 90 for K.25, 88 in two variants and a baseline pass over 28 for K.27. K.25 also calls a model for the extraction at ingest. The sets are derived from the result file of the lane run (K.24) by rules. K.26 is compared with that file. Its gate run also answers the question sets of K.25 and K.27, without a threshold. Its record is the baseline of K.25. K.27 is merged after K.25 and measures its baseline in a pass of its own, on `main` after K.25, so that neither ticket counts the effect of an earlier one as its own. May the builders run them, and may a PR be merged when its gate was not run?
- Proposed answer: One go-ahead per ticket, by name in the run prompt: the reader and the judge of the lane run, the extraction model for K.25 (proposed: the reader model), the sets named in the brief, and two runs at most (the second only after a fix). Token budgets per run, from the briefs: K.26 about 2.1 million input and 65,000 output tokens; K.25 about 6 million input and 0.6 million output tokens on the first run, of which the extraction is about 4 to 5 million and is cached for a second run, which then needs about 1.2 million; K.27 about 2.9 million input and 90,000 output tokens for the baseline pass and both variants. The reader and judge figures are scaled from the token counters of the lane run. Each brief has a stop limit above its estimate, and K.25 has a free estimate of the extraction before any paid call. Every gate run uses the lane configuration of K.24 for the search and a context cap that cuts no context; a free check proves that before a paid call. The reader and the judge are the same in the three gates, because the gate of K.25 is measured against the record of K.26 and the three results are read together. When each go-ahead is asked for and used: for K.26 with the start of the ticket. For K.25 with the start of the ticket; it is used only once K.26 is merged, because the baseline is the record of the merged K.26 and a stacked ticket makes no paid run. For K.27 when K.25 is merged, with the digest of K.25; its gate run is made on the head rebased onto K.25, and a record from before that rebase is stale. A gate record is valid only for the code it was measured on: it names a hash over the measured files, and a commit or a rebase that changes one of them makes the record stale (the rule is in the brief of K.26 and holds for the three tickets). A stale record is not a gate result. The run that replaces it is the second run of the go-ahead; if the go-ahead names one run, the builder reports and asks. Without a go-ahead a ticket reports `na (paid run not approved)`. A PR without a gate result is not merged: the three changes alter answers, and their tests show the mechanics, not the effect.
- Status: **explicit**, per run. This extends Q-36 to the wave.
- Needed before: each gate run

### Q-38: Routing of the answer wave: claude-fable-5-2 as a required review stage

- Question: Which models build and review K.25 to K.27? The retrieval lane had its own routing (C-43). The maintainer asked that claude-fable-5-2 takes part in the planning and in the reviews of the wave.
- Proposed answer: Builder claude-fable-5-2 (fallback grok-4.7), R1-fast composer-2.5 in every round, R1-deep grok-4.7, as in the lane. In addition every ticket of the wave has the stage `second` as a required stage, and that stage is claude-fable-5-2: `reviewStages: [fast, deep, second]` in the three briefs, K.27 included, so `loop:verdict` does not confirm a PR of the wave without an `approve` of that stage for the current SHA. The stage is a new agent without the builder's conversation, with the inputs of spec 3.6 and the scope of `loop/review/SECOND-OPINION.md` (security, namespace isolation, data loss, deviation from the spec and the brief). In this wave the deviation check includes three things: the numbers of the gate record against the thresholds of the brief, the rule that a prompt is not tuned on the questions, and that the reply grammar of K.26 is unchanged in K.25 and K.27. The key of the stage is `second`: its verdict is a `loop-verdict` comment with `"stage": "second"` and `"model": "claude-fable-5-2"`, and `check-verdict.mjs` reads the required stages from the brief, so nothing under `scripts/loop/` changes. The verdict schema knows the stages `fast`, `deep` and `second` and is on a protected path; a fourth key would need a change there. A verdict of claude-fable-5-2 under another key does not count for the stage. The review limits are those of spec 5.1 for the size of the ticket. If the fallback grok-4.7 builds a PR, its R1-deep stays grok-4.7, as a new agent at the highest effort; claude-fable-5-2 is then the reviewer of another model. The builder's model reviewing its own ticket in one of three stages is C-48.
- Status: answered **with the plan** on merge, unless the maintainer names another routing.
- Needed before: K.26 starts

### Q-39: Full LongMemEval run with the answer service after the wave

- Question: The gates of the wave measure subsets. A number for the product path over all 500 questions, and with it a new headline, needs a full run with `--answer service`, with or without the profile extraction and the decomposition.
- Proposed answer: Not part of the three tickets. After B5b the planner proposes one configuration from the three gate reports, as a ticket of its own in the form of K.24, with its own go-ahead. The profile extraction over all 500 histories is the large part of such a run, about 20 to 25 million input tokens on a cold cache; the free estimate of K.25 gives the figure. At the pass thresholds of the three gates the wave is worth about 26 questions, 5.2 points: 12 wrongly refused questions (K.26), 12 preference questions against the lane run, of which about 2 are among the wrongly refused ones and counted there (K.25), and 4 wrong multi-session answers beyond the baseline of K.27 (its floor of 8 of 28 includes what K.26 and K.25 recover in that set). The sets overlap: 9 of the wrongly refused questions are wrong multi-session answers and 5 are preference questions, and the three sets hold 68 different questions of the 89 wrong ones. The expectation for a full run is 86 to 88 percent with the reader of the lane run. The full-run ticket must state one limit next to its result, in the result documentation and in the PR text: the protocol, the extraction and the decomposition were developed on question sets that were drawn from the wrong answers of the lane run on the same 500 questions, there is no hold-out set, and the result is therefore not an independent measurement. Until that run is published with this statement, the lane figure of K.24 stays the reference number of the product. A run with a newer reader is a second, separate measurement and is published next to the first, not in place of it.
- Status: **explicit**.
- Needed before: after B5b

### Q-40: What happens to a preference that changes

- Question: K.25 stores a changed preference as a second profile memory and invalidates nothing. The existing resolution step cannot be used: it compares a new memory with its nearest neighbours of any kind, and next to verbatim turns that neighbour is the turn the statement was taken from.
- Proposed answer: Keep it so in K.25. Both statements carry their dates, and the answer rule for conflicting statements prefers the newer one. If the gate report of K.25 or real use shows stale preferences in answers, a follow-up ticket adds a resolution that compares profile memories only with profile memories of the same namespace.
- Status: answered **with the plan** on merge.
- Needed before: after the gate result of K.25

## 12. Spec contradictions

Found by reading the spec against itself and against `main`. Each entry has the affected tickets, what the spec says, what was found, and a proposed resolution. Merging the planning PR accepts the proposed resolutions except where a linked open question is marked **explicit** (Q-30).

| Id | Contradiction | Affected tickets |
|---|---|---|
| C-01 | HTTP framework: Hono in the spec, Express in the legacy code | K.1, K.6, K.7, K.8, K.9, K.11, K.13, K.14 |
| C-02 | One origin: UI pages and REST routes use the same paths | K.1, K.6, K.7, K.9, K.11, K.12, K.13, P0.6 |
| C-03 | Changing packages/core in place while the legacy packages stay frozen | K.3, K.4, K.5, K.9, K.15 |
| C-04 | The port gate of K.3 needs the memory service, which K.5 owns | K.3, K.5 |
| C-05 | Parity gates before the shell has routes | K.3, K.4, K.5, P0.6 |
| C-06 | Jobs are created before a job mechanism exists | K.3, K.4, K.5, K.8, P0.1 |
| C-07 | K.15 depends on a decision that is made after gate G2 | K.15, P3.5 |
| C-08 | Files that K.1 calls "new" exist on main | K.1, K.15 |
| C-09 | Test files mapped to a ticket that does not port the module under test | K.2, K.6, K.7, K.8, K.9, K.11, K.13, K.14 |
| C-10 | license.test.ts does not assert the limit 1 | K.2, K.6, K.11, P3.3 |
| C-11 | Ported tests that assert Qdrant-specific behaviour | K.3, K.5, K.14, K.15 |
| C-12 | The shape of /health | K.1, K.6, K.7, K.12, P3.1 |
| C-13 | Core functions that later tickets change are pinned by a ported test | K.3, P1.3, P2.3, P2.5 |
| C-14 | Skipped and vacuous tests would count as ported | K.2, all K tickets, K.12 |
| C-15 | names.test.ts is created twice and cannot pass before K.15 | K.11, K.15 |
| C-16 | Paths of the Python SDK, the adapters and the hook | K.13, P0.5 |
| C-17 | Legacy surface without a ticket | K.6, K.7, K.8, K.15 |
| C-18 | build, typecheck and npm test are not green on main | P0.8, P0.6, K.1, K.2, every ticket until K.15 |
| C-19 | Protected paths that other tickets must change | P0.8, K.1, K.3 to K.15, P0.1, P0.7, P3.1 |
| C-20 | Stack depth 3 against the size of the batches | B1, GS, G1 and the orchestrator |
| C-21 | The regression check names tests that do not exist yet, and one that no ticket creates | K.5 to K.10, P0.8 |
| C-22 | The Compose test "exactly one service" against optional services | K.1, P0.2, P2.6 |
| C-23 | Environment variables beyond the 12 of K.1 | K.1, K.4, K.5, K.6, K.8, P0.2, P1.1, P1.5, P2.6, P3.5 |
| C-24 | The 400-line rule starts in K.7, but K.6 and K.8 port larger files | K.6, K.7, K.8 |
| C-25 | Wave order and critical path in section 9 | wave plan |
| C-26 | Stop criteria that name the port gate for tickets without ported files | K.1, K.2, K.10, K.15 |
| C-27 | Two iteration limits for the same ticket | P0.7, P2.6, P3.3 |
| C-28 | Baseline P0 is recorded before K.15, but gate G0 takes it after K.15 | P0.5, P0.6, K.15 |
| C-29 | Sensitivity is a string in P0.5 and a number in P0.1 and P1.1 | P0.1, P0.5, P1.1, P1.6 |
| C-30 | Dependencies missing in P3 | P3.1, P3.2, P3.4 |
| C-31 | The pricing page in P3.3 | P3.3, K.12 |
| C-32 | "Four-way recall" lists five strategies | P2.1, P2.2, P2.3, P2.4 |
| C-33 | Who writes the reviewer package | P0.8 |
| C-34 | Smaller factual differences | K.6, K.7, K.9, K.12, K.15, P0.2 |
| C-35 | The LongMemEval runner is bound to the core library and to Qdrant | P0.6, K.3, K.15 |
| C-36 | The `deps` check would be red from the first PR on inherited advisories | P0.8, every ticket that changes `package.json` |
| C-37 | A separate worker process cannot open the embedded database | P0.2, P1.6, P3.1, K.3 |
| C-38 | The manifest must cover every tracked file under `tests/` (44, not 40) | K.2 |
| C-39 | Tickets added after the planning run are not in the spec | K.16, K.17 |
| C-40 | K.17 is one ticket in four PRs, and an L ticket without a second opinion | K.17 |
| C-41 | The retrieval lane is not in the spec | K.18 to K.24 |
| C-42 | The retrieval lane overlaps with the P2 tickets of the spec | K.19, K.20, K.22, K.23, P1.3, P2.1, P2.2, P2.3, P2.4, P2.6 |
| C-43 | The lane routing differs from the routing of spec section 6 | K.18 to K.24 |
| C-44 | K.20 reverses a runtime decision of K.4 for one use, and is conditional | K.20, K.4 |
| C-45 | The coverage gate is not a `loop:ci` check, and paid runs are separate approvals | K.18 to K.24 |
| C-46 | The answer wave is not in the spec | K.25 to K.27 |
| C-47 | The answer wave overlaps with P1 and P2 tickets of the spec | K.25, K.26, K.27, P1.1, P1.4, P1.5, P2.1, P2.4 |
| C-48 | The stage `second` of the answer wave is the builder's model | K.25, K.26, K.27 |

### C-01: HTTP framework: Hono in the spec, Express in the legacy code

- Affected: K.1, K.6, K.7, K.8, K.9, K.11, K.13, K.14
- The spec says: K.1 lists `packages/shell/src/http/app.ts` as a "Hono scaffold" and says under maintainer decision: "Hono stays (as in the legacy code)".
- Found: `packages/api/src/index.ts` imports `express` (`^4.18.0`). `hono` is declared in `packages/api/package.json` and imported nowhere. Ported tests bind the Express contract: `tests/api/auth-middleware.test.ts` and `tests/api/knowledge-upload.test.ts` call middleware as `(req, res, next)` and assert on `res.status(...)`; `tests/api/tier-rate-limit.test.ts` mounts the limiter on `express()` inside the test body; `tests/helpers/test-server.ts` builds an Express app from installers `(app) => void` and is used by seven test files. The test-diff guard forbids changing those bodies.
- Proposed resolution: The shell uses Express 4, the framework of the legacy code. "Hono" in K.1 is read as "the legacy framework". A framework change can be its own ticket after K.15. Until the maintainer answers (Q-01), the K.1 tests talk HTTP only, so the choice stays open.

### C-02: One origin: UI pages and REST routes use the same paths

- Affected: K.1, K.6, K.7, K.9, K.11, K.12, K.13, P0.6
- The spec says: Section 2: one process serves REST, MCP and the web UI. K.7: all paths stay backward compatible. K.12: the UI is served by the shell under `/` and reaches the API on the same origin.
- Found: REST has `GET /memories`, `/namespaces`, `/knowledge` and `/processor`. The UI has pages at the same four paths. `tests/e2e/web-proxy.test.ts` (K.12) asserts an HTML page with status 200 for them and asserts the API under `/api/v1/*`. The legacy stack uses two ports.
- Proposed resolution: REST is mounted under `/api/v1`. `/health` is also at the root, `/mcp` is at the root, the UI is at `/`. Ported API tests change the base URL only, which the guard allows. "Paths stay backward compatible" then means: relative to the base URL. SDK and CLI users set a base URL that ends in `/api/v1`.

### C-03: Changing packages/core in place while the legacy packages stay frozen

- Affected: K.3, K.4, K.5, K.9, K.15
- The spec says: Section 2.2 rule 4: legacy source stays unchanged until K.15. Section 2.1: `packages/core` stays as a library and is checked module by module in K.3 to K.5. K.1: existing tests keep running unchanged while they are not ported. K.3: no Qdrant dependency in the core. K.15 removes `qdrant.ts`.
- Found: `packages/api` and `packages/mcp-server` compile against the core, build `new MemoryService({ surrealdb, qdrant, embedding })` and call `migrateToHybrid()` and `isHybridEnabled()`. Tests that are ported later (K.5: context-expansion, decay-persistence, intelligence-service; K.9: tool-handler) need the Qdrant path until their ticket.
- Proposed resolution: The core has two store paths until K.15. The SurrealDB store is selected explicitly: by the shell, by ported tests, and by a port-time switch for parity runs. Legacy callers keep the Qdrant path. Every export that the legacy packages import stays. K.15 removes the Qdrant path and the switch. "No Qdrant dependency in the core" is read as: the SurrealDB path never loads the Qdrant client; K.3 adds a test for that. B-old is reproduced from tag `v1.3.2`, not from `main`.

### C-04: The port gate of K.3 needs the memory service, which K.5 owns

- Affected: K.3, K.5
- The spec says: K.3 lists the store, the SurrealDB adapter, the connection manager and `sparse-text.ts`. `memory-service.ts` is listed only in K.5.
- Found: Four of the six test files of K.3 (semantic-search, hybrid-search, hybrid-retrieval, temporal-read-path; 13 tests) drive `MemoryService`.
- Proposed resolution: `packages/core/src/services/memory-service.ts` is added to K.3 for the store wiring only. K.5 keeps the embedding call in the write paths, the types and decay. Moving the four files to K.5 was considered and rejected: the parity gate of K.3 needs the search path anyway.

### C-05: Parity gates before the shell has routes

- Affected: K.3, K.4, K.5, P0.6
- The spec says: Section 2.2 rule 5 asks for a tier 1 comparison against B-old in K.3, K.4 and K.5. P0.6 defines two adapters: the legacy REST API and the new API.
- Found: Until K.7 the shell has only `/health`. There is nothing for the shell adapter to call.
- Proposed resolution: For K.3 to K.5 the harness runs with `--target legacy` against the working-tree legacy API, started with the port-time switch of C-03 (SurrealDB store; for K.4 also the local embedding provider). From K.7 on it runs with `--target shell`. K.3 uses the embedding endpoint of the B-old run, so only the store changes. K.4 then changes only the model.

### C-06: Jobs are created before a job mechanism exists

- Affected: K.3, K.4, K.5, K.8, P0.1
- The spec says: K.3 and K.4: a dimension change "creates a reindex job". K.5: job `kind=embedding-backfill`, idempotent. K.8: jobs are in memory until P0.1. P0.1 builds the queue and depends on K.8.
- Found: No queue exists on `main`. The only job store is a map inside `packages/api/src/routes/ingest.ts`.
- Proposed resolution: The core gets a small sink interface, `enqueue({kind, key, payload})` returning `{created}`, idempotent by key. It is a subset of `JobQueue.enqueue` of P0.1. K.3 and K.4 use an in-memory implementation, K.8 runs the job kinds from the processor, and P0.1 swaps in the durable queue without changing the callers. After a restart the start-time probe enqueues again under the same key.

### C-07: K.15 depends on a decision that is made after gate G2

- Affected: K.15, P3.5
- The spec says: K.15: `packages/core/src/adapters/qdrant.ts` "remove if the P3.5 decision says so, otherwise move to optional/". P3.5 is decided after gate G2. K.15 must be merged by gate G0.
- Found: The file exists (591 lines) and implements the legacy interface, not `VectorStore`.
- Proposed resolution: K.15 deletes the legacy `qdrant.ts` and the dependency `@qdrant/js-client-rest`. Both stay in the history and in tag `v1.3.2`. If P3.5 goes ahead, it writes `packages/core/src/adapters/optional/vector-qdrant.ts` new against `VectorStore`, as the P3.5 text already says. The `optional/` exception in `tests/repo/cleanup.test.ts` stays for that case.

### C-08: Files that K.1 calls "new" exist on main

- Affected: K.1, K.15
- The spec says: K.1: `Dockerfile` (new), `docker-compose.yml` (new), `docs/novacortex-docs/configuration.md` (new).
- Found: All three exist. The root `docker-compose.yml` is the documented self-host path (seven services, two of them under a profile; images pinned to v1.3.2). The root `Dockerfile` is an older API image that neither CI nor Compose references. `configuration.md` documents the legacy variables. After K.1 `main` is not installable for an end user until gate GS.
- Proposed resolution: K.1 replaces the three files. They are not "legacy source" in the sense of section 2.2 rule 4, because B-old is reproduced from the tag. The other Compose files, the Dockerfiles under `packages/`, `templates/unraid/` and the CI jobs that use them stay until K.15. K.1 adds a short notice to `README.md` that `main` is being rebuilt and v1.3.2 is the supported release (Q-25).

### C-09: Test files mapped to a ticket that does not port the module under test

- Affected: K.2, K.6, K.7, K.8, K.9, K.11, K.13, K.14
- The spec says: Section 2.3 maps each test file to one ticket. Section 2.2 rule 1: a module counts as ported when the gate of its ticket is green.
- Found: (a) `api/migration` (K.14) tests `POST /admin/migrate` in `routes/admin.ts`, which K.7 ports; the service method is in the token service (K.6). (b) `cli/migrations` (K.14) tests converters for other memory formats in `packages/cli/src/lib/migrations.ts` (K.13). Neither tests the v1.3.2 to v2 migration, and K.14 as a whole is an open question. (c) `api/v11-features` (K.7) calls `POST /processor/run`; the processor is K.8, which depends on K.7. (d) `api/security` (K.6) and `cli/e2e-cli-flow` (K.13) import the setup route, which K.11 rewrites after K.6. (e) `api/knowledge-upload` (K.8) tests `checkBodySize` in `lib/validation.ts`, which the app wiring needs earlier. (f) The new test `namespace-limit.test.ts` of K.6 names REST creation and PMF import (K.7) and an MCP write call (K.9). (g) The legacy memories router (K.7) imports the chat importer and the webhook emitter (K.8).
- Proposed resolution: The manifest draft follows section 2.3. Proposed changes, effective when the maintainer accepts Q-05: `api/migration` moves to K.7, `cli/migrations` to K.13, `api/v11-features` to K.8. Independent of that: K.6 ports `routes/setup.ts` and `lib/*`, and K.11 keeps the route contract; K.6 tests the limit at the service entry points, and K.7 and K.9 extend the same test file; K.7 gives the memories routes an injected event emitter with a no-op default and leaves the chat import route to K.8; `api/knowledge-upload` stays with K.8, where only its import path changes.

### C-10: license.test.ts does not assert the limit 1

- Affected: K.2, K.6, K.11, P3.3
- The spec says: Section 2.2 rule 3: "`license.test.ts` asserts the limit 1 instead of the documented 3". K.6: "`license.test.ts` contains the legacy value 1: raise to 3 as knownDeviation with the maintainer's approval".
- Found: The file has 9 tests on the key format, the signature checks and the pro tier (10 namespaces, rate limit 1000, federation). It has no assertion on the value 1. The value 1 is in code: `TIER_LIMITS.unregistered` in `packages/api/src/services/license.ts` and a literal in the `/license` handler. The docs describe four tiers: Unregistered 1, Free 3, Pro 10, Enterprise.
- Proposed resolution: No `knownDeviations` entry for this file. K.6 changes the value in code and pins it with the new `tests/api/namespace-limit.test.ts`. Which tier gets 3 is Q-06. The docs follow in K.11.

### C-11: Ported tests that assert Qdrant-specific behaviour

- Affected: K.3, K.5, K.14, K.15
- The spec says: The guard (section 2.2 rule 2) forbids changed assertions. K.3: the setup may point to the new interface, the assertions stay. K.5: `env-config.ts` is replaced by the shell config, "remove the rest". K.3: the dimension never comes from the user. K.1: `SURREALDB_*` and `QDRANT_*` are unknown legacy variables.
- Found: `tests/core/hybrid-retrieval.test.ts` (K.3) creates a collection through the Qdrant client in its setup and asserts `isHybridEnabled()` and `migrateToHybrid()`. `tests/core/context-expansion.test.ts` (K.5) creates a Qdrant client for cleanup. `tests/core/env-config.test.ts` (K.5) asserts `resolveSurrealConfig`, `resolveQdrantConfig` and `CONFIG_DEFAULTS`, including the vector size 1536 and its override.
- Proposed resolution: Qdrant client calls in setup and teardown are boot code and are replaced by helper calls against the new store. A "collection without the lexical leg" is set up as a store without the full-text index; `MemoryService` keeps `isHybridEnabled` and `migrateToHybrid` on top of `VectorStore.reindex`. The three resolver functions stay in the core as pure functions through K.14 (the migration reads legacy instances with them); the shell never calls them. At K.15 the maintainer decides whether they stay or whether file and test are retired through `knownDeviations`. If an assertion cannot be kept with a changed setup alone, the builder escalates with a `knownDeviations` request.

### C-12: The shape of /health

- Affected: K.1, K.6, K.7, K.12, P3.1
- The spec says: K.1: `GET /health` returns only `{status}`; the test asks for no namespace names and no counters. K.6: `/health` without stats, stats behind `memories:read`.
- Found: `tests/api/api-integration.test.ts` (K.7) sends a token and asserts `status` equal to `healthy` and `stats.totalMemories`. `tests/e2e/web-proxy.test.ts` (K.12) asserts `status` equal to `healthy`.
- Proposed resolution: Without a token the answer is exactly `{"status":"healthy"}`. With a valid token that has `memories:read` the answer also carries `stats` with counters and no namespace names. K.1 builds the first form, K.6 the second. The alternative is a `knownDeviations` entry for that one assertion.

### C-13: Core functions that later tickets change are pinned by a ported test

- Affected: K.3, P1.3, P2.3, P2.5
- The spec says: P2.3: `parseTemporalQuery` returns `{start, end, confidence}`, "time ranges instead of createdAfter". P1.3 and P2.3 list `tests/core/temporal-parse.test.ts` as "new or extended". K.3: in `sparse-text.ts` the tokenization stays and the weighting moves to BM25. P2.5 changes the tokenization.
- Found: `tests/core/sparse-text.test.ts` (K.3) asserts the fields `createdAfter` and `cleaned` of `parseTemporalQuery`, and the output of `buildSparseVector` and `tokenizeForSparse` (for example exactly 3 indices for a sample sentence). `tests/core/temporal-parse.test.ts` does not exist.
- Proposed resolution: Changes are additive. `parseTemporalQuery` keeps `createdAfter` (equal to `start`) and `cleaned` and adds `start`, `end` and `confidence`. `buildSparseVector` and `tokenizeForSparse` keep their results for the existing cases; German behaviour goes behind the `lang` option. `temporal-parse.test.ts` is new in P1.3 and extended in P2.3.

### C-14: Skipped and vacuous tests would count as ported

- Affected: K.2, all K tickets, K.12
- The spec says: The guard checks test source for a new `.skip`, `.todo` or `.only` and for fewer assertions.
- Found: Thirteen `describe` blocks in twelve files use `describe.skipIf(SKIP)`, where `SKIP` depends on the environment. `tests/e2e/web-proxy.test.ts` returns early in every test when the web server is unreachable: on `main` its 13 tests pass without asserting. A ported file could be green without running.
- Proposed resolution: The gate of K.2 reads the JSON reporter. A ported file fails if any of its tests is skipped or if fewer tests ran than the file declares. Removing a skip condition is an allowed change. K.12 proves in the same run that the UI origin is reachable.

### C-15: names.test.ts is created twice and cannot pass before K.15

- Affected: K.11, K.15
- The spec says: K.11 lists `tests/repo/names.test.ts` as new: "no string `memory-stack` in the repository except in CHANGELOG". K.15 lists `tests/repo/{cleanup,names}.test.ts` as new. K.15 depends on K.11.
- Found: The string is in the frozen legacy packages, in the package scopes `@memory-stack/core`, `@memory-stack/api` and `@memory-stack/cli`, in the imports of 16 test files, in `tests/vitest.config.ts` and `tests/globalSetup.ts`, in `.gitignore`, `.memory-stack-license.example`, `package-lock.json` and in `docs/loop/ENGINEERING-SPEC.md`.
- Proposed resolution: K.11 creates the test for the user-facing files: `README.md`, `docs/novacortex-docs/`, `packages/shell/`, `Dockerfile`, `docker-compose.yml`. K.15 widens it to the repository with an allowlist of `CHANGELOG.md` and `docs/loop/`. The scope rename happens in K.15; in test files it changes import lines only.

### C-16: Paths of the Python SDK, the adapters and the hook

- Affected: K.13, P0.5
- The spec says: Sections 2.1, K.13 and P0.5 name `sdk/python/`, `packages/adapters/` and `hook/`.
- Found: The directories are `packages/sdk-python/`, `packages/langgraph/` and `packages/vercel-ai/`, and `packages/claude-code-hook/`.
- Proposed resolution: The briefs use the actual paths. No directory is moved.

### C-17: Legacy surface without a ticket

- Affected: K.6, K.7, K.8, K.15
- The spec says: Section 2.2 rule 1: only port what has tests. K.7: all REST routes (memories, search, namespaces, buckets, admin, PMF) and all paths stay backward compatible. K.8 lists the routes `ingest` and `webhooks`. Section 2.1 has no target for `packages/api/src/lib/` or `telemetry.ts`.
- Found: The legacy API also has `/license*` (3 handlers), `/federation*` (7), `/processor*` (7), `/knowledge*` and `/agent/knowledge*` (12), `/stats`, `/health/qdrant`, `/api-keys*` (answers 410), `/openapi.json` and `/docs`; the modules `lib/{errors,logger,retry,validation}.ts`, `middleware/error-handler.ts` and `telemetry.ts`. The web UI calls processor, knowledge, license and federation routes.
- Proposed resolution: K.6 ports `lib/*`, the error handler, `/license*`, `/federation*`, `/stats` and the `/api-keys` tombstones. K.7 ports `/openapi.json` and `/docs` and adds `tests/api/route-inventory.test.ts`, driven by the v1.3.2 OpenAPI document, so that "all paths stay" is checked by a program. K.8 ports `/knowledge*`, `/agent/knowledge*` and `/processor*`. `/health/qdrant` and `/memories/vectors/migrate-hybrid` are not ported as Qdrant features. Telemetry and the scope of federation are Q-22.

### C-18: build, typecheck and npm test are not green on main

- Affected: P0.8, P0.6, K.1, K.2, every ticket until K.15
- The spec says: P0.8, P0.6 and K.2 ask for "existing tests: npm test green". Section 4 applies `build, typecheck, lint` and `unit` to all tickets. Section 3.2 step 5: from K.3 on no live stack is needed.
- Found: Verified by running on `main` after `npm ci`: root `npm run typecheck` prints the TypeScript help and exits 1 (no root `tsconfig.json`). Root `npm run build` exits 2 (workspaces build alphabetically, `packages/api` before `packages/core`). `npm run lint` exits 0 with 14 warnings. `npm test` without the legacy stack: 200 passed, 15 failed (`tests/api/api-integration.test.ts`), 50 not run. In total 65 tests in 13 files need SurrealDB and Qdrant, most also the API. A file needs that stack until its own ticket, not only until K.3.
- Proposed resolution: Before K.1 the checks `build` and `typecheck` use the sequence of `.github/workflows/ci.yml` and name that in the evidence. Until K.15 `unit` is judged against the base: no test that ran and passed on the base may fail or stop running; a file that cannot run is listed as `na (live stack not available)`. Where the builder environment has Docker (Q-08) the dev stack is started so that the 65 tests run. The orchestrator runs the full suite with the stack before each digest.

### C-19: Protected paths that other tickets must change

- Affected: P0.8, K.1, K.3 to K.15, P0.1, P0.7, P3.1
- The spec says: Section 4, check `scope`: a protected path changed outside P0.8, K.2 and P0.6 is red. Protected: `scripts/loop/`, `loop/review/`, `.github/workflows/`, `tests/port/`, `scripts/port/`, `scripts/benchmark/baselines/`.
- Found: K.1 has a test that requires two steps in `.github/workflows/ci.yml`. P0.7, K.15 and P3.1 list workflow files. Every K ticket has to record its status in `tests/port/manifest.json`; K.8 records a known gap there, K.9 a `knownDeviations` entry. K.7 creates `scripts/port/loc-check.mjs`. Section 3.2 step 8 writes baselines after the merge.
- Proposed resolution: A protected file may change in a ticket only if the brief of that ticket lists exactly that file. `check-scope.mjs` reads the "Files" section of the brief. In `tests/port/manifest.json` a K ticket may change only the status and the target paths of its own module; a `knownDeviations` change needs the approval reference. Baseline files are written after the merge by the orchestrator, not in a builder PR, except the files that P0.6 itself creates.

### C-20: Stack depth 3 against the size of the batches

- Affected: B1, GS, G1 and the orchestrator
- The spec says: Section 3.7: stack depth at most 3; nothing lands in `main` before the batch approval. B1 is P0.8, P0.6, K.1 to K.4. GS is K.5 to K.11.
- Found: Dependency chains inside one batch are longer: P0.6, K.1, K.2, K.3 (4); K.5, K.6, K.7, K.9, K.10 (5). In G1, P1.5 needs P1.2 and P1.4, which both need P1.1.
- Proposed resolution: The batches are divided further. The spec already knows partial approvals ("Approve batch B1 without K.3") and treats B1 and B2 as sub-batches of a gate. Proposed: B1a (P0.8, P0.6, K.1), B1b (K.2, K.3, K.4), GSa (K.5, K.6, K.7), GSb (K.8, K.9, K.10, K.11), G1a (P1.1, P1.3), G1b (P1.2, P1.4, P1.6, P1.5). Each gets its own digest and approval. The gate criteria of section 10 are evaluated at the last sub-batch of a gate.

### C-21: The regression check names tests that do not exist yet, and one that no ticket creates

- Affected: K.5 to K.10, P0.8
- The spec says: Section 4: `regression` applies from K.5 on to every ticket and covers (a) embedding in every write path including MCP, (b) session context, (c) namespace isolation in REST, MCP and sessions. Section 2.2 rule 7 names `tests/mcp/embedding-on`, `namespace-isolation` and `session-context`.
- Found: The write-path test is created in K.5, the MCP tests in K.9, the session test in K.10. No ticket creates a namespace isolation test for REST.
- Proposed resolution: The set grows by stage: from K.5 `tests/core/embedding-paths.test.ts`; from K.7 `tests/api/namespace-isolation.test.ts` (added to K.7 by this plan); from K.9 `tests/mcp/embedding-on.test.ts` and `tests/mcp/namespace-isolation.test.ts`; from K.10 `tests/mcp/session-context.test.ts`. The check reports which members existed at the base.

### C-22: The Compose test "exactly one service" against optional services

- Affected: K.1, P0.2, P2.6
- The spec says: K.1: `tests/repo/compose.test.ts` parses the YAML and asks for exactly one service and exactly one volume. P0.2 adds the service `worker` under a Compose profile. P2.6 adds the profile `rerank`.
- Found: A YAML parse sees every service, with or without a profile.
- Proposed resolution: The K.1 test counts services without a `profiles` key and asks for exactly one named volume. That equals `docker compose config` with no profile active, which is what the `container` check and gate G0 use. P0.2 and P2.6 extend the test: an optional service must have a profile.

### C-23: Environment variables beyond the 12 of K.1

- Affected: K.1, K.4, K.5, K.6, K.8, P0.2, P1.1, P1.5, P2.6, P3.5
- The spec says: K.1: exactly the documented variables; the config test rejects every undocumented one; `OPENAI_*` is an unknown legacy variable. Later tickets add `NOVACORTEX_RUN_PROCESSOR` (K.8, P0.2), `ENRICH_PROFILES` and profile variables (P1.1), `ENRICH_OBS_MAX_PER_WINDOW` (P1.5), `RERANK_TOPN` and `RERANK_URL` "unchanged" (P2.6), `EMBEDDINGS_STORE` (P3.5). Only P1.1 lists `config.ts`.
- Found: Ported tests pin environment reads inside library code: the `OPENAI_API_KEY` and `OPENAI_BASE_URL` fallback (embedding service, LLM service), `RERANK_URL`, `TRUST_PROXY`, `API_RATE_LIMIT`, `NOVACORTEX_LICENSE_PUBKEY`, `LICENSE_SIGNING_KEY`. The legacy processor reads eleven `PROCESSOR_*` variables. There is no variable for the API key of an endpoint behind `EMBEDDING_URL`.
- Proposed resolution: `configuration.md` gets two tables: core variables (the 12 of K.1) and feature variables. A ticket that introduces a variable changes `config.ts`, `configuration.md` and `tests/shell/config.test.ts` and lists the three files. Environment fallbacks inside `packages/core` that ported tests pin stay until K.15; the shell passes explicit configuration and prints the warning. The missing embedding key is Q-15.

### C-24: The 400-line rule starts in K.7, but K.6 and K.8 port larger files

- Affected: K.6, K.7, K.8
- The spec says: K.7: no module in `packages/shell` over 400 lines; `tests/repo/loc.test.ts` is created in K.7.
- Found: Legacy sizes: `license.ts` 486 and `token-service.ts` 468 lines (K.6, before the check exists); `routes/memories.ts` 821 and `openapi/paths.ts` 1,305 (K.7); `processor.ts` 615 (K.8).
- Proposed resolution: The limit applies to every file that a ticket creates under `packages/shell/src`, from K.6 on. K.6 and K.8 split on port without changing behaviour. K.7 delivers the checker and the test. Declarative files get no exemption.

### C-25: Wave order and critical path in section 9

- Affected: wave plan
- The spec says: The wave table lists K-h (K.15, P0.7) before wave 1 (P0.1, P0.5) and wave 2 (P0.2, P0.4). The critical path is given as P0.6, K.1, K.2, K.3, K.5, K.7, K.8.
- Found: The batch table of section 3.7 puts P0.1 and P0.5 into B2, before G0 with K.15, P0.2, P0.4 and P0.7. K.7 depends on K.6, and K.6 on K.5.
- Proposed resolution: P0.1 and P0.5 run alongside K.12 to K.14 and are approved in B2. K.15, P0.7, P0.2 and then P0.4 form G0. K.6 is on the critical path.

### C-26: Stop criteria that name the port gate for tickets without ported files

- Affected: K.1, K.2, K.10, K.15
- The spec says: K.10 and K.15: done when the port gate exits 0. K.1: escalate on test-diff guard exit 30.
- Found: K.10 has no entry in the manifest. K.1 runs before K.2 builds the guard.
- Proposed resolution: K.10: `--module K.10` is a guard-only run. K.15: `--all`. K.1: the check is `na`; any need to change an existing test is an escalation.

### C-27: Two iteration limits for the same ticket

- Affected: P0.7, P2.6, P3.3
- The spec says: The headings say "Size S, iteration limit 8 (ticket says at most 6)". The stop texts say "at most 6 iterations".
- Found: The two values differ inside the same ticket.
- Proposed resolution: The stricter value, 6, applies.

### C-28: Baseline P0 is recorded before K.15, but gate G0 takes it after K.15

- Affected: P0.5, P0.6, K.15
- The spec says: P0.5 (batch B2): record baseline P0; the stop criterion needs it. P0.6: B-new is measured after K.15. Gate G0: baseline P0 recorded (B-new). Section 7.2 names `p0-mini.json`.
- Found: P0.5 changes the chunking, so its hits can differ from a measurement that chunks in the harness.
- Proposed resolution: Two families of files. `b-old` and `b-new` use the same harness ingestion on both targets and serve the parity gates. `p0` uses the product ingestion (`PUT /documents`) and is the reference from P1 on. P0.5 reports provisional numbers in its PR. The official `p0` files are written at gate G0 after K.15. G0 needs both: B-new at least B-old minus 1, and P0 at least 30/40.

### C-29: Sensitivity is a string in P0.5 and a number in P0.1 and P1.1

- Affected: P0.1, P0.5, P1.1, P1.6
- The spec says: P0.5: `sensitivity?: 'oeffentlich'|'intern'|'mandant'|'privat'`. P0.1: `sensitivity?: number`, `maxSensitivity: number`. P1.1: `maxSensitivity: number` and the test "a note with sensitivity 3 is never sent to remote-batch".
- Found: Nothing on `main` defines sensitivity.
- Proposed resolution: Mapping: `oeffentlich` 0, `intern` 1, `mandant` 2, `privat` 3. Default `maxSensitivity` of the profile `remote-batch`: 1. A missing value is treated as 3 (Q-16).

### C-30: Dependencies missing in P3

- Affected: P3.1, P3.2, P3.4
- The spec says: P3.1 depends on P0.2 and K.15, but its threshold is "after restore on kind ... (see P3.4)". P3.2 depends on P0.1, but lists `servicemonitor.yaml` (created by P3.1) and exposes metrics of P1.1 and P2.1. P3.4 depends on P0.1, P0.4 and K.4, but creates an enrichment step that needs the registry of P1.1. The access rule for `GET /metrics` is not stated.
- Found: The dependency lines of the three tickets do not name these.
- Proposed resolution: Soft dependencies: P3.4 before the threshold check of P3.1; P3.1 before P3.2; P1.1 before P3.4 (given by the gate order). Wave W17 is P3.4, P3.1, P3.3; wave W18 is P3.2, P3.5. The access rule for `/metrics` is Q-29.

### C-31: The pricing page in P3.3

- Affected: P3.3, K.12
- The spec says: P3.3 lists `packages/web/src/app/pricing/page.tsx` as a file, says under outside work that the pricing page is in a separate repository, and section 3.7 says the pricing page is never part of a batch.
- Found: The page exists in this repository and names "3 namespaces".
- Proposed resolution: The P3.3 PR does not touch the page. A change to it is a separate PR with a separate approval. Whether the marketing pages stay in the product UI is part of Q-20.

### C-32: "Four-way recall" lists five strategies

- Affected: P2.1, P2.2, P2.3, P2.4
- The spec says: P2.1 title: four-way recall. Interface: strategies `dense`, `sparse`, `entity`, `time`, `observation`.
- Found: The count in the title and the list in the interface differ.
- Proposed resolution: P2.1 delivers the fusion and five slots. The entity leg is P2.2, the time leg P2.3, the observation leg P2.4. A leg that does not exist yet counts as missing with coverage 0.

### C-33: Who writes the reviewer package

- Affected: P0.8
- The spec says: P0.8 lists `loop/review/REVIEWER.md`, `CHECKLIST.md`, `SECOND-OPINION.md`, `DIGEST-TEMPLATE.md` as new, "content per section 5 and 3.7, or from the planner". Section 3.5: the planner writes the reviewer package.
- Found: The four files are delivered with this plan.
- Proposed resolution: P0.8 reads them and wires `digest.mjs` to the template block. It does not rewrite them. A change request goes to the planner (E1).

### C-34: Smaller factual differences

- Affected: K.6, K.7, K.9, K.12, K.15, P0.2
- The spec says: (a) K.7: "the five ported test files (the bulk of the 265 tests)". (b) K.15 removes `packages/worker`. (c) K.12 lists `.env.production` next to the files of `packages/web`. (d) K.6: `middleware/{auth,rate-limit,cors}.ts` "port from packages/api/src/middleware/". (e) K.7: route modules `search`, `namespaces`, `buckets`, `pmf` are marked "port". (f) P0.2: `package.json` (bin). (g) K.9: tier 1 "via MCP adapter".
- Found: (a) The five files hold 42 tests; K.6 holds 63. (b) `packages/worker` does not exist. (c) The tracked `.env.production` is at the repository root. (d) That directory holds `auth.ts` and `error-handler.ts` only; rate limiting is in `auth.ts`, CORS is inline in `index.ts`. (e) No legacy file has these names; the handlers are inline in `index.ts` and `routes/memories.ts`. (f) The bin belongs to `packages/shell/package.json`. (g) P0.6 defines the adapters `legacy` and `shell` only.
- Proposed resolution: The briefs state the facts. Only (g) needs a decision: K.9 adds an MCP mode to `scripts/benchmark/adapters/shell.mjs`.

### C-35: The LongMemEval runner is bound to the core library and to Qdrant

- Affected: P0.6, K.3, K.15
- The spec says: P0.6 changes `scripts/benchmark/longmemeval/run.mjs` for flags only (`--mode enriched`, `--seed`, stratified `--subset`, model names). K.3 asks for the LongMemEval subset on the SurrealDB store. K.15 removes Qdrant.
- Found: The script loads `packages/core/dist`, creates its own Qdrant collection through the Qdrant client, opens its own SurrealDB database and builds a `MemoryService` from both. It does not use the REST API and has no target adapter. No ticket lists its port to the new store.
- Proposed resolution: P0.6 puts the store setup of the script behind one function. K.3 adds the SurrealDB store as a selectable option (file added to K.3). K.15 removes the Qdrant setup from the script. The legacy adapter of the vault harness stays, so that B-old can be reproduced against a v1.3.2 instance. What the script measures does not change.

### C-36: The `deps` check would be red from the first PR on inherited advisories

- Affected: P0.8, every ticket that changes `package.json` or the lockfile
- The spec says: the `deps` check fails on `npm audit` high or critical findings when dependencies change.
- Found: `npm audit --omit=dev` on `main` reports high: 20, critical: 3. K.1 and P0.8 both touch `package.json` before K.15 triages advisories.
- Proposed resolution: Until K.15 is merged the check runs `npm audit --omit=dev` on the head and on the base ref and is red only for high or critical advisories the PR adds. License compatibility with Apache-2.0 and the install-script rule stay absolute. After K.15 the check is absolute again, with any documented exception list from the K.15 triage. **Backlog:** inherited advisories on `main` are cleared or excepted only in K.15.

### C-37: A separate worker process cannot open the embedded database

- Affected: P0.2, P1.6, P3.1, K.3
- The spec says: P0.2 adds a worker mode of the same image; P3.1 may deploy workers and cron jobs.
- Found: RT-13 and the K.3 spike assume one embedded data directory per serving process. A second container that mounts `/data` and opens the store would violate that constraint.
- Proposed resolution: The worker mode is a client of the serving process (job API, scope `admin:*`) and never opens the embedded data directory. Q-32. If the maintainer chooses SurrealDB as a second service after the spike, the worker may connect to that service directly.

### C-38: The manifest must cover every tracked file under `tests/` (44, not 40)

- Affected: K.2
- The spec says: section 2.3 maps each test file; section 2.2 expects the manifest to cover all of `tests/`.
- Found: `tests/` holds 40 `*.test.ts` files plus four support files (`vitest.config.ts`, `globalSetup.ts`, `helpers/test-server.ts`, `helpers/fake-surreal.ts`).
- Proposed resolution: K.2 lists the 40 test modules in the main manifest and the four support files in a separate block (section 7.4). Owner tickets name who may change each support file.

### C-39: Tickets added after the planning run are not in the spec

- Affected: K.16, K.17
- The spec says: sections 11 and 12 list the tickets; working rule 1 of every brief points to the ticket's section in the spec. Section 3.7 names the batches B1, GS, B2, G0, G1, G2 and G3.
- Found: The maintainer approved two follow-up tickets after the port. The spec has no section for them, and no batch of the spec fits: both depend on K.15, which is merged with gate G0.
- Resolution (approved with the tickets): The brief is the source of truth for K.16 and K.17. The process rules of the spec apply unchanged (sections 3 to 8). The tickets form the batch B3 with the sub-batches B3a and B3b, in the waves W19 and W20. B3 is not a gate. The digest script takes the batch id as given; `loop/review/DIGEST-TEMPLATE.md` lists the spec's batches only and is not changed.

### C-40: K.17 is one ticket in four PRs, and an L ticket without a second opinion

- Affected: K.17
- The spec says: section 3.1: one feature is one branch and one PR. Section 3.6: an L ticket gets a second opinion (R2). Section 3.7: stack depth at most 3.
- Found: The maintainer approved K.17 as one ticket that is delivered in four small PRs with screenshots, and approved the review stages fast and deep for it. Four stacked PRs exceed the stack depth.
- Resolution (approved with the ticket): K.17 has four parts, a to d, each with its own branch (`loop/K.17-web-ui-polish-a` to `-d`), its own tests-first commit, its own CI report and its own verdicts. The branch names resolve to the ticket id K.17, so the checks read the one brief. Parts a and b are approved in B3a, parts c and d in B3b; no stack is deeper than 3. `reviewStages: [fast, deep]` in the brief sets the required verdicts; R2 is not required, because the ticket changes presentation only and is not security-relevant. A digest with two parts of K.17 names the PR number and the SHA of each part in its batch file. The iteration limit of size L (20) is the sum over the four parts.

### C-41: The retrieval lane is not in the spec

- Affected: K.18 to K.24
- The spec says: sections 11 and 12 list the tickets. Retrieval quality is the work of phase P2, after the gates G0 and G1. Section 3.7 names the batches.
- Found: The maintainer approved a lane of seven tickets that starts right away, to raise the LongMemEval result of the substrate search. The spec has no section for them and no batch that fits.
- Resolution (approved with the tickets): The briefs are the source of truth for K.18 to K.24. The process rules of the spec apply unchanged (sections 3 to 8). The tickets form the batch B4 with the sub-batches B4a, B4b and B4c, in the waves W21 to W24. B4 is not a gate. The phase field of the briefs is P2, because the work is retrieval work; the ids are K ids, because they continue the added tickets. `loop/review/DIGEST-TEMPLATE.md` is not changed.

### C-42: The retrieval lane overlaps with the P2 tickets of the spec

- Affected: K.19, K.20, K.22, K.23; P1.3, P2.1, P2.2, P2.3, P2.4, P2.6
- The spec says: P2.1 builds one recall path with fusion under `packages/core/src/services/recall/`. P2.2 builds the entity layer and connects `graphBoost` to it. P1.3 and P2.3 build the event time and the time layer. P2.4 builds the answer context. P2.6 adds the rerank variables to the shell config, an optional Compose profile with a rerank service, and decides the default by measurement.
- Found: K.19 adds a rerank stage and the first file under `recall/`. K.20 adds the rerank variables to the shell config and a local provider, which makes the Compose profile of P2.6 optional at most. K.23 reads relations in a batch and changes how `graphBoost` reads them. K.22 orders the answer context by time in the harness, and makes the store keep a source time that the caller supplies; it adds no field and no search option. None of these builds the thing the P2 ticket plans, but each changes its starting point.
- Resolution: The lane tickets stay below the P2 tickets: no fusion of recall strategies, no entity layer, no time filter in the search, no answer context in the product. The briefs name these as non-goals. The P2 briefs are not changed in this PR. When the lane is merged, the planner rechecks P2.1, P2.2, P2.3, P2.4 and P2.6 against `main` at the replanning after gate G1 at the latest, and P2.6 is reduced to what is left: the default decision (Q-35) and the optional Compose profile.

### C-43: The lane routing differs from the routing of spec section 6

- Affected: K.18 to K.24
- The spec says: section 6 assigns builder and reviewer models by size and kind of the ticket, after the calibration.
- Found: The maintainer set one routing for the lane: builder claude-fable-5-2 (fallback grok-4.7), R1-fast composer-2.5 in every round, R1-deep grok-4.7, and for R2 a new grok-4.7 agent at the highest effort.
- Resolution (set by the maintainer): The briefs name this routing. The stages follow spec 3.6: every ticket of the lane has the stages fast and deep; K.20 (size L and security-relevant) and K.23 (security-relevant) also have the stage second. A reviewer is always a new agent and never the builder of the PR. If the fallback builder grok-4.7 builds a PR, its R1-deep is claude-fable-5-2, so builder and deep reviewer are not the same model (spec section 6). The limit of two claude-fable-5-2 runs at once holds (section 5).

### C-44: K.20 reverses a runtime decision of K.4 for one use, and is conditional

- Affected: K.20, K.4
- The spec says: K.4 decided for `onnxruntime-web` and against `onnxruntime-node`, because the latter does not load on the Alpine image (F-1 in the brief of K.4). The brief names measuring `onnxruntime-node` as a follow-up. The image is one image on Alpine.
- Found: For a cross-encoder the WASM runtime is too slow and needs too much memory (Q-34). The planning measurements also show that a local reranker may add little on this benchmark once the search depth is higher, and that the multilingual candidate can lower temporal-reasoning coverage (Q-35).
- Resolution: K.20 uses `onnxruntime-node` for the reranker only and changes the image base; both are decision D1, which the maintainer approved (Q-34). The embeddings and the recorded decision of K.4 stay. K.20 is marked conditional: before any code, a candidate model must pass the entry gate of the brief on the gate set of K.18. If none passes, the ticket ends with the numbers and without code, and B4c is K.24 alone.

### C-45: The coverage gate is not a loop:ci check, and paid runs are separate approvals

- Affected: K.18 to K.24
- The spec says: section 7 defines the benchmark tiers and `compare.mjs` for the vault benchmark; `loop:ci` runs `bench-t1`. Section 3.7: a paid benchmark run is never part of a batch and always a separate approval. Section 7.5: no branching on question ids or types.
- Found: The lane measures LongMemEval, which `loop:ci` does not run: the data set is outside the repository and a run with a reader is paid. Without a free measurement the lane could only be judged by paid runs.
- Resolution: K.18 adds a retrieval-only run with local embeddings and a comparison tool with the exit codes of `compare.mjs`. The gate set and its baseline are fixed in K.18. Each later ticket names the comparison as a verification command; the builder runs it and reports the numbers in the PR, and the reviewer of the deep stage checks them against the committed baseline. It is not added to `scripts/loop/` (protected path, and the data set is not in CI). Paid runs follow Q-36. Spec 7.5 holds for the lane: no search code and no reader prompt branches on a question id or type; the official judge prompts of K.21 depend on the type because the official evaluation script does.

### C-46: The answer wave is not in the spec

- Affected: K.25 to K.27
- The spec says: sections 11 and 12 list the tickets. The product stores and finds memories; the only reader is in the benchmark harness. The answer context is the work of P2.4, after the gates G0 and G1. Section 7.5: no branching on question ids or types. Section 7.4: a write makes no model call.
- Found: The lane run of K.24 shows that most of the wrong answers are not search failures. The committed result file says: 89 wrong answers of 500; 32 of them are the fixed refusal sentence in reply to a question that has an answer, 21 of these with every answer turn in the context; the preference type is at 26.7 percent; multi-session is at 78.9 percent. The maintainer asked for three tickets that close these gaps in the product, not in the harness.
- Resolution (approved with the tickets): The briefs are the source of truth for K.25 to K.27. The process rules of the spec apply unchanged (sections 3 to 8). The tickets form the batch B5 with the sub-batches B5a and B5b, in the waves W25 and W26. B5 is not a gate. The wave puts the reader into the product as an answer service of the core, behind the route `POST /answer`, and the harness measures that service; a prompt that exists only in the harness would be a change of the measurement. Spec 7.5 holds: the protocol is one text for every question, and neither the service, the extraction nor the plan call gets a question id or type. Spec 7.4 holds: a write still makes no model call; the profile extraction runs in the conversation ingest, which already calls a model, and only when the caller asks for it. Each ticket has a gate on a fixed question set that is derived from the result file of K.24 by rules, with a control set against regressions. The numbers were checked against the result file of K.24 on `main` at commit `7e8cd19`; K.26 reports a difference if `subsets.mjs` gives other set sizes.

### C-47: The answer wave overlaps with P1 and P2 tickets of the spec

- Affected: K.25, K.26, K.27; P1.1, P1.4, P1.5, P2.1, P2.4
- The spec says: P1.1 builds the enrichment framework with model profiles and the sensitivity gate that keeps restricted content away from a remote endpoint. P1.4 extracts facts from substrate chunks with their evidence. P1.5 consolidates observations per entity. P2.1 builds the recall path with fusion and a rule-based query analysis. P2.4 builds the observation layer and the answer context, and its gate names 40 percent for the preference type and 78 percent for multi-session.
- Found: K.26 builds an answer context and sends stored content to the configured model endpoint before a sensitivity gate exists. K.25 extracts statements with a quoted evidence and returns them as a layer of their own in a search. K.27 fuses result pages of several query texts by reciprocal rank and lets a model write those texts. None of these builds the thing the spec ticket plans, but each changes its starting point, and the gate numbers of P2.4 are passed or in reach before P2.4 starts.
- Resolution: The wave stays below the spec tickets: no enrichment job and no model profile, no entity and no observation, no fusion of recall strategies, no rule-based analysis, no grouping of the answer context. The briefs name these as non-goals. Until P1.1 is built, the documentation of the answer route and of the profile extraction says that content is sent to the configured endpoint; P1.1 must then put both behind its gate. The timing: P0.5 (W10) writes the sensitivity field, P1.1 (W12) builds the gate, P1.4 (W13) and P1.5 (W14) follow, and none of them is built yet. The requirement is therefore recorded now and not after gate G1: the briefs of P0.5, P1.1, P1.4 and P1.5 get one plan note each with this change, and nothing else in them changes. The note of P1.1 makes the requirement binding and names what the gate must cover; the note of P0.5 names the answer route as a reader of the field. The files and the acceptance tests for it are not added to the brief of P1.1 yet, because the code that the gate must hook into does not exist before K.26 and K.25 are merged: the planner adds them at the replanning after gate G0, which is before W12 starts, and P1.1 does not start without them. At the same replanning, before W12, the planner rechecks P1.4 and P1.5 against `main`: P1.4 and K.25 should share the evidence check, and an observation of P1.5 must not restate a profile memory. P2.1 and P2.4 are rechecked at the replanning after gate G1, before W15: P2.1 should take the fusion function of K.27 or replace it, and P2.4 is reduced to the observation layer, with gate numbers set above what the wave measured.

### C-48: The stage second of the answer wave is the builder's model

- Affected: K.25, K.26, K.27
- The spec says: section 3.6: the second opinion is for L tickets and security-relevant tickets. Section 6: the second opinion is grok-4.7 at the highest effort, and if claude-fable-5-2 built a ticket, R1-deep reviews with grok-4.7, so that builder and reviewer are not the same model; a reviewer of the same model as the builder tends to find less.
- Found: The maintainer asked that claude-fable-5-2 takes part in the reviews of the wave. The builder of the wave is claude-fable-5-2 as well (C-43). The verdict schema under `scripts/loop/` knows three stages, and a fourth would need a change on a protected path.
- Resolution (Q-38): The stage `second` of every ticket of the wave is claude-fable-5-2. It is added to the two stages of other models and replaces none: R1-fast stays composer-2.5 and R1-deep stays grok-4.7, so every PR has two approvals of models that did not build it, as spec section 6 intends. The stage is always a new agent with the inputs of spec 3.6 and never the session that built the PR. It is also the second opinion that spec 3.6 requires for the three tickets (K.25 and K.26: size L and security-relevant; K.27: size L, since fix round 3 of the wave briefs); the model of that stage differs from spec section 6. `scripts/loop/` and `loop/review/` are not changed. The maintainer's sample per batch stays.

## 13. Files produced by the planning run

- `docs/loop/ENGINEERING-SPEC.md` (the spec, committed unchanged)
- `docs/loop/PLAN.md` (this file)
- `docs/loop/tickets/<id>.md`, 39 files: P0.8, P0.6, K.1, K.2, K.3, K.4, K.5, K.6, K.7, K.8, K.9, K.10, K.11, K.12, K.13, K.14, K.15, P0.1, P0.5, P0.2, P0.4, P0.7, P1.1, P1.3, P1.2, P1.4, P1.6, P1.5, P2.1, P2.5, P2.6, P2.2, P2.3, P2.4, P3.1, P3.2, P3.3, P3.4, P3.5
- `loop/review/REVIEWER.md`, `loop/review/CHECKLIST.md`, `loop/review/SECOND-OPINION.md`, `loop/review/DIGEST-TEMPLATE.md`
- `docs/loop/PR-TEMPLATE.md` (builder PR body; technical metrics only)
- `docs/loop/scripts/brief_files.py`, `check-brief-waves.py`, `check-brief-scope.py`, `sync-brief-metadata.py` (brief consistency checks)

## 14. Fix round 1 changelog (PR #45)

| Change | Resolves |
|---|---|
| C-36: `deps` compares `npm audit --omit=dev` to the base ref until K.15; K.15 backlog clears inherited advisories | Review blocker: deps already red on `main` |
| C-37 and P0.2 brief: worker is a client of the serving process, never opens embedded `/data` | Review minor: embedded DB constraint missing in worker ticket |
| YAML `scope`, `protectedPathExceptions`, `reviewStages` on all 39 ticket briefs | Port from PR #44 |
| `docs/loop/PR-TEMPLATE.md` | Port from PR #44 |
| W11 runs P0.4 in parallel with K.15; wave table and Mermaid updated; G0 stack note | Review minor: P0.4 unnecessarily stacked on K.15 |
| Soft edge K.3 → K.4 (benchmark measurement); K.4 soft-depends on K.3 | Review minor: soft edge direction vs RM-3 |
| Section 7.3: KD-2 and KD-3 need explicit maintainer approval | Port from PR #44 |
| Section 7.4: owner tickets for four non-test files under `tests/` | Port from PR #44 |
| Q-30 and section 1: merging the planning PR accepts proposed resolutions; Q-01 answered with the plan | Review minor: Q-01 blocking after merge |
| K.1 preamble: amendments prevail after plan merge | Port from PR #44 |

## 15. Fix round 2 changelog (PR #45)

| Change | Resolves |
|---|---|
| Wave/sprint in all 39 briefs aligned with PLAN.md section 6 after W11–W18 renumber | F-1: 18 briefs off-by-one on waves |
| `docs/loop/scripts/check-brief-waves.py` cross-check (zero mismatches) | F-1 verification |
| P3.4 frontmatter: `securityRelevant: true`, `reviewStages` includes second, `softDependsOn: [P1.1]` | F-2 |
| YAML `scope` rebuilt from each brief's Files section for all 39 briefs; `check-brief-scope.py` | F-3 |
| P0.4 prose: no stack on K.15; K.3/K.1/Q-30 consistency; PLAN §11 and §12 match §1 on merge | F-4 |
| C-38 for `tests/` support files manifest rule; §7.4 cites C-38 not C-32 | F-5 |
| Q-23 points at `docs/loop/PR-TEMPLATE.md`; PR description counts updated | F-6 |

## 16. Fix round 3 changelog (PR #45)

| Change | Resolves |
|---|---|
| `brief_files.py`: root-level files (NOTICE, CHANGELOG.md, compose variants, `.yaml`), relative helm globs, ignore `/data/*` prose | F-1 parser |
| Regenerated YAML `scope` from Files (incl. P0.7, K.13, K.15, P3.1); removed spurious `docs/loop/ENGINEERING-SPEC.md` from K.2/K.9 `protectedPathExceptions` | F-1 briefs |
| Open-questions rule aligned with Q-30 / K.1 in 37 briefs (**explicit** in §11 only) | F-2 |
| K.9 `securityRelevant: false`, `securitySource: none` | F-3 |
| Wave note: P2.5/P2.6 stay in **W15** | F-4 |

Proof (`check-brief-scope.py` with fixed parser, mismatched scopes on `7167b24` brief bodies):

```
SCOPE MISMATCHES:
K.13: file not in scope: CHANGELOG.md
K.15: file not in scope: docker-compose.dev.yml
K.15: file not in scope: docker-compose.dokploy.yml
K.15: file not in scope: docker-compose.gpu.yml
K.15: file not in scope: docker-compose.traefik.yml
K.15: file not in scope: docker-compose.unraid.yml
K.3: scope not in Files: /data/db
P0.7: file not in scope: NOTICE
P3.1: file not in scope: deploy/helm/novacortex/values.yaml
```

After brief scope regeneration:

```
OK: 39 briefs — scope matches Files lists.
```

## 17. Fix round 4 changelog (PR #45)

| Change | Resolves |
|---|---|
| `brief_files.py`: root dotfiles (e.g. `.env.production`, `.mcp.json`); ignore bare `` `/` `` URLs and prose `optional/` | F-1–F-3 parser |
| K.12 scope: `.env.production` added; `/**` removed | F-1, F-2 |
| P3.5 scope: `optional/**` removed (adapter paths unchanged) | F-3 |
| Scope sweep across 39 briefs: no bare `/**` or orphan root globs | F-2/F-3 follow-up |

Proof (`check-brief-scope.py` on `c564930` scopes with fixed parser, before K.12/P3.5 scope edit):

```
SCOPE MISMATCHES:
K.12: file not in scope: .env.production
K.12: scope dir not anchored in Files: /**
K.9: file not in scope: .mcp.json
P3.5: scope dir not anchored in Files: optional/**
```

After scope regeneration:

```
OK: 39 briefs — scope matches Files lists.
```

Scope sweep (single-segment root `**` and bare `/**`): **OK**

## 18. Tickets added after the planning run

Sections 13 to 17 record the planning run and its fix rounds and stay as they were. This section records what was added later.

| Ticket | Added | Why | Depends on | Batch | Waves |
|---|---|---|---|---|---|
| [K.16](tickets/K.16.md) | after K.14 and K.12 were merged, before K.15 | The v2 export reads its pages by effective salience with an offset, in the pager of the core and in the stream route of the shell. A decay run or an update during the export moves records between pages: one record comes twice, another is missing. K.14 works around it in the `migrate-v2` check. K.16 removes the cause. | K.14, K.15 | B3 (sub-batch B3a) | W19 |
| [K.17](tickets/K.17.md) | after K.14 and K.12 were merged, before K.15 | The ported web UI works, but mixes two palettes, uses native `alert()` and `confirm()`, and has no light mode that follows the system. K.17 gives it the brand tokens and the Apple Human Interface Guidelines. | K.12, K.15 | B3 (sub-batches B3a and B3b) | W19, W20 |

How the loop runs them with the fewest maintainer steps:

1. The briefs are on `main` before K.15 is merged. The loop checks read a brief from the base ref, so no ticket PR carries its own brief.
2. When K.15 is merged, the orchestrator starts K.16 and K.17 part a on `main`, without a further go-ahead. Both briefs have no open question.
3. K.17 part b starts on part a, and part c on part b, as soon as the part below is `ai-approved`.
4. Digest B3a: K.16 and K.17 parts a and b. First maintainer step: read the digest, look at the screenshots, approve. Merge order: K.16, part a, part b.
5. Part c is rebased onto `main`. Part d starts on part c.
6. Digest B3b: K.17 parts c and d. Second maintainer step: read the digest, look at the screenshots, approve. Merge order: part c, part d.

Two approvals are the planned maintainer steps. Everything else is an escalation in the fixed form of spec section 8. Decisions the builder would otherwise ask for are made in the briefs: the cursor key of the export, the derived light colours, the extra tokens, no new dependency, the marketing pages stay untouched.

Changes in this file for the two tickets:

| Section | Change |
|---|---|
| 3 | Two rows in the ticket table; the count of briefs |
| 4 | Two nodes and four arrows in the graph; two rows in the dependency table; "Unblocks" of K.12, K.14 and K.15 |
| 5 | Waves W19 and W20; three notes on the order; batch B3 with the sub-batches B3a and B3b |
| 6 | One row in the sprint table; two rows in the ticket table that `check-brief-waves.py` reads |
| 7, 8 | Two rows in the test plan; one sentence on the manifest |
| 12 | C-39 and C-40 |

Not changed: the briefs of K.12, K.14 and K.15. Their field "Unblocks" does not name K.16 and K.17; the dependency table in section 4 does. The spec is not changed.

Consistency checks after the change:

```
$ python3 docs/loop/scripts/check-brief-scope.py
OK: 41 briefs — scope matches Files lists.
$ python3 docs/loop/scripts/check-brief-waves.py
OK: 41 tickets match PLAN.md wave table (yaml + prose).
```

## 19. Retrieval lane: K.18 to K.24

Section 18 records the first tickets that were added after the planning run. This section records the retrieval lane, which the maintainer approved to raise the LongMemEval result of the substrate search from the published 80.0 percent.

| Ticket | Why | Depends on | Sub-batch | Wave |
|---|---|---|---|---|
| [K.18](tickets/K.18.md) | The harness can only measure with a paid reader and judge. A retrieval-only run with local embeddings shows, per question, whether the evidence sessions and the answer turns are in the context. Its result over a fixed question set is the gate of the lane. | K.15 | B4a | W21 |
| [K.19](tickets/K.19.md) | The reranker runs after the neighbour turns are added and cuts them away again, so a reranker and `expandTurns` cannot be used together. K.19 puts the rerank stage before the expansion and behind a provider interface. | K.15 | B4a | W21 |
| [K.20](tickets/K.20.md) | A reranker needs a second service today. K.20 adds a local cross-encoder as a provider. Decision D1 is approved (Q-34). Conditional on an entry gate (C-44). | K.18, K.19 | B4c | W23 |
| [K.21](tickets/K.21.md) | The reader protocol refuses questions that ask for a recommendation; the preference type scores 16.7 percent although its evidence is retrieved. K.21 adds a second protocol and the official judge prompts as options of the harness. | K.18 | B4b | W22 |
| [K.22](tickets/K.22.md) | The harness stores every turn with the time of the ingest and hands the reader a list sorted by similarity. K.22 stores the session time as the source time and can build a chronological context. The store dropped a source time of the caller; K.22 fixes that in the create statement of the adapter. | K.18 | B4b | W22 |
| [K.23](tickets/K.23.md) | Relations take part in a search only as a score boost with one query per candidate. K.23 returns the memories linked to a hit, within one namespace, and reads relations in one query. | K.19 | B4b | W22 |
| [K.24](tickets/K.24.md) | The lane changes several things at once, some of them in the method of the measurement. K.24 measures the result over all 500 questions and documents it with its configuration. | K.18, K.19, K.21, K.22 | B4c | W24 |

What the planning measurements say, and what they changed in the lane. They were made outside the repository on an offline rebuild of the substrate search with the local embedding model, for 121 multi-session and 42 temporal-reasoning questions; K.18 replaces them with measured numbers.

- The evidence is the limit for multi-session questions: at `limit` 10 every answer turn is in the context for about 65 percent of them. In the published run a question with every answer turn in the context was answered correctly far more often than one without (89 against 38 percent).
- The search depth is the largest lever: `limit` 20 brings the share to 81 percent without any new code, at about twice the context tokens. The harness already has the flag.
- A reranker adds less than expected at the same depth: at `limit` 20 the multilingual candidate reaches 83.5 percent and the English one 86.0. At `limit` 10 the multilingual candidate lowers temporal-reasoning coverage.
- A rule that adapts the result count to the rerank scores was not better than a fixed higher `limit` at the same context size. It is not in K.19.
- On the WASM runtime of the embeddings a cross-encoder needs seconds per search; on `onnxruntime-node` it needs a fraction of a second (Q-34).
- From these numbers the lane can be expected to reach about 85 percent overall, not 90 (plan notes of K.24). The aim stays 90; the report of K.24 says how far the run got.

Changes to the lane that follow from this: K.19 has no adaptive result count. K.20 has an entry gate and may end without code. The reranker model is a decision after measurement (Q-35). K.22 changes the harness and one statement of the store adapter, and leaves the time layer to P1.3 and P2.3. K.23 is not a lever for the headline.

How the loop runs the lane:

1. The briefs are on `main` first. The loop checks read a brief from the base ref, so no ticket PR carries its own brief.
2. W21: the orchestrator starts K.18 and K.19 on `main`, in parallel, without a further go-ahead. Both briefs have no open question.
3. W22: K.21 and K.22 start on K.18, and K.23 on K.19, as soon as the PR below is `ai-approved` or merged. Two builders at once; the third ticket starts when a slot is free.
4. Digest B4a: K.18 and K.19. Merge order: K.18, K.19.
5. Decision D1 is approved (Q-34). K.20 starts only when a candidate has passed the entry gate with the measurement report of K.19. If no candidate passes, K.20 ends with its numbers.
6. Digest B4b: K.21, K.22 and K.23. Merge order: K.21, K.22, K.23; K.22 is rebased onto K.21.
7. W24: K.24 starts when K.21 and K.22 are `ai-approved` or merged. It runs the free full coverage run, proposes the configuration, and waits for the go-ahead before any paid run.
8. Digest B4c: K.20, if it was built, and K.24.

Maintainer steps: three batch approvals; the model after the entry gate (Q-35); a go-ahead for each paid run (Q-36); the replacement of the headline, if the rule of K.24 allows it. Decision D1 is given (Q-34). Everything else is an escalation in the fixed form of spec section 8.

Changes in this file for the lane:

| Section | Change |
|---|---|
| Header, 3 | The count of briefs; seven rows in the ticket table; two additions to the security-relevant list |
| 4 | Seven nodes and sixteen arrows in the graph; seven rows in the dependency table; "Unblocks" of K.15 |
| 5 | Waves W21 to W24; three notes on the order; batch B4 with the sub-batches B4a, B4b and B4c |
| 6 | One row in the sprint table; seven rows in the ticket table that `check-brief-waves.py` reads |
| 7, 8 | Seven rows in the test plan; one sentence on the manifest |
| 11 | Q-34, Q-35 and Q-36 |
| 12 | C-41 to C-45 |

Not changed: the brief of K.15 (its field "Unblocks" does not name the lane; the dependency table in section 4 does), the briefs of the P2 tickets (C-42), the brief of K.4 (C-44), and the spec.

Consistency checks after the change:

```
$ python3 docs/loop/scripts/check-brief-scope.py
OK: 48 briefs — scope matches Files lists.
$ python3 docs/loop/scripts/check-brief-waves.py
OK: 48 tickets match PLAN.md wave table (yaml + prose).
```

### Fix round 1 of the lane briefs (PR #111)

The fast review approved the briefs. The deep review asked for changes: one blocking finding and small ones. Decision D1 was answered in the same round.

| Change | Resolves |
|---|---|
| K.22: `packages/core/src/adapters/surrealdb.ts` and `tests/core/source-timestamp.test.ts` are in scope. `create` stores a valid source time of the caller and writes the time of the create without one. Port-gate guard, the summary counts `eventTimeChecked` and `eventTimeMatched`, and `--event-time on` is refused in intelligence mode. Sections 3, 5, 7, 12 (C-42) and 19 follow. | Deep review, blocking: the adapter writes `time::now()` into `source.timestamp`, and the brief forbade every change under `packages/`, so K.22 could not be built |
| K.23 and section 5: K.22 and K.23 change `adapters/surrealdb.ts` in the same wave. K.24: the stored source time is named as a change of the product. | Follows from the row above |
| Q-34, C-44, K.20, sections 3, 4, 5 and 19: decision D1 is approved. K.20 keeps the entry gate and Q-35. | Decision of the maintainer on 2026-12-29 |
| K.18 delivers the local `/embeddings` stub as a fixture file (`tests/benchmark/fixtures/lme-embedding-stub.ts`); K.21 and K.22 import it for their child runs | Deep review, minor: K.21 did not say how its runs of `run.mjs` stay offline |
| K.23: the added REST cases use `POST /search`; `POST /memories/search` drops the option in `VectorSearchSchema`, which is out of scope | Deep review, minor |
| Section 3: the type of K.18 is `new`, as in its brief; the count of PRs with a second opinion is 17 | Deep review, minor |

The two consistency checks above give the same output after the round.

## 20. Answer wave: K.25 to K.27

Section 19 records the retrieval lane. This section records the answer wave, which the maintainer asked for after the lane run of K.24: three tickets that close the largest gaps of that run with changes to the product.

The numbers of the lane run over 500 questions (search depth 20, two neighbour turns, the local English reranker, protocol v2, official judge prompts, event time, rank order), from the result file of K.24 on `main` at commit `7e8cd19`: 82.2 percent overall; single-session-user 87.1, multi-session 78.9, single-session-preference 26.7, temporal-reasoning 84.2, knowledge-update 92.3, single-session-assistant 94.6 percent; 27 of 30 abstention questions right. Of the 89 wrong answers 32 are the fixed refusal sentence in reply to a question that has an answer, and for 21 of these every answer turn was in the context. 22 are preference questions; for 19 of them every answer turn was in the context, and the reader gave a general recommendation. 28 are multi-session questions; for 12 of the 27 that have an answer every answer turn was in the context. The planning started from a count of 39 refusals, 27 of them with the evidence in the context; that count includes refusals in other words than the fixed sentence (plan notes of K.26).

| Ticket | Why | Depends on | Sub-batch | Wave |
|---|---|---|---|---|
| [K.26](tickets/K.26.md) | 32 of the 89 wrong answers are the refusal sentence, most of them with the evidence in the context. The product has no reader at all: the only one is in the harness. K.26 adds an answer service to the core and the route `POST /answer`. The model must quote the passages that relate to the question before it may refuse, the service checks the quotes, and a refusal with valid quotes gets a second look at the quoted entries alone. | K.24 | B5a | W25 |
| [K.25](tickets/K.25.md) | The preference type is at 26.7 percent although its evidence is retrieved: a preference is stated once, in passing, and is one of about 50 context entries. K.25 extracts preferences, habits and personal facts from the user's messages at ingest, each with a quoted evidence, stores them as tagged memories in the namespace, returns them through a search option as a group of their own, and gives the answer service a rule for personal answers. | K.24, K.26 | B5b | W26 |
| [K.27](tickets/K.27.md) | Multi-session has more wrong answers than any other type: a count needs every occurrence across many sessions. K.27 makes the answer list each occurrence with its value before it computes and returns the list with the dates. An optional decomposition lets the model write up to four sub-queries, whose result pages are fused before the context is built. | K.24, K.26 | B5b | W26 |

Design decisions that hold for the three tickets:

- The reader moves into the product. A prompt that exists only in the harness would raise a number without changing what a user gets. The harness gets the option `--answer service` and measures the service of the core; the protocols `v1` and `v2` of the harness and the published results stay.
- One protocol text for every question (spec 7.5). K.26 writes it as named parts; K.25 and K.27 each add one part. No part names a data set or a question type, and no model call gets a question id or type.
- One reply grammar. K.26 defines and implements it in full: note lines with the label of an entry, further labels, a quote and an optional value, an optional `COMPUTE:` line, and the answer. An entry label is a number for the history and `P` with a number for the profile. K.25 and K.27 write their protocol parts in that grammar and do not change the parser.
- Everything new is opt-in. `POST /answer` is a new route. The search option `profile`, the ingest field `extract` and the answer option `decompose` are off by default, and with the defaults a search and an ingest behave as on `main`. No new environment variable, no new MCP tool.
- No model call in the write path of a memory (spec 7.4). The profile extraction is part of the conversation ingest, which is a job and already calls a model.
- One namespace. The answer service, the profile group and the search over several queries never read across namespaces; each brief has tests for it.
- The question sets are derived, not chosen. `subsets.mjs` of K.26 derives five sets from the records of the lane run by rules and a seed and commits the ids: the 30 preference questions, the 30 abstention questions, the 32 wrongly refused questions, the 28 wrong multi-session answers, and a control set of 60 questions that the lane run answered right, 10 per group. The five sets hold 155 different questions. The file holds no question text and no answer text.
- Each gate measures its own ticket. K.26 is compared with the lane run. Its gate run also answers the preference questions and the wrong multi-session answers, without a threshold, and commits the result per question. K.25 is compared with that record, as it is on `main` once K.26 is merged. K.27 is merged after K.25 and is compared with a baseline pass of its own on the base commit, `main` after K.25, and reports the record of K.26 next to it. What an earlier ticket recovers in a set, and what a second run of failed questions recovers by itself, is then in the baseline and not in the gain.
- A gate record is valid only for the code it was measured on. The harness writes a source hash into the record: a SHA-256 over the source of the core, the scripts of the harness and the set file. A record is valid for a head when the harness prints the same hash on that head. A commit or a rebase that changes a measured file makes it stale, and a stale record is reported as stale and replaced by a new run or by `na`. The one exception, a change that alters neither what a model receives nor how a reply is read, is decided by the stage `second`. The rule is in the brief of K.26 and holds for the three tickets.
- A paid gate run is made only on a head that is rebased onto `main` with every dependency merged. The build and the free checks may be stacked on an `ai-approved` K.26; a paid run may not. K.27 makes its gate run after its rebase onto the merged K.25, because that rebase changes the protocol text for every question: a record from before it would be stale, so none is made.
- A committed gate record holds no text. It has no answer, no value from the environment (the public configuration of a normal run keeps the database URL and user), and an error as a code instead of the message, which can name a host. A test of K.26 checks every file in the directory of the gate records, so it covers the records of K.25 and K.27 as well.
- Every gate runs the lane configuration. The answer service caps its context at 60,000 characters by default, which fits its default search. 46 of the 500 contexts of the lane run are larger, 13 of them among the 30 preference questions. K.26 adds the harness flag for the cap, every gate run of the wave sets it to 200,000, and a free check with no model call must report no cut context before a paid run.

Gates, one run each, only with a go-ahead (Q-37):

| Ticket | Sets | Questions | Pass | Tokens of one run (estimate) |
|---|---|---|---|---|
| K.26 | wrongly refused, abstention, control; preference as the baseline of K.25 and wrong multi-session answers as the reference for K.27 | 155 | at least 12 of 32; at least 26 of 30; at least 57 of 60; net gain at least 8, each question counted once; no threshold on the two other sets | reader 2.1 million input and 65,000 output; judge 45,000 input |
| K.25 | preference, control | 90 | at least 20 of 30, and at least 6 more than the record of the merged K.26; at least 57 of 60 | extraction 4 to 5 million input and 0.5 million output on a cold cache, none on a warm one; reader 1.1 million input and 35,000 output; judge 25,000 input |
| K.27 | wrong multi-session answers, control; two variants, and a baseline pass on the base commit | 88, twice, and 28 | at least 8 of 28, and at least 4 more than the baseline pass, in the better variant; at least 57 of 60 in the same variant | reader 2.8 million input and 90,000 output; judge 56,000 input |

In every gate: no context is cut, at most 2 errors per run or pass, and a record with the source hash of the head that is reviewed.

One run of each gate is about 10 to 11 million input tokens and 0.7 million output tokens in total; with one rerun of each, about 16 to 17 million and 0.9 million. The reader and judge figures are scaled from the token counters of the lane run (11,800 input and 230 output tokens per question for the reader). Every brief has a stop limit above its estimate.

Risks of the wave, and what guards each:

- A reader that is pushed to answer answers the abstention questions too. Guard: the second look of K.26 must refuse when the quoted passage is about another item, and the gate keeps at least 26 of 30.
- A profile block distracts the model on a question that asks for a fact. Guard: the control set of K.25; the profile is never part of the ranking, so the coverage numbers of the lane cannot fall.
- The extraction invents a preference. Guard: an item without a quote from a user message is dropped without a model; the gate report counts the dropped items.
- Sub-queries bring passages that are close but not asked for, and a count goes up. Guard: the decomposition is off by default, is measured against the variant without it, and is recommended only with a measured gain.
- For 15 of the 27 wrong multi-session answers the evidence was not all in the context. Guard: the threshold of K.27 is a floor of 8 of 28 and a gain of 4 over its baseline pass, which the reader rule can reach alone, and the report splits the result by that field, so a miss is attributed to the search or to the reader.
- Prompts are tuned on the questions. Guard: the builders read counters, not data set texts, between two runs; a change of wording is justified without naming a question; the stage `second` checks that (Q-38).
- Stored content goes to a model endpoint before the sensitivity gate of P1.1 exists. Guard: the route answers 503 without a configured model, the documentation says what is sent, and the brief of P1.1 carries the requirement as of this change (C-47).
- K.25 and K.27 are built at the same time on the same service. Guard: the reply grammar and its parser belong to K.26 alone, with a contract test that both tickets keep unchanged; each of the two briefs stops and asks the planner instead of changing them; and K.27 adds a test of the two tickets together when it is rebased onto K.25, before its gate run.
- A gate result is reported for code that was not measured: a fix after the run, or the rebase of K.27 onto K.25. Guard: the source hash in every gate record, the validity rule, and the order of K.27 (rebase, then gate run).
- A gate record carries an address or a message of the run environment into a public repository. Guard: the form of a gate record and the test of K.26 over the directory of the records.
- The gates are developed and measured on the same 500 questions. There is no hold-out set. Guard: the sets are fixed by rules before any code exists, the builders do not read question texts between runs, and the full-run ticket must state the limit next to its result (Q-39).

Latency in the product: no write and no search without the new options gets slower. An answer is the search plus one model call, and for a part of the answers a second short call (K.26). A search with `profile` makes one more index query (K.25). An ingest with `profile` makes one model call per chunk of user text, in the job (K.25). An answer with a decomposition makes one short model call and up to four more searches (K.27).

Review of the wave (Q-38, C-48): every ticket has three required stages, `reviewStages: [fast, deep, second]`. R1-fast is composer-2.5 in every round, R1-deep is grok-4.7, and the stage `second` is claude-fable-5-2, a new agent. The key of that stage in a verdict is `second` (`"stage": "second"`, `"model": "claude-fable-5-2"`); the verdict schema has no key of its own for it. The review limits are those of spec 5.1. The planning and the replanning are claude-fable-5-2 as in spec section 6.

How the loop runs the wave:

1. The briefs are on `main` first. The loop checks read a brief from the base ref, so no ticket PR carries its own brief.
2. K.24 is merged; its result file is on `main`. The set rules of K.26 read it.
3. W25: the orchestrator starts K.26 on `main`. The go-ahead for its gate run is asked for with the start (Q-37).
4. Digest B5a: K.26, with its gate result.
5. W26: K.25 and K.27 start on K.26 as soon as it is `ai-approved` or merged, in parallel, two builders. Build, free checks and review rounds do not wait. Neither makes a paid run while it is stacked on an unmerged PR.
6. K.26 is merged. K.25 rebases onto `main` and makes its gate run, against the record of K.26 on `main`.
7. Digest B5b, first part: K.25, with its gate result. The go-ahead for the gate run of K.27 is asked for with it (Q-37).
8. K.25 is merged. K.27 rebases onto `main`, adds the test of the two tickets together, and makes its gate run: the baseline pass on the base commit, then the two variants on the head. Its three review stages approve that head.
9. Digest B5b, second part: K.27, with its gate result.
10. After B5b the planner proposes the configuration of a full run from the three gate reports (Q-39).

If K.25 is closed without a merge or is escalated, K.27 does not decide for itself: the planner changes the brief of K.27 so that its gate runs on `main` without K.25.

Recommended build order: K.26, then K.25 and K.27 in parallel. K.26 comes first for three reasons: the other two extend its service and write in its reply grammar, it commits the question sets that all three gates use, and it addresses the largest group of wrong answers. Of the two parallel tickets K.25 has the larger expected gain and the larger gate run; K.27 is the smaller ticket. K.25 is merged first, and K.27 makes its gate run on the head rebased onto it.

Maintainer steps: three approvals (B5a, and B5b in two parts); a go-ahead for each gate run (Q-37); the routing, if it is not the proposed one (Q-38); the decision on a full run (Q-39). Everything else is an escalation in the fixed form of spec section 8.

Changes in this file for the wave:

| Section | Change |
|---|---|
| Header, 3 | The count of briefs; three rows in the ticket table; two additions to the security-relevant list; 20 PRs have the stage `second` |
| 4 | Three nodes and six arrows in the graph; three rows in the dependency table; "Unblocks" of K.24 |
| 5 | Waves W25 and W26; three notes on the order; batch B5 with the sub-batches B5a and B5b |
| 6 | One row in the sprint table; three rows in the ticket table that `check-brief-waves.py` reads |
| 7, 8 | Three rows in the test plan; one sentence on the manifest |
| 11 | Q-37 to Q-40 |
| 12 | C-46 to C-48 |

Changed outside the wave: one plan note each in the briefs of P0.5, P1.1, P1.4 and P1.5 (C-47). Not changed: the brief of K.24 (its field "Unblocks" does not name the wave; the dependency table in section 4 does), the briefs of P2.1 and P2.4 (C-47), the reviewer package and the verdict schema (C-48), and the spec.

Consistency checks after the change:

```
$ python3 docs/loop/scripts/check-brief-waves.py
OK: 51 tickets match PLAN.md wave table (yaml + prose).
$ python3 docs/loop/scripts/check-brief-scope.py
SCOPE MISMATCHES:
K.20: file not in scope: scripts/loop/check-deps.mjs
```

The scope check reports no mismatch for K.25, K.26 and K.27. The one line it prints is about the brief of K.20 and is the same on `main` before this change: that brief names `scripts/loop/check-deps.mjs` in its "Files" section and as a protected-path exception, not in its `scope` list. It is not changed here, because K.20 is not part of this planning step.

### Fix round 1 of the wave briefs (PR #122)

The deep review asked for changes: three blocking findings. K.24 was merged between the first version of the briefs and the review, so its result file could be read.

| Change | Resolves |
|---|---|
| The stage `second` is a required stage of every ticket of the wave and is claude-fable-5-2: `reviewStages: [fast, deep, second]` in K.25, K.26 and K.27, the field tables and the `verdict` rows of the three briefs, Q-38, the new C-48, sections 3 and 5. The planner's check of the gate reports as a PR comment is dropped; the stage does that check. | K25P-F-1: claude-fable-5-2 was not a required review stage, and K.27 had two stages |
| The set of wrongly refused questions has 32 questions, 21 of them with every answer turn in the context, as the rule of the brief gives on the committed result file. K.26: expected size, threshold (at least 12 of 32, aim 16), gains minus losses (at least 8), 112 questions, the split 21 and 11, the token budget. The statement that K.24 is not on `main` is replaced by the verified counts in the three briefs, C-46 and this section. Q-37, Q-39 and sections 7 and 20 follow. | K25P-F-2: the gate was pinned to 39 questions, and the result file gives 32 |
| One reply grammar, defined and implemented in full by K.26 ("Reply format" in the interfaces of its brief): entry labels for the history and for the profile, further labels, a quote, an optional value, an optional `COMPUTE:` line; no date on a note line, the service returns it; up to 30 notes with a `COMPUTE:` line; 2,000 output tokens for the first call. The parser moves to `notes.ts` and has tests for every part. K.25 and K.27 use the grammar, drop `notes.ts` from their scope, and each has an escalation trigger instead of a parser change. | K25P-F-3: K.25 and K.27 specified note lines that did not fit together |
| K.27: the threshold is at least 8 of 28 (aim 12) instead of 10 (aim 14). The result file shows that every answer turn was in the context for 12 of the 27 wrong multi-session answers that have an answer; the brief says what that means for the two variants, and the report splits the result by that field. | Follows from reading the result file; not a finding of the review |
| The token budgets of the three gates are scaled from the token counters of the lane run. K.25: the context has about 50 entries, not 100, and 27 of the 30 preference questions had every answer turn in the context. | Follows from reading the result file |

The two consistency checks above give the same output after the round. Fix round 2 replaces two figures of this table: the gate run of K.26 has 155 questions, and the threshold of K.27 is a gain over the gate record of K.26.

### Fix round 2 of the wave briefs (PR #122)

A second review, by claude-fable-5-2 on the first version of the briefs, asked for changes with twelve findings. Fix round 1 had already resolved F-1, F-2, F-5 and the grammar part of F-10. This round resolves the rest.

| Finding | Change |
|---|---|
| F-1: claude-fable-5-2 as a review stage | Round 1. Added here: the key of the stage in a verdict is `second`, stated in Q-38, in this section and in the three briefs; the rule for W26 when both builder slots are taken (section 5). |
| F-2: set sizes | Round 1. Added here: the count of refusals in other words is given as 5 to 8, because it depends on the wording that is searched for. |
| F-3: the context cap cuts lane contexts | K.26 owns the flag `--answer-context-chars` (moved from K.27), adds `buildContext` to the answer service, and the harness builds the contexts without a model call under `--retrieval-only`. Every gate command of the wave sets the cap to 200,000, and each gate has the row "questions with a cut context: 0" and the free check before a paid call. The default of the product stays 60,000 and is documented as fitting the default search. |
| F-4: K.25 and K.27 measured against the lane run | The gate run of K.26 covers all five sets (155 questions) and commits the result per question. K.25: at least 20 of 30 and at least 6 more than that record. K.27: at least 4 more than that record in the better variant, in place of 8 of 28 against the lane run. Both report their set split by membership in the set of K.26. A missing or unfitting record is an escalation trigger. Q-37 and Q-39 follow. |
| F-5: an output limit that depends on the reply | Round 1: one limit of 2,000 output tokens for every first call. |
| F-6: the pin test of K.24 | The three briefs name `tests/benchmark/lme-results.test.ts` as a guard and say where additions to the harness README and the changelog go. |
| F-7: the sensitivity requirement comes too late | C-47: the requirement is recorded now. One plan note each in the briefs of P0.5, P1.1, P1.4 and P1.5; the files and tests of P1.1 and the recheck of P1.4 and P1.5 at the replanning after gate G0, before W12. The reason why the tests are not written now is in C-47. |
| F-8: `profile` on a search without a namespace | K.25: the option needs one namespace. `POST /search` answers 400 and the MCP tool an invalid-parameters error for an unbound caller without a namespace. The route file is in the scope, with tests for the route and the tool. |
| F-9: review limits | The three briefs use the limits of spec 5.1: 4 rounds and 5 fix iterations for K.25 and K.26 (size L), 3 and 4 for K.27 (size M). No deviation is left to record. |
| F-10: the seam between K.25 and K.27 | K.26 adds `tests/core/answer-reply-grammar.test.ts`, the contract of the grammar with both kinds of labels, which K.25 and K.27 keep unchanged. Each of the two tests that the example reply of its protocol part is parsed without a dropped line. K.27 adds a test of the profile group with several queries and of an enumeration that names a profile entry, with its rebase onto K.25. |
| F-11: no hold-out set | Q-39 and the risk list of this section: the full-run ticket states the limit next to its result, and the lane figure of K.24 stays the reference until then. |
| F-12: small gaps | `--model-dir` in every run command of the three briefs; `docs/novacortex-docs/index.md` in the scope of K.26 and K.25; the net gain of K.26 counts each of the 80 questions of its two guard sets once. |

The two consistency checks above give the same output after the round.

### Fix round 3 of the wave briefs (PR #122)

The stage `second` (claude-fable-5-2) reviewed the head of fix round 2 and asked for changes with nine findings, F-13 to F-21 in its own count, one of them blocking. The stages fast and deep had approved that head; the deep stage had left two remarks on wording, which this round takes up as well. Where this round replaces a statement of the two tables above, the row says so.

| Finding | Change |
|---|---|
| F-13 (blocking): no validity rule for the gate records of K.25 and K.27, and the rebase of K.27 onto K.25 changes the protocol hash | K.26 defines the rule "Validity of a gate record" for the wave: the harness writes the commit and a source hash (a SHA-256 over the source of the core, the harness scripts and the set file) into the public configuration and prints the hash with `--source-hash`; a record is valid for a head with the same hash; a change of a measured file makes it stale; a stale record is replaced by a new run or by `na`; one exception is decided by the stage `second`. K.25 and K.27 refer to the rule. K.27: a record from before the rebase onto K.25 is stale, so the gate run is made after that rebase, and none before it. Q-37, sections 5, 7 and 20 follow: the go-ahead of K.27 is asked for when K.25 is merged, and B5b has two digests. |
| F-14: the baseline "on `main`" against a start on an `ai-approved` K.26 | A stacked ticket builds and runs its free checks, and makes no paid run. K.25 makes its gate run on a head rebased onto `main` after K.26 is merged, against the record of the merged K.26, and checks the source hash of that record against its base commit. Waiting for the merge is not an escalation; a missing or unfitting record after the merge is. K.27 no longer reads its baseline from the record of K.26: its head holds K.25, so it measures a baseline pass on its base commit (28 questions, `gates/K.27-base.json`) and reports the record of K.26 next to it. This replaces "K.25 and K.27 are compared with that record" of fix round 2 for K.27. |
| F-15: K.27 has a gain and no floor | The threshold of K.27 is at least 8 of 28 and at least 4 more than its baseline, in the better variant (aim 12, and 7 more). The trigger, the plan note, section 7 and the gates table follow. |
| F-16: K.27 is sized M with 20 files in its scope | K.27 is size L: 21 files in the scope, 10 of them source files; 20 iterations, 4 review rounds and 5 fix iterations per round. Section 3, C-48 and the brief follow; the stage `second` of K.27 now follows from spec 3.6 too, and 20 PRs have a second opinion. W26 has two L tickets at the same time; section 5 records the exception and its reason. This replaces "3 and 4 for K.27 (size M)" of fix round 2 and "K.27 had two stages" as the only reason for its third stage. |
| F-17: a committed gate record can hold environment values and error messages | A gate record (`--record-answers off`) leaves out `surrealUrl`, `surrealUser` and an `llmModel` that was not passed as a flag, and stores an error as one of five codes. K.26 adds `tests/benchmark/lme-gate-records.test.ts`: it produces a record with marker values in the environment and a failing endpoint and finds none of them in the file, and it checks every file under `gates/` for URLs, absolute paths, token patterns and any string outside ids, set names and codes. K.25 and K.27 name the test in their `secrets` and `regression` rows and keep it unchanged. |
| F-18: K.26 does not know that two of its protocol sentences are replaced | K.26: the rule on counting and the rule on suggestions are named parts of their own; K.27 and K.25 replace them; no test of K.26 asserts their wording. |
| F-19: "`notes.ts` is byte for byte the file of the base" has no mechanism | It is a review check with its command, `git diff --quiet <BASE> -- packages/core/src/services/answer/notes.ts`, in the verification commands of K.25 and K.27, and no longer a test case. The contract test of the grammar stays the guard in CI. |
| F-20: the field `sets` is not in the list of record fields | K.26: a record of a run with `--question-set` names the sets that hold its question, with a test. |
| F-21: `$` prompts in the validation block of the PR text | Removed in the PR text. |
| Deep stage: section 3 says that the P briefs are not changed | Section 3 now says which four briefs get a plan note for C-47 and which two are unchanged. |
| Deep stage: "`7e8cd19` changes none of the source files this brief cites" | The three briefs say what changed between `1170ee4` and `7e8cd19`: no file under `packages/` and no harness script, but `CHANGELOG.md`, the harness README, the result files and the pin test of K.24. |

The two consistency checks above give the same output after the round.
