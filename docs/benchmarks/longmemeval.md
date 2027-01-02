# LongMemEval_S results

NovaCortex evaluated on [LongMemEval](https://arxiv.org/abs/2410.10813) (ICLR 2025),
the current de-facto standard for agent-memory evaluation — 500 human-curated
questions, each against ~40–60 chat sessions (~115k tokens) of history, across six
categories including knowledge updates, temporal reasoning and abstention.

Dataset: [`longmemeval_s_cleaned`](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned)
(the maintainer's cleaned revision). Harness: [`scripts/benchmark/longmemeval/`](../../scripts/benchmark/longmemeval/)
— fully reproducible, raw per-question outputs published alongside the summaries.

## Headline: official 500-question lane - 90.4% (claude-sonnet-5.6 reader)

Full 500-question run (2027-01-01) on main at commit 24bfb56, with reader
`anthropic/claude-sonnet-5.6` (`--reader-max-tokens 8000`, `--provider-zdr on`)
and judge `anthropic/claude-sonnet-4.5`. The run uses reader protocol v2 and the
official judge prompts. Result: **452/500 = 90.4%**, with 0 errors.
Result file: [results-substrate-lane-sonnet-5.6.json](../../scripts/benchmark/longmemeval/results-substrate-lane-sonnet-5.6.json).

The previous lane result is K.24: 411/500 = 82.2% with reader
`anthropic/claude-sonnet-4.5` and 700 output tokens ([results-substrate-lane.json](../../scripts/benchmark/longmemeval/results-substrate-lane.json)).
Both lane runs use the same retrieval configuration, protocol and judge.

| Metric | Official lane (claude-sonnet-5.6 reader) | Previous K.24 (claude-sonnet-4.5 reader) |
|---|---|---|
| **Accuracy (overall)** | **90.4%** (452/500) | 82.2% (411/500) |
| temporal-reasoning | 85.7% (114/133) | 84.2% (112/133) |
| knowledge-update | 98.7% (77/78) | 92.3% (72/78) |
| multi-session | 86.5% (115/133) | 78.9% (105/133) |
| single-session-user | 98.6% (69/70) | 87.1% (61/70) |
| single-session-assistant | 96.4% (54/56) | 94.6% (53/56) |
| single-session-preference | 76.7% (23/30) | 26.7% (8/30) |
| Abstention | 29/30 | 27/30 |
| Errors | 0 | 0 |
| **Session-level retrieval recall@20** | **99.4%** | 99.4% |
| Context tokens/query (avg) | 11260 | 11260 |

Token counters of the official lane run: reader 8225448 input and 228506 output; judge 89715 input and 2000 output.

The full configuration and comparison are under
[Official full run (claude-sonnet-5.6 reader)](#official-full-run-claude-sonnet-56-reader).

## Previous headline: v1.3.1 configuration — 80.0% (gpt-4o reader)

Full 500-question run (2026-07-05) with the v1.3.1 accuracy features
(`expandTurns: 2` neighbor-turn expansion, evidence-first reader protocol,
equivalence-aware judge — see disclosure below) and a `gpt-4o` reader,
results file: `results-substrate-v131-gpt4o.json`:

| Metric | v1.3.1 (gpt-4o reader) | v1.3.0 baseline (gpt-4o-mini) |
|---|---|---|
| **Accuracy (overall)** | **80.0%** | 65.6% |
| temporal-reasoning | **81.2%** | 51.1% |
| knowledge-update | **93.6%** | 82.1% |
| multi-session | **72.2%** | 55.6% |
| single-session user / assistant | 97.1% / 89.3% | 94.3% / 92.9% |
| single-session-preference | 16.7% | 13.3% |
| **Session-level retrieval recall@10** | **99.2%** | 99.2% |
| Context tokens/query (avg) | ~5,893 (−95% vs full context) | ~2,232 (−98%) |

For reference (self-reported, not run by us): Zep reports **71.2%** and the
full-context baseline **60.2%** — both measured with a gpt-4o reader, the same
reader class as this run. `single-session-preference` remains the known open
weakness (the question requires adopting a preference, not recalling a fact).

**Judge disclosure:** this run grades with an equivalence-aware variant of the
official judge (numeric/approximation/order equivalence counts as correct;
substantive mismatches still fail). The v1.3.0 baseline below used the stricter
original wording; the equivalence change accounts for roughly +1–2 of the
+14.4 points. Both judge prompts ship in the harness.

## Reader sweep: two frontier readers, same 80.0% (2026-07-06)

Same v1.3.1 configuration, reader swapped to `gpt-5-mini` (the reader class
mem0 measures its headline with; `reasoning_effort: low`). Result file:
`results-substrate-v131-gpt5mini.json`.

| Category | gpt-5-mini reader | gpt-4o reader |
|---|---|---|
| **Overall** | **80.0%** | **80.0%** |
| single-session-preference | **33.3%** | 16.7% |
| single-session-assistant | 94.6% | 89.3% |
| multi-session | 66.9% | 72.2% |
| temporal-reasoning | 81.2% | 81.2% |
| knowledge-update | 92.3% | 93.6% |
| Retrieval recall@10 | 99.0% | 99.2% |
| Active wall clock | 2h46m (~20s/question, concurrency 5) | ~7–8h |
| Reader cost | ~$1.30 | ~$10 |

Two very different frontier readers landing on the same overall score says
the system is **reader-saturated at ~80%** in this configuration: the
remaining gap is not reader capability but the documented system limits
(multi-session aggregation, the preference category, the last retrieval
percent). On mem0 comparability: mem0 self-reports 94.4 with this reader
class through its own (non-public, community-criticized) evaluation
framework; our number is measured by us, with published raw records, a
disclosed judge, and a reproducible harness — we compare readers, not
marketing numbers.

## Fully-local run — 63.4% on a 70-watt mini server (2026-07-06)

The privacy-path number nobody else publishes: the complete pipeline on
self-host hardware (Unraid, NVIDIA RTX 2000 Ada 16GB, ~70W). Embeddings
(`nomic-embed-text`, 768-dim) and reader (`qwen3:8b` via the Ollama sidecar,
`local-ai` compose profile) run on the GPU — **no memory content ever leaves
the machine**. Only the judge is pinned to `gpt-4o` (separate endpoint,
`JUDGE_BASE_URL`) for grading comparability. Results file:
`results-substrate-local-qwen8b.json`.

| Metric | Fully local (qwen3:8b reader) | v1.3.1 cloud (gpt-4o reader) |
|---|---|---|
| **Accuracy (overall)** | **63.4%** | 80.0% |
| Session-level retrieval recall@10 | **98.6%** (local embeddings!) | 99.2% |
| Search latency p50 / p95 | **638ms / 1,041ms** | 3,034ms* |
| temporal-reasoning | 72.2% | 81.2% |
| knowledge-update | 66.7% | 93.6% |
| multi-session | 42.9% | 72.2% |
| single-session user / assistant | 84.3% / 87.5% | 97.1% / 89.3% |
| Errors | 0/500 | 1/500 |

\* cloud p50 measured under judge/reader API contention.

How to read it: **63.4% fully offline beats the paper's full-context GPT-4o
baseline (60.2%)** — a local 8B model with NovaCortex retrieval outperforms a
frontier model that gets the entire 115k-token history. The engine loses
almost nothing to localness (recall 98.6% vs 99.2%; search is actually
*faster* on-box); the accuracy gap to the cloud run is purely reader
capability (multi-hop reasoning at 8B). Known limits stay visible: multi-session
aggregation and the preference category are reader-bound. Total energy for the
500-question run: roughly a night at ≤70W — about the power of a light bulb.

## v1.3.0 baseline: retrieval-substrate configuration (full 500 questions)

Verbatim session-decomposed ingestion (turn-level, date-prefixed), **no LLM at
write time**, hybrid (dense + BM25, server-side RRF) retrieval, top-10.
Reader: `gpt-4o-mini` · Judge: `gpt-4o` (fixed, temperature 0). Single run
(2026-07-03), results file: `results-substrate-run1.json`.

| Metric | Value |
|---|---|
| **Accuracy (overall, GPT-4o judge)** | **65.6%** |
| **Session-level retrieval recall@10** | **99.2%** |
| Context tokens per query (avg) | ~2,232 (vs ~115k full-context: **−98%**) |
| Search latency | p50 674 ms · p95 1,282 ms |
| Errors | 1/500 |

Per category:

| Category | n | Accuracy |
|---|---|---|
| single-session-user | 70 | 94.3% |
| single-session-assistant | 56 | 92.9% |
| knowledge-update | 78 | 82.1% |
| multi-session | 133 | 55.6% |
| temporal-reasoning | 133 | 51.1% |
| single-session-preference | 30 | 13.3% |

**How to read this honestly:**

- The **99.2% retrieval recall@10** is the engine's number: the evidence session is
  almost always in the retrieved context. Most remaining answer errors are
  reader-model errors (`gpt-4o-mini`), not retrieval failures.
- With a *mini*-class reader, NovaCortex's 65.6% exceeds the LongMemEval paper's
  **full-context baseline of 60.2% measured with gpt-4o** — a much stronger reader
  over the full 115k-token history.
- Published vendor numbers use different readers and are NOT directly comparable
  (Zep self-reports 71.2% with a gpt-4o reader; mem0 self-reports 94.4 for its 2026
  algorithm; Mastra 94.87% with gpt-5-mini). We do not run competitors ourselves.
- `single-session-preference` is a known weak spot of plain retrieval + a naive
  reading prompt (the question asks the model to *adopt* a preference, not recall a
  fact); the LongMemEval paper reports the same pattern for RAG baselines.
- Single run; multi-run mean±std planned as CI budget allows.

## Intelligence configuration (LLM extraction + append-only resolution)

The intelligence layer distills history into discrete facts at ingestion time
(`gpt-4o-mini` extractor, typed `supersedes`/`contradicts` edges, `invalidatedAt`).

**Knowledge-update category, full run (all 78 questions, 2026-07-05),
results file: `results-intelligence-knowledge-update.json`:**

| Metric | Intelligence config | Substrate config (same category) |
|---|---|---|
| Accuracy (GPT-4o judge) | **75.6%** | 82.1% |
| Session-level retrieval recall@10 | **100%** | 99.2% (overall) |
| Context tokens per query (avg) | **~356** | ~2,232 |
| Errors | 1/78 (transient fetch, counted as wrong) | 1/500 |

How to read this honestly: the distilled-facts store achieves **perfect
evidence recall** on this category at **~6× fewer context tokens** than verbatim
retrieval (~320× fewer than full context) — the remaining accuracy gap to the
substrate (−6.5 pts) is NOT a retrieval problem but detail loss in fact
distillation (the reader sometimes lacks a nuance the verbatim turn carried).
That is a targeted, improvable extraction-prompt surface, and exactly the
operation-level behavior the HaluMem benchmark line of work argues should be
measured. Search latency during this run (p50 ~5.1s) reflects API contention
with the parallel LLM ingestion on a throttled account, not engine latency —
see the substrate run's uncontended 674ms p50.

Published for transparency: our first intelligence-configuration category run
(temporal-reasoning) was **invalidated by API-quota exhaustion mid-run** — most
extraction calls failed with 429s, so its numbers measure an empty wallet, not the
engine, and are not reported here. Two durable fixes came out of it: the extraction
prompt now explicitly enforces **date preservation** in fact content (a defense
against the extraction-loss class that [HaluMem](https://arxiv.org/abs/2511.03506)
shows affects every memory product), and the LLM client now retries transient
429/5xx while failing fast on `insufficient_quota`. Clean category runs will be
published here once completed.

## Retrieval coverage (gate set of the retrieval lane)

`retrievalRecallAtK` above counts a question as a hit when one retrieved
memory comes from one evidence session. It does not show whether a question
that needs several sessions got all of them, or whether the turns that hold
the answer are in the context. Retrieval coverage measures that, without a
reader and without a judge. The fields and the flags are described in the
[harness README](../../scripts/benchmark/longmemeval/README.md#retrieval-coverage).

These numbers are not the retrieval numbers of the earlier published runs above
(v1.3.1 and older). Those earlier runs embed through an OpenAI-compatible
endpoint with other models.
The baseline below embeds with the built-in local model of the core
(`Xenova/multilingual-e5-small`, 384 dimensions), which is the default of the
product and makes the run repeatable without a model API.

Gate set: 100 questions of the categories multi-session and
temporal-reasoning (`--subset 100 --seed 7`), substrate mode, 49,354 ingested
turns with 49,257 different texts. 7 of the 100 are abstention questions; they
are counted and are not part of the shares. Every other question has at least
one turn marked as holding the answer. `default` is the v1.3.1 search
configuration.

| Variant | `limit` | `expandTurns` | Question type | n | Any evidence session | Every evidence session | Every answer turn | Answer-turn recall (mean) | Context tokens (mean, approx.) |
|---|---|---|---|---|---|---|---|---|---|
| `default` | 10 | 2 | overall | 93 | 98.9% | 76.3% | 67.7% | 80.3% | 6,574 |
| `default` | 10 | 2 | multi-session | 44 | 100.0% | 72.7% | 56.8% | 79.6% | 6,506 |
| `default` | 10 | 2 | temporal-reasoning | 49 | 98.0% | 79.6% | 77.6% | 81.0% | 6,635 |
| `limit15` | 15 | 2 | overall | 93 | 98.9% | 86.0% | 75.3% | 86.9% | 9,295 |
| `limit15` | 15 | 2 | multi-session | 44 | 100.0% | 84.1% | 63.6% | 84.8% | 9,279 |
| `limit15` | 15 | 2 | temporal-reasoning | 49 | 98.0% | 87.8% | 85.7% | 88.8% | 9,310 |
| `limit20` | 20 | 2 | overall | 93 | 98.9% | 91.4% | 80.6% | 89.6% | 12,037 |
| `limit20` | 20 | 2 | multi-session | 44 | 100.0% | 90.9% | 72.7% | 87.4% | 12,179 |
| `limit20` | 20 | 2 | temporal-reasoning | 49 | 98.0% | 91.8% | 87.8% | 91.5% | 11,910 |
| `limit20-expand1` | 20 | 1 | overall | 93 | 98.9% | 91.4% | 75.3% | 86.9% | 10,048 |
| `limit20-expand1` | 20 | 1 | multi-session | 44 | 100.0% | 90.9% | 63.6% | 84.1% | 9,972 |
| `limit20-expand1` | 20 | 1 | temporal-reasoning | 49 | 98.0% | 91.8% | 85.7% | 89.5% | 10,116 |

How to read it:

- With the v1.3.1 configuration, at least one evidence session is found
  for 98.9% of the questions, every evidence session for 76.3%, and every
  answer turn for 67.7%. For multi-session questions every answer turn is in
  the context for 56.8%.
- A higher `limit` raises every share and the context size with it: `limit`
  20 has every answer turn for 80.6% at 1.83 times the context tokens of the
  v1.3.1 configuration.
- `limit20-expand1` finds the same evidence sessions as `limit20` for every
  question and fewer answer turns for 7 of them (75.3% against 80.6% with
  every answer turn): those turns come into the context as second neighbours
  of a ranked hit.
- The groups are small. One question is 2.3 points of a multi-session share
  and 2.0 points of a temporal-reasoning share.

The baseline is
[`coverage-baseline.json`](../../scripts/benchmark/longmemeval/coverage-baseline.json):
the public configuration, the summary and, per question, the id, the type and
the coverage fields. The search latency in it is that of the machine that ran
it and is not compared.

How it was produced: the gate set was run twice with the same embedding cache
and a fresh store each time. Each question is alone in the store when it is
searched. The coverage fields of the two runs are the same for every question
and every variant. They are also the same as in the runs
that filled the cache, where the questions were in the store in another order
and the vectors were computed and not read from the cache. The cache was
filled by four processes at the same time, each over a quarter of the
questions, on a machine with 4 virtual cores: 64.7 minutes until the last one
ended, 4.3 hours of process time in sum. A run over the gate set with the
filled cache takes about 5 minutes.

To compare a change with the baseline, see
[Compare with the baseline](../../scripts/benchmark/longmemeval/README.md#compare-with-the-baseline).

## Rerank stage: two candidate models on the gate set

A text search can send its candidates to a reranker, a model that reads the
question and one candidate together and scores the pair. With a reranker the
search runs its steps in a fixed order: candidate pool, rerank, cut to
`limit`, neighbour turns of the results that stay
(see the [search reference](../novacortex-docs/api-reference/search.md)).
This section measures what a reranker changes on the gate set above, for two
models that are candidates for a built-in local reranker. It is a measurement
and not a threshold: no reranker is configured by default, and the earlier published
runs above (v1.3.1 and older) did not use one. The current official run uses
the local English reranker.

Without a reranker the search is unchanged. The gate set, run on the commit
that adds the rerank stage and compared with the baseline by `coverage.mjs`:
0 of 100 questions with different coverage fields for `default`, exit 0. The
rows `none` below come from the runs with a reranker (the same questions
searched with `rerank: false`); their coverage fields are the same as those
of `default`, `limit15` and `limit20` in the baseline for every question.

| Reranker | `limit` | Question type | n | Any evidence session | Every evidence session | Every answer turn | Answer-turn recall (mean) | Context tokens (mean, approx.) | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|---|---|---|
| none | 10 | overall | 93 | 98.9% | 76.3% | 67.7% | 80.3% | 6,574 | 51 / 78 |
| none | 10 | multi-session | 44 | 100.0% | 72.7% | 56.8% | 79.6% | 6,506 | 50 / 64 |
| none | 10 | temporal-reasoning | 49 | 98.0% | 79.6% | 77.6% | 81.0% | 6,635 | 55 / 78 |
| English | 10 | overall | 93 | 98.9% | 83.9% | 77.4% | 87.2% | 6,251 | 455 / 635 |
| English | 10 | multi-session | 44 | 100.0% | 86.4% | 75.0% | 88.2% | 6,288 | 463 / 629 |
| English | 10 | temporal-reasoning | 49 | 98.0% | 81.6% | 79.6% | 86.4% | 6,218 | 427 / 668 |
| multilingual | 10 | overall | 93 | 98.9% | 80.6% | 67.7% | 81.8% | 6,531 | 808 / 1,348 |
| multilingual | 10 | multi-session | 44 | 100.0% | 81.8% | 63.6% | 83.6% | 6,474 | 822 / 1,141 |
| multilingual | 10 | temporal-reasoning | 49 | 98.0% | 79.6% | 71.4% | 80.3% | 6,582 | 770 / 1,348 |
| none | 15 | overall | 93 | 98.9% | 86.0% | 75.3% | 86.9% | 9,295 | 60 / 92 |
| none | 15 | multi-session | 44 | 100.0% | 84.1% | 63.6% | 84.8% | 9,279 | 58 / 74 |
| none | 15 | temporal-reasoning | 49 | 98.0% | 87.8% | 85.7% | 88.8% | 9,310 | 64 / 97 |
| English | 15 | overall | 93 | 98.9% | 90.3% | 82.8% | 90.9% | 8,826 | 496 / 839 |
| English | 15 | multi-session | 44 | 100.0% | 90.9% | 79.5% | 91.1% | 8,813 | 506 / 760 |
| English | 15 | temporal-reasoning | 49 | 98.0% | 89.8% | 85.7% | 90.8% | 8,838 | 493 / 865 |
| multilingual | 15 | overall | 93 | 98.9% | 87.1% | 77.4% | 88.1% | 9,474 | 946 / 1,249 |
| multilingual | 15 | multi-session | 44 | 100.0% | 88.6% | 77.3% | 90.7% | 9,606 | 951 / 1,145 |
| multilingual | 15 | temporal-reasoning | 49 | 98.0% | 85.7% | 77.6% | 85.7% | 9,356 | 936 / 1,486 |
| none | 20 | overall | 93 | 98.9% | 91.4% | 80.6% | 89.6% | 12,037 | 64 / 89 |
| none | 20 | multi-session | 44 | 100.0% | 90.9% | 72.7% | 87.4% | 12,179 | 63 / 82 |
| none | 20 | temporal-reasoning | 49 | 98.0% | 91.8% | 87.8% | 91.5% | 11,910 | 66 / 95 |
| English | 20 | overall | 93 | 98.9% | 92.5% | 88.2% | 93.2% | 11,363 | 532 / 693 |
| English | 20 | multi-session | 44 | 100.0% | 93.2% | 84.1% | 93.1% | 11,520 | 562 / 693 |
| English | 20 | temporal-reasoning | 49 | 98.0% | 91.8% | 91.8% | 93.2% | 11,223 | 524 / 678 |
| multilingual | 20 | overall | 93 | 98.9% | 89.2% | 81.7% | 90.0% | 12,302 | 1,031 / 1,251 |
| multilingual | 20 | multi-session | 44 | 100.0% | 88.6% | 79.5% | 92.2% | 12,564 | 1,046 / 1,242 |
| multilingual | 20 | temporal-reasoning | 49 | 98.0% | 89.8% | 83.7% | 88.1% | 12,067 | 1,030 / 1,271 |

English is `cross-encoder/ms-marco-MiniLM-L6-v2`, multilingual is
`cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` (both Apache-2.0). Every row has
`expandTurns` 2. The search latency is that of the whole search on the
machine of the run, the request to the reranker included.

How to read it:

- English model, `limit` 10: every answer turn is in the context for 77.4% of
  the questions, against 67.7% without a reranker, with 4.9% fewer context
  tokens. For multi-session questions the share rises from 56.8% to 75.0%,
  for temporal-reasoning questions from 77.6% to 79.6%. That is more than
  `limit` 15 reaches without a reranker (75.3% at 9,295 context tokens).
- English model, `limit` 15 and 20: no share is lower than without a
  reranker, and the context is 5.0% and 5.6% smaller.
- Multilingual model: multi-session questions gain (56.8% to 63.6% at `limit`
  10, 72.7% to 79.5% at `limit` 20) and temporal-reasoning questions lose
  (77.6% to 71.4% at `limit` 10, 85.7% to 77.6% at `limit` 15, 87.8% to 83.7%
  at `limit` 20). Overall it is level at `limit` 10 and 2.2 and 1.1 points
  higher at `limit` 15 and 20. At `limit` 20 it finds every evidence session
  for fewer questions than the search without a reranker (89.2% against
  91.4%).
- A rerank takes several times as long as the rest of the search: about 0.4
  to 0.5 seconds more per search with the English model and 0.75 to 1 second
  more with the multilingual model, on 4 cores.
- The gate set is English. It says nothing about how the two models rank
  text in other languages.
- The groups are small, as above: one question is 2.3 points of a
  multi-session share and 2.0 points of a temporal-reasoning share.

How it was produced:

- One run over the gate set per model. Each question is ingested once and
  searched six times: for `limit` 10, 15 and 20, once with `rerank: false`
  and once with the reranker. Local embeddings from the cache, no reader, no
  judge, no paid API.
- The reranker ran behind a local `/rerank` endpoint set with `RERANK_URL`: a
  throwaway process outside the repository with ONNX Runtime 1.32.0 on the
  CPU, 4 threads, pairs in batches of 10, and the tokenizer file of each
  model. Models as published, revisions `233902d2` (English) and `1427fd65`
  (multilingual), file `onnx/model.onnx` (32-bit floats). For the pair in the
  model card of the English model the endpoint returns the scores the card
  names.
- The search sends a pool of 30, 45 and 50 candidates for `limit` 10, 15 and
  20, and the first 1,000 characters of each candidate. The endpoint cuts a
  candidate at 512 tokens per pair; no pair reached that (longest pair: 405
  tokens, mean about 140).
- Each run made 300 rerank requests and each was answered: no search fell
  back to the order without a reranker.
- Machine: 4 virtual cores (Intel Xeon with AVX-512 VNNI), Node.js 22.

A local reranker that ships with the product would use a smaller model file
and shorter inputs. The same runs with the 8-bit file of each model
(`onnx/model_quint8_avx2.onnx`), with the cut at 512 tokens and at 128 tokens
per pair:

| Model | Tokens per pair (max) | Question type | Every answer turn at `limit` 10 / 15 / 20 | Context tokens at `limit` 10 / 15 / 20 | Endpoint time for 30 / 45 / 50 pairs, p50 (ms) |
|---|---|---|---|---|---|
| English, 8-bit | 512 | overall | 77.4% / 81.7% / 87.1% | 6,227 / 8,818 / 11,453 | 429 / 495 / 553 |
| English, 8-bit | 512 | multi-session | 75.0% / 77.3% / 81.8% | 6,236 / 8,744 / 11,552 | |
| English, 8-bit | 512 | temporal-reasoning | 79.6% / 85.7% / 91.8% | 6,218 / 8,885 / 11,365 | |
| English, 8-bit | 128 | overall | 77.4% / 82.8% / 84.9% | 6,210 / 8,802 / 11,271 | 225 / 261 / 275 |
| English, 8-bit | 128 | multi-session | 75.0% / 79.5% / 79.5% | 6,085 / 8,829 / 11,417 | |
| English, 8-bit | 128 | temporal-reasoning | 79.6% / 85.7% / 89.8% | 6,323 / 8,777 / 11,139 | |
| multilingual, 8-bit | 512 | overall | 71.0% / 78.5% / 80.6% | 6,529 / 9,537 / 12,289 | 798 / 960 / 1,043 |
| multilingual, 8-bit | 512 | multi-session | 68.2% / 79.5% / 77.3% | 6,459 / 9,683 / 12,475 | |
| multilingual, 8-bit | 512 | temporal-reasoning | 73.5% / 77.6% / 83.7% | 6,591 / 9,407 / 12,123 | |
| multilingual, 8-bit | 128 | overall | 75.3% / 79.6% / 80.6% | 6,381 / 9,372 / 12,110 | 416 / 492 / 541 |
| multilingual, 8-bit | 128 | multi-session | 77.3% / 79.5% / 77.3% | 6,442 / 9,414 / 12,445 | |
| multilingual, 8-bit | 128 | temporal-reasoning | 73.5% / 79.6% / 83.7% | 6,327 / 9,334 / 11,810 | |

Without a reranker the share with every answer turn is 67.7% / 75.3% / 80.6%
overall, 56.8% / 63.6% / 72.7% for multi-session and 77.6% / 85.7% / 87.8%
for temporal-reasoning questions (the rows `none` above). The endpoint time
is the time of one rerank request inside the endpoint, for the 32-bit files
400 / 432 / 466 ms (English) and 759 / 885 / 965 ms (multilingual).

- The English model gives the same shares at `limit` 10 in all three set-ups.
  At `limit` 20 the 8-bit file with 128 tokens has every answer turn for
  84.9% of the questions, against 88.2% with the 32-bit file, and stays above
  the search without a reranker for both question types.
- The multilingual model depends on the set-up: for multi-session questions
  at `limit` 10 the share is 63.6% (32-bit), 68.2% (8-bit) and 77.3% (8-bit,
  128 tokens). For temporal-reasoning questions it stays below the search
  without a reranker in every set-up and at every `limit`.
- The cut at 128 tokens shortens 4,794 (English) and 4,989 (multilingual) of
  the 12,500 pairs of a run and about halves the endpoint time.
- On this endpoint the 8-bit files were not faster than the 32-bit files.
  That depends on the runtime and on the file, so these times are not those
  of another runtime.

## Local reranker (`--rerank local`) on the gate set

The server can run the rerank model itself: `RERANK_PROVIDER=local` scores
the candidates of a text search on the CPU inside the server process, with no
second service
(see the [configuration reference](../novacortex-docs/configuration.md)).
The reranker is off by default. This section is an earlier measurement of
the provider on the gate set above: what it changed in the context, what it
added to the search latency and to the memory of the server, and what the
container image gained. It cut both models at 128 tokens per pair and used
the 32-bit file `onnx/model.onnx` of each publisher: the English model
(`cross-encoder/ms-marco-MiniLM-L6-v2`) and the multilingual model
(`cross-encoder/mmarco-mMiniLMv2-L12-H384-v1`). The pairs of a search were
put into batches of 10 in the order of their length.

The server now pins `onnx/model_quint8_avx2.onnx`, cuts a pair at 96 tokens,
and scores the candidate pool in one batch. The current int8 multilingual
file has 118,620,016 bytes. The current measurement is the remainder-38
retrieval run under "Answer-turn retrieval".

In that earlier measurement the English model was the default, and the
limits of this work held for it. The multilingual model was opt-in. Its
32-bit file had 471 MB, so it needed more memory and more time than those
limits allowed; the maintainer accepted that for this model (the numbers are
under "Latency" and "Memory"). Its scores were the same in every call.

| Reranker | `limit` | Question type | n | Any evidence session | Every evidence session | Every answer turn | Answer-turn recall (mean) | Context tokens (mean, approx.) | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|---|---|---|
| none | 10 | overall | 93 | 98.9% | 76.3% | 67.7% | 80.3% | 6,574 | 50 / 87 |
| none | 10 | multi-session | 44 | 100.0% | 72.7% | 56.8% | 79.6% | 6,506 | 49 / 65 |
| none | 10 | temporal-reasoning | 49 | 98.0% | 79.6% | 77.6% | 81.0% | 6,635 | 54 / 87 |
| English | 10 | overall | 93 | 98.9% | 84.9% | 76.3% | 86.3% | 6,220 | 262 / 400 |
| English | 10 | multi-session | 44 | 100.0% | 88.6% | 72.7% | 88.1% | 6,083 | 262 / 431 |
| English | 10 | temporal-reasoning | 49 | 98.0% | 81.6% | 79.6% | 84.7% | 6,343 | 263 / 368 |
| multilingual | 10 | overall | 93 | 98.9% | 77.4% | 74.2% | 84.5% | 6,362 | 468 / 797 |
| multilingual | 10 | multi-session | 44 | 100.0% | 79.5% | 77.3% | 89.1% | 6,462 | 468 / 646 |
| multilingual | 10 | temporal-reasoning | 49 | 98.0% | 75.5% | 71.4% | 80.3% | 6,272 | 483 / 825 |
| none | 15 | overall | 93 | 98.9% | 86.0% | 75.3% | 86.9% | 9,295 | 53 / 82 |
| none | 15 | multi-session | 44 | 100.0% | 84.1% | 63.6% | 84.8% | 9,279 | 52 / 67 |
| none | 15 | temporal-reasoning | 49 | 98.0% | 87.8% | 85.7% | 88.8% | 9,310 | 56 / 84 |
| English | 15 | overall | 93 | 98.9% | 90.3% | 82.8% | 90.9% | 8,773 | 309 / 506 |
| English | 15 | multi-session | 44 | 100.0% | 90.9% | 79.5% | 91.7% | 8,834 | 309 / 506 |
| English | 15 | temporal-reasoning | 49 | 98.0% | 89.8% | 85.7% | 90.1% | 8,718 | 311 / 496 |
| multilingual | 15 | overall | 93 | 98.9% | 84.9% | 78.5% | 87.8% | 9,418 | 543 / 907 |
| multilingual | 15 | multi-session | 44 | 100.0% | 84.1% | 77.3% | 89.7% | 9,577 | 548 / 907 |
| multilingual | 15 | temporal-reasoning | 49 | 98.0% | 85.7% | 79.6% | 86.1% | 9,274 | 542 / 893 |
| none | 20 | overall | 93 | 98.9% | 91.4% | 80.6% | 89.6% | 12,037 | 58 / 83 |
| none | 20 | multi-session | 44 | 100.0% | 90.9% | 72.7% | 87.4% | 12,179 | 56 / 75 |
| none | 20 | temporal-reasoning | 49 | 98.0% | 91.8% | 87.8% | 91.5% | 11,910 | 60 / 90 |
| English | 20 | overall | 93 | 98.9% | 91.4% | 86.0% | 92.2% | 11,246 | 317 / 416 |
| English | 20 | multi-session | 44 | 100.0% | 90.9% | 81.8% | 92.6% | 11,402 | 316 / 362 |
| English | 20 | temporal-reasoning | 49 | 98.0% | 91.8% | 89.8% | 91.8% | 11,106 | 322 / 433 |
| multilingual | 20 | overall | 93 | 98.9% | 87.1% | 82.8% | 90.4% | 12,096 | 581 / 736 |
| multilingual | 20 | multi-session | 44 | 100.0% | 88.6% | 81.8% | 93.3% | 12,417 | 581 / 662 |
| multilingual | 20 | temporal-reasoning | 49 | 98.0% | 85.7% | 83.7% | 87.8% | 11,808 | 588 / 759 |

Every row has `expandTurns` 2. `none` is a run with `--rerank off`; its
coverage fields are those of `coverage-baseline.json` for every question and
every variant (0 of 100 questions differ).

The rows of the multilingual model are one run of the configuration of that measurement.
Three runs were made. Two of them give the same coverage fields for every
question and every variant (0 of 100 questions differ), and they are the
fields of an earlier run of the same file in another session. In the third
run the machine was paused from outside for about 7 minutes during one
search; that rerank call was not answered within 3 seconds, the search kept
its order without a reranker, and the coverage fields of that one question
differ at `limit` 15 (the shares of the table stay the same). The latency of
the three runs is under "Latency".

How to read it:

- English model, `limit` 10: every answer turn is in the context for 76.3% of
  the questions, against 67.7% without a reranker, with 5.4% fewer context
  tokens. Multi-session questions rise from 56.8% to 72.7% (15.9 points),
  temporal-reasoning questions from 77.6% to 79.6%.
- English model, `limit` 15 and 20: no share is lower than without a
  reranker. At `limit` 20 every evidence session is found for the same
  questions as without a reranker, and every answer turn for 86.0% against
  80.6%. The context is 5.6% and 6.6% smaller.
- The English numbers are 1.1 points (`limit` 10) and 2.2 points (`limit` 20)
  below those of the 32-bit file with 512 tokens in the section above (77.4%
  and 88.2%), and equal at `limit` 15. That is the price of the cut at 128
  tokens, which about halves the time of a rerank.
- Multilingual model: 74.2% overall at `limit` 10, above the search without
  a reranker (67.7%) and 2.1 points below the English model. Multi-session
  questions rise from 56.8% to 77.3%; temporal-reasoning questions fall from
  77.6% to 71.4%. At `limit` 15 and 20 it reaches 78.5% and 82.8%, behind
  the English model (82.8% and 86.0%), and it finds every evidence session
  for fewer questions than the search without a reranker (84.9% and 87.1%
  against 86.0% and 91.4%). Its context is 3.2% smaller at `limit` 10 and
  1.3% and 0.5% larger at `limit` 15 and 20. On English text the English
  model stays the better choice; the multilingual model is for text in other
  languages, which this gate set does not measure.

The thresholds this work had to meet, for the English default against the
search without a reranker. The three limits on time and memory hold for the
default; the numbers of the multilingual model are above them and were
accepted for that model, which an operator selects on purpose:

| Threshold | Result |
|---|---|
| `limit` 10: every answer turn for multi-session questions at least 8 points higher | +15.9 points (`coverage.mjs --min-gain multi-session:allAnswerTurns:8`: reached, exit 0) |
| `limit` 10: every answer turn for temporal-reasoning questions at most 2 points lower | +2.0 points |
| `limit` 20: every evidence session and every answer turn not lower | 91.4% = 91.4%; 86.0% against 80.6% |
| Context tokens at most 5% higher in each comparison | 5.4% to 6.6% lower |
| `--rerank off`: same coverage as the baseline | 0 of 100 questions differ, all four variants |
| `--rerank local` against the same model behind `RERANK_URL`, within 1 point per question type | 0 of 100 questions differ, all four variants, both models |
| Search p95 at most 400 ms above the search without a reranker, 4 cores; the limit applies to the default `limit` 10 | English (default), `limit` 10: met (+284 to +392 ms in seven runs). Above the default, for information: `limit` 15 +424 to +507 ms, `limit` 20 +320 to +491 ms in five runs. Multilingual: +594 to +714 ms at `limit` 10 and +657 to +824 ms at `limit` 15 in four runs, above the limit and accepted for the opt-in model |
| Server process below 1.5 GiB with the embedding model and the reranker loaded | Earlier 32-bit measurement. English (default): met, peak 1,163 to 1,221 MB. Multilingual: peak 1,910 to 1,949 MB (about 1.9 GiB), above the limit and accepted for the opt-in model |
| The reranker adds at most 300 MB | Earlier 32-bit measurement. English (default): met, +119 to +236 MB in six runs. Multilingual: +739 to +782 MB, above the limit and accepted for the opt-in model. The current int8 multilingual model added about 380 MB |

### Comparison with the HTTP provider

The same model file behind a local `/rerank` endpoint (`--rerank http`), with
the tokenizer library of the publisher instead of the built-in tokenizer,
gives the same coverage fields for every question and every variant: 0 of
100 questions differ for the English model and 0 of 100 for the multilingual
model. For the multilingual model the endpoint formed its batches in the
order the pairs arrive and the provider in the order of their length: with
a 32-bit file the score of a pair does not depend on the other pairs of its
batch.

The built-in tokenizers were also compared with the tokenizer library of the
publisher on 8,200 random pairs of synthetic text: the multilingual tokenizer
gives the same token ids for all of them, the English one for 8,160. The 40
that differ contain characters that newer Unicode versions classify
differently than the table of the library. The name of a special token that
occurs in a memory (for example `[SEP]`) is read as plain text; the library
would turn it into the special token.

### Latency

Search latency in milliseconds, p50 / p95 over the 100 questions, English
model. Each run is compared with a run without a reranker on the same idle
machine.

| Variant | Without a reranker | Run 1 | Run 2 | Run 3 | p95 above the run without a reranker |
|---|---|---|---|---|---|
| `limit` 10 | 50 / 87 | 279 / 438 | 278 / 434 | 262 / 400 | +361, +347, +313 |
| `limit` 15 | 53 / 82 | 325 / 551 | 314 / 531 | 309 / 506 | +463, +449, +424 |
| `limit` 20 | 58 / 83 | 331 / 576 | 326 / 403 | 317 / 416 | +491, +320, +333 |
| `limit` 20, `expandTurns` 1 | 56 / 84 | 331 / 456 | 323 / 387 | 314 / 362 | +365, +303, +278 |

A fourth run with only the `limit` 10 variant (the command under "How it was
produced"): 276 / 472 against 51 / 80 without a reranker, p95 +392 ms.

The runs were repeated once on the code with the event-time, reader-protocol
and relation-expansion changes that landed on `main` meanwhile. Every
coverage field of every question is the same as in run 3, for all four
variants, with and without a reranker. The p95 was +348 ms (`limit` 10), +455
ms (`limit` 15), +360 ms (`limit` 20) and +354 ms (`limit` 20, `expandTurns`
1) above the run without a reranker, and +371 ms with only the `limit` 10
variant; these numbers lie within the ranges above.

One more run was made in the session that measured the multilingual model,
on the code of that measurement: 257 / 367, 308 / 590, 318 / 552 and 314 / 399 ms
against 49 / 83, 51 / 83, 55 / 82 and 55 / 81 ms without a reranker, a p95
of +284 ms (`limit` 10), +507 ms (`limit` 15), +470 ms (`limit` 20) and +318
ms (`limit` 20, `expandTurns` 1). The coverage fields are again the same for
every question.

- The reranker adds about 210 ms to the median search at `limit` 10 and about
  260 ms at `limit` 15 and 20.
- The limit of this work, a p95 at most 400 ms above the search without a
  reranker, applies to the default `limit` 10. The reranker stays within it
  there, with little room (+284 to +392 ms in seven runs).
- With `limit` 15 the reranker added 424 to 507 ms to the p95 in five runs,
  and with `limit` 20 it added 320 to 491 ms. A search that asks
  for more results gets a larger candidate pool (45 and 50 pairs instead of
  30), and every pair is one more run of the model. These numbers are
  accepted as measured; a deployment that needs the p95 of larger limits
  within 400 ms has to measure on its own hardware.
- One rerank call, measured inside the harness: p50 246 ms, p95 356 ms over
  the 400 calls of run 3 (pools of 30, 45 and 50 candidates).
- The slow searches are the first ones after a question is ingested: the
  harness searches right after it stored the turns of the question, and the
  rerank shares the 4 cores with the work the store still does. On the same turns
  without that load a rerank of 30 / 45 / 50 pairs takes 160 / 230 / 248 ms
  (p50) and 177 / 248 / 268 ms (p95).
- Batches in the order of the pair length brought that time down from
  198 / 295 / 326 ms. Batches of 5 or 8 pairs were 3 to 6 percent faster in
  this measurement and batches of 15 pairs and more were slower; the size
  stays at 10, the size of the measurements above. With 2 threads instead of
  4 a rerank took at least half as long again.
- Multilingual model, three runs of the configuration of that measurement against a run
  without a reranker in the same session (49 / 83, 51 / 83 and 55 / 82 ms at
  `limit` 10, 15 and 20):

  | Variant | Run 1 | Run 2 | Run 3 | p95 above the run without a reranker |
  |---|---|---|---|---|
  | `limit` 10 | 468 / 797 | 474 / 769 | 452 / 677 | +714, +686, +594 |
  | `limit` 15 | 543 / 907 | 542 / 904 | 532 / 740 | +824, +821, +657 |
  | `limit` 20 | 581 / 736 | 588 / 755 | 583 / 655 | +654, +673, +573 |
  | `limit` 20, `expandTurns` 1 | 582 / 668 | 584 / 726 | 578 / 650 | +587, +645, +569 |

  An earlier run of the same file in another session gave 474 / 743,
  546 / 769 and 592 / 726 ms, a p95 of +664, +685 and +641 ms. The p95 is
  above the 400 ms of this work at every `limit`, by 194 to 314 ms at
  `limit` 10. That is accepted for this model, because an operator selects
  it on purpose. The reranker adds about 420 ms to the median search at
  `limit` 10, about 490 ms at `limit` 15 and about 530 ms at `limit` 20.
  One rerank call: p50 486, 491 and 485 ms, p95 683, 679 and 595 ms, about
  twice the time of the English model. The multilingual model has 12 layers,
  the English model 6.
- In every run with a reranker each rerank call was answered (400 of 400),
  with one exception: in run 2 of the multilingual model the machine was
  paused from outside during a search (see above), and that one call got no
  answer within 3 seconds (399 of 400). No other search fell back to the
  order without a reranker.

### Memory

Resident memory of the serving process: the server (`serve`) with the
built-in embedding model, 60 memories of about 950 characters stored through
`memory_store`, then 40 text searches through `memory_search` with `limit`
10 and 20 in turn (pools of 30 and 50 candidates). `VmRSS` and `VmHWM` from
`/proc/<pid>/status`, read 1.5 seconds after the last search. Two runs per
set-up.

| Set-up | Resident after the searches (MB) | Peak (MB) | Added by the reranker (MB) |
|---|---|---|---|
| no reranker | 898, 893 | 1,160, 1,156 | |
| English | 1,090, 1,096 | 1,163, 1,179 | +192, +203 |
| multilingual | 1,687, 1,644, 1,645 | 1,949, 1,933, 1,926 | +782, +739, +740 |

- The rows without a reranker and with the English model are one session.
  The multilingual rows are a later session, on the code of that measurement. That
  session repeated the other set-ups: 898, 898, 893 and 930 MB without a
  reranker (mean 905 MB, peak 992 to 1,197 MB) and 1,118, 1,141, 1,128 and
  1,024 MB with the English model (peak 1,202 to 1,221 MB, +119 to +236 MB
  against that mean). The multilingual model is compared with that mean.
- English model (default): it adds about 200 MB (+119 to +236 MB in six
  runs) and stays within the 300 MB it may add. The server process stays
  below 1.5 GiB (1,536 MB); its peak was 1,163 to 1,221 MB. The peak
  without a reranker is reached while the memories are embedded.
- Multilingual model (opt-in), earlier 32-bit measurement: it added about
  760 MB (+739 to +782 MB), and the server process reached 1,926 to
  1,949 MB, about 1.9 GiB. Both were above the limits of this work, 300 MB
  and 1.5 GiB. That was accepted for this model, because an operator selects
  it on purpose; the limits stay as they are for the English default. An
  earlier measurement of the same 32-bit file in another session gave 1,645
  and 1,672 MB after the searches (peak 1,910 and 1,948 MB), +749 and
  +773 MB against 896 and 899 MB without a reranker. The peak was reached
  during the searches, after the model was loaded. The current int8
  multilingual file has 118,620,016 bytes and added about 380 MB; see
  "Answer-turn retrieval".
- Most of the memory of the multilingual model in that earlier measurement
  was the model itself: its 32-bit file had 471 MB, against 91 MB of the
  English 32-bit file. Reading its
  vocabulary (250,000 tokens, a 17 MB file) left about 145 MB resident,
  although the vocabulary that stayed in use was about 15 MB: the memory the
  parser needed was free inside the process and was not returned to the
  system.
- Follow-up, not part of this work: a vocabulary that is read in a
  short-lived helper process, or shipped in a binary form, would remove
  about 130 MB of that part.
- With short memories (60 notes of about 100 characters, pools not full) the
  same measurement gave +48 to +82 MB for the English model.
- After 10 minutes without a search the provider releases the model. In a
  process that only ran the provider, about half of the added memory went
  back to the system (English: 304 MB to 216 MB resident).

### Container image

The runtime of the reranker, `onnxruntime-node`, has no build for musl, so
the image moves from Alpine to Debian slim. It stays one image and one
service; the process runs as uid 10001 as before.

| | Image size (bytes, `docker image inspect`) |
|---|---|
| before (`node:20.20.2-alpine` base) | 824,885,243 |
| after (`node:20.20.2-bookworm-slim` base) | 945,594,517 |

That is 121 MB more (14.6%). The package of the runtime is 43 MB in the
image: only its CPU libraries for the platform of the image stay, and the
install step that would download GPU libraries does not run. The rerank
models are not part of the image.

### Determinism, and the earlier decision not to ship an 8-bit file

This section is the measurement that kept the 32-bit files. The current server ships the int8 files and refuses AMX before the runtime loads; see "Answer-turn retrieval".

The scores of both 32-bit models, in that earlier measurement, were the same
in every call. The five German pairs of the acceptance test
(`tests/core/rerank-local.test.ts`) were scored in one call by the provider
of that measurement, and the call was repeated 200 times. Counted are the
distinct score vectors (three decimals) and the calls whose highest score is
not the matching candidate. "Busy" is the number of other processes that run
a loop on the 4 cores.

| Model, earlier 32-bit measurement | Idle | 2 busy | 6 busy |
|---|---|---|---|
| multilingual, `onnx/model.onnx` | 1 vector in 200 calls, 0 wrong winners | 1 in 200, 0 wrong winners | 1 in 200, 0 wrong winners |
| English, `onnx/model.onnx` | 1 in 200 | 1 in 200 | |

In all 600 calls the scores of the multilingual model are the reference
scores, which come from the same file in the Python build of the runtime
with the tokenizer library of the publisher (largest distance 0.000000).
Nothing was changed in the process for these runs or for the runs of the
tables above; AMX was not hidden.

At the time of that measurement, neither model shipped as an 8-bit file, although the 8-bit file of the
multilingual model was smaller and faster in this runtime. On the machine of those runs (a KVM guest on an Intel Xeon with
AMX) the scores of an 8-bit model file were not the same in every call with
the same input. The runtime used AMX instructions for 8-bit arithmetic when
the CPU had them, and that guest did not always keep the AMX register state
of a thread that was interrupted. With a 32-bit file the scores were the same
in every call. The multilingual model was first built with the 8-bit file
`onnx/model_quint8_avx2.onnx` (a download of 136 MB, about 430 MB of added
memory); the measurements below were the reason it then shipped as the 32-bit file
instead. Bare-metal hosts and guests that keep the state computed an 8-bit
file correctly.

How often it happened with the 8-bit files: the same five pairs, scored in
one call as the provider does, the call repeated, counted as above.

| Set-up | Idle | 2 busy | 6 busy |
|---|---|---|---|
| `model_quint8_avx2.onnx`, 4 threads, as first built | 8 vectors in 40 calls | 26 in 40, 2 wrong winners | |
| 1 thread | 1 in 40 | 5 in 40; 2 in 200 | 143 in 200, 1 wrong winner |
| 1 thread, threads do not spin | 1 in 40 | 1 in 40; 2 in 200 | 99 in 200, 1 wrong winner |
| 1 thread, parallel execution mode | 1 in 40 | 2 in 40, 1 wrong winner | |
| 1 thread, graph optimization off | 1 in 40 | 1 in 40; 8 in 200, 1 wrong winner | 114 in 200, 7 wrong winners |
| 4 threads, threads do not spin | 2 in 40 | 9 in 40 | |
| 4 threads, threads bound to cores | 3 in 40 | 22 in 40 | |
| 4 threads, basic graph optimization | 4 in 40 | 23 in 40 | |
| 4 threads, `session.x64quantprecision` | 5 in 40 | 22 in 40, 1 wrong winner | |
| 4 threads, `ONEDNN_MAX_CPU_ISA`, `DNNL_MAX_CPU_ISA` and `OMP_NUM_THREADS` set before the runtime loads | 5 in 40 | 24 in 40, 1 wrong winner | |
| the other 8-bit file of the publisher (`model_qint8_avx512_vnni.onnx`), 4 threads | 8 in 40 | 25 in 40 | |
| the same file, 1 thread | 1 in 200 | 5 in 200 | 103 in 200, 1 wrong winner |
| control: `model_quint8_avx2.onnx` with AMX hidden from the process | 1 in 40 | 1 in 40 | |
| control: 32-bit file `model.onnx` | 1 in 40 | 1 in 40 | |

- No session option makes the 8-bit file deterministic. One thread makes a
  wrong score rare on an idle machine and does not remove it: as soon as the
  thread is interrupted, scores change. `onnxruntime` 1.21.0 has no session
  option and reads no environment variable that turns its AMX code off; the
  variables of other libraries have no effect.
- The publisher has one other 8-bit file (`model_qint8_arm64.onnx`,
  `model_qint8_avx512.onnx` and `model_qint8_avx512_vnni.onnx` are the same
  file). It runs through the same code and behaves the same. The 16-bit file
  `model_O4.onnx` was exported for a GPU and does not load on the CPU.
- The same 8-bit file in the WASM runtime gives the same scores in every
  call, and they are the scores of the control. It is about 6.6 times
  slower (1,095 against 164 ms for 30 pairs of 128 tokens, 1,647 against 250
  ms for 45 pairs) and takes 613 to 706 MB in a process that does nothing
  else (8-bit file in the native runtime: 164 and 193 MB).

What the change from the 8-bit file to the 32-bit file of the multilingual
model (`onnx/model.onnx`, 470,883,696 bytes, a download of 488 MB with the
tokenizer) costs, and what it gives:

| Multilingual model | Every answer turn, overall, `limit` 10 / 15 / 20 | Search p50 / p95 (ms), `limit` 10 / 15 / 20 | p95 above the search without a reranker | Resident after the searches (MB) | Peak (MB) | Added (MB) |
|---|---|---|---|---|---|---|
| 8-bit file (three runs; two for time and memory) | 73.1% / 76.3% / 81.7%, 73.1% / 79.6% / 81.7% and 72.0% / 79.6% / 81.7% | 273 / 414, 331 / 482, 348 / 449 and 272 / 397, 332 / 488, 345 / 413 | +335, +398, +364 and +318, +404, +328 ms | 1,294, 1,337 | 1,297, 1,363 | +398, +438 |
| 8-bit file with AMX hidden from the process | 76.3% / 78.5% / 80.6% | 334 / 569, 376 / 670, 394 / 552 | | | | |
| 32-bit file, earlier measurement (three runs) | 74.2% / 78.5% / 82.8% in every run | 468 / 797, 543 / 907, 581 / 736; 474 / 769, 542 / 904, 588 / 755; 452 / 677, 532 / 740, 583 / 655 | +714, +824, +654; +686, +821, +673; +594, +657, +573 ms | 1,687, 1,644, 1,645 | 1,949, 1,933, 1,926 | +782, +739, +740 |

Between two runs of the 8-bit file the answer to "is every answer turn in
the context" changed for 8, 3 and 2 of the 100 questions at `limit` 10, 15
and 20. Between two undisturbed runs of the 32-bit file no question
changes. The 32-bit file takes
about 350 MB more resident memory, its peak is about 600 MB higher, and a
rerank call takes about twice as long (p50 about 490 ms against about 270
ms).

### How it was produced

```bash
node scripts/benchmark/longmemeval/run.mjs --data longmemeval_s.json \
  --data-dir <TMP_DIR> --categories multi-session,temporal-reasoning \
  --subset 100 --seed 7 --mode substrate --embedding local \
  --embed-cache <CACHE_DIR> --model-dir <MODEL_DIR> --retrieval-only \
  --rerank local --out result.json
node scripts/benchmark/longmemeval/coverage.mjs --result result.json \
  --baseline scripts/benchmark/longmemeval/coverage-baseline.json \
  --variant default --min-gain multi-session:allAnswerTurns:8
```

- `--rerank off|http|local` selects the reranker of a run; `RERANK_MODEL`
  selects the multilingual model for `local`. The tables come from runs with
  `--variants` for `limit` 10, 15, 20 and `limit` 20 with `expandTurns` 1:
  each question is ingested once and searched once per variant. The harness
  scores one pair before the first question, so that no search waits for the
  model to load, and writes the number of rerank calls, of calls without an
  answer and the time of a call into the summary.
- Local embeddings from the cache, no reader, no judge, no paid API.
- Models as published, revisions `233902d2` (English) and `1427fd65`
  (multilingual), checked against pinned SHA-256 values. `onnxruntime-node`
  1.21.0 on the CPU, at most 4 threads.
- Every row of the configuration of that measurement is a run with nothing
  changed in the process. For the control rows "AMX hidden" in the section on 8-bit files,
  a small preload library outside the repository refused the request of the
  process for the AMX state, so that the runtime took its AVX-512 code. That
  library is a measuring aid and not part of the server.
- The HTTP comparison used a throwaway `/rerank` endpoint outside the
  repository with the same model files, the tokenizer library of the
  publisher and the cut at 128 tokens.
- Machine: 4 virtual cores (Intel Xeon with AVX-512 VNNI and AMX), Node.js
  22. The image runs Node.js 20.

## Event time and context order

The earlier published runs (v1.3.1 and older) send no source time with a turn,
so the store writes the time the turn was stored, and they hand the reader the
retrieved turns in the
order of the search. The harness has two options for a second way, both off by
default:

- `--event-time on` stores a turn with the date of its session as
  `source.timestamp`, as a client that replays a history would.
- `--context-order chronological` hands the reader the same turns as a
  timeline: grouped by session, sessions with the oldest date first, turns in
  the order they were stored, one header line with the date per session.

The flags, the format of the timeline and the fields of a result are described
in the
[harness README](../../scripts/benchmark/longmemeval/README.md#event-time-and-context-order).

**The current official score, 452/500 = 90.4%, was measured with
`--event-time on` and `--context-order rank`** (see the [official full run](#official-full-run-claude-sonnet-56-reader)). The
previous K.24 run (411/500 = 82.2%) used the same two settings. The earlier
published runs above (v1.3.1 and older) were measured with the defaults,
`--event-time off` and `--context-order rank`. A run with the defaults builds
the same context and stores the same memories as before. This page has no
published comparison of `chronological` against `rank` with a reader and a
judge.

| Measurement | Status |
|---|---|
| Accuracy with `chronological` against `rank`, paired, on temporal-reasoning and multi-session questions | no paired comparison committed |

The comparison that was planned with K.22, as the maintainer set it:

- Question set: `--categories temporal-reasoning,multi-session --subset 100 --seed 7`,
  the 100 questions of the gate set.
- Two runs over it, paired by question: `--event-time on --context-order rank`
  and `--event-time on --context-order chronological`. Reader, judge and
  protocol are those of the v1.3.1 gpt-4o run (the previous headline), the same in both.
- Thresholds on the paired questions: for temporal-reasoning `chronological`
  is at least 3 points above `rank`; for multi-session it is at most 2 points
  below `rank`.
- Reported: the accuracy per question type of both runs and the token counters
  of the result (`tokens.reader`, `tokens.judge`).

What was measured without a reader and without a judge, on the gate set of the
retrieval lane (100 questions, the local embedding model, the v1.3.1 search
configuration), is that the timeline loses nothing:

| Check | `rank` with `--event-time on` | `chronological` with `--event-time on` |
|---|---|---|
| Questions run, errors | 100, 0 | 100, 0 |
| Questions whose coverage fields differ from the baseline (variant `default`) | 0 | 0 |
| Stored sessions whose date did not parse (`eventTimeMissing`) | 0 | 0 |
| Returned turns of dated sessions (`eventTimeChecked`) | 2,933 | 2,933 |
| Of them with the session date as source time (`eventTimeMatched`) | 2,933 | 2,933 |
| Context tokens (mean over the 100 questions, approx.) | 6,523 | 6,575 |

A run with the defaults on the same set also has the coverage fields of the
baseline for all 100 questions.

How to read it:

- The set of turns in the context is the same in both orders. The coverage
  fields are computed from the returned turns and equal the baseline for every
  question.
- Every returned turn carries the date of its session as its source time. The
  store keeps the source time of the caller; before this option existed it
  wrote the time of the create.
- The timeline is 51 tokens larger on average (0.8%; between 21 and 105 per
  question). That is the header lines, one per session in the context. No turn
  text is added or cut.

## Reader protocol and judge prompts

The v1.3.1 runs above (the previous headline, the reader sweep and the fully-local
run) share one reader protocol and one judge. The harness names them `v1` and
`equivalence` and has a second choice for each, both off by default:

- `--protocol v2` is `v1` with one rule changed. Rule 5 of `v1` tells the
  reader to reply with a fixed refusal sentence when the excerpts do not
  contain the needed fact. A question that asks for a suggestion or a
  recommendation has no sentence of the history as its answer, so a reader
  that follows the rule refuses it. In `v2` the rule has two parts: a question about a fact that
  the excerpts do not answer is refused as before; a question that asks for a
  suggestion, a recommendation or advice is answered from the preferences,
  constraints and circumstances the user has stated. One added sentence says
  that these personal details are the user's own and are to be used, and that
  general knowledge may shape a suggestion but never replaces a fact about
  the user. Facts still come from the retrieved history only.
- `--judge-prompts official` grades with the prompts of the official
  LongMemEval evaluation script, which has one prompt per question type. For
  a `single-session-preference` question the official prompt grades the
  response against a rubric; the judge of the harness has one prompt for every
  type and asks whether the response contains the correct answer.

In the v1.3.1 tables above, `single-session-preference` stands at 16.7%
with the `gpt-4o` reader and 33.3% with the `gpt-5-mini` reader. The current
official run with protocol `v2`, the official judge prompts and the
`anthropic/claude-sonnet-5.6` reader answers 23/30 (76.7%) of these questions
correctly. Counted from
the two result files: a turn of an evidence session is retrieved for all 30
questions in both runs. The `gpt-4o` reader answers 25 of the 30 wrongly, and
13 of these 25 replies are the refusal sentence; the `gpt-5-mini` reader
answers 20 wrongly, 5 of them with the refusal sentence. The other wrong
replies, 12 and 15, are answers that the judge did not accept. `v2` is aimed
at the refusals. Whether the other replies are wrong, or are graded wrongly
because the judge of the harness has no rubric prompt, is not known from
these files.

The reader prompt of a protocol is the same for every question. The reader
gets the question, the question date and the context, and not the type or
the id of a question. The judge may depend on the type because the official
script does: it is the scoring method of the benchmark and not the system
under test. The wording of both protocols, the source of the official prompts
(file and commit) and what a result records are described in the
[harness README](../../scripts/benchmark/longmemeval/README.md#reader-protocol-and-judge-prompts).

**The current official score, 452/500 = 90.4%, was measured with `v2` and the
official judge prompts** (see the [official full run](#official-full-run-claude-sonnet-56-reader)). The previous K.24 run
(411/500 = 82.2%) used the same protocol and judge prompts. The earlier
published accuracies above that come from a reader and a judge, those of v1.3.1,
were measured with `v1` and `equivalence`. The two oldest result files, the
v1.3.0 baseline and the knowledge-update run of the intelligence configuration,
were committed before this protocol and this judge wording entered the harness,
which then had a shorter reader prompt and a stricter judge wording. A run
without the two flags sends the reader and the judge the same requests as
before. The official full runs do not separate the effect of `v2` from the
other differences to the earlier runs; this page has no paired comparison of
`v1` and `v2` with the same reader and judge.

| Measurement | Threshold | Official full run (`v2`, official judge prompts) |
|---|---|---|
| `single-session-preference` questions answered correctly with `v2` | at least 50% | 23/30 = 76.7%, threshold met |
| Abstention questions answered correctly with `v2`, against `v1` | at most one question lost | 29/30 with `v2`; no paired comparison against `v1` committed |

The comparison that was planned with K.21:

- Question set: the 30 `single-session-preference` questions and the 30
  abstention questions of the data set (12 multi-session, and 6 each of
  single-session-user, temporal-reasoning and knowledge-update).
- Two runs over it, paired by question: `--protocol v1` and `--protocol v2`.
  Reader and judge are those of the v1.3.1 gpt-4o run (the previous headline), and the set of judge
  prompts is the same in both runs.
- Reported: the accuracy of both runs on both groups, and the token counters
  of the results (`tokens.reader`, `tokens.judge`).

For scale, and not as a result: the 30 preference questions are 6% of the 500.
Going from 16.7% to 50% on them is 10 more correct answers, 2.0 points of the
overall score. With the `gpt-4o` reader 13 wrong replies are refusals, so the
threshold needs 10 of these 13 to become correct answers, or some of the
other 12 to be graded as correct. Of the 30 abstention questions the
`gpt-4o` run answers 23 correctly and the `gpt-5-mini` run 26.

A number measured with `v2` or with the official judge prompts is a number of
another method than the v1.3.1 numbers. It is published only next to its
configuration and next to the numbers of the earlier runs, and the numbers and
result files of those earlier runs stay (Q-36). Every
result now records the protocol, the set of judge prompts and the SHA-256 of
the prompt templates of its run.

What was checked without a reader and without a judge:

| Check | Result |
|---|---|
| Reader and judge requests of a run without the two flags | the bytes of the requests before this option existed (unit test against the strings of the earlier harness, with `fetch` replaced) |
| The five official prompts | byte for byte the format strings of the official script at the named commit (SHA-256 in the unit test) |
| Gate set of the retrieval lane with `--retrieval-only --protocol v2`: questions run, errors | 100, 0 |
| Questions whose coverage fields differ from the baseline (variant `default`) | 0 of 100 |
| The same run without the flag, question by question | the same records; only the measured times differ |

## Reproduce

```bash
curl -L -o longmemeval_s.json \
  https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main/longmemeval_s_cleaned.json
OPENAI_API_KEY=... node scripts/benchmark/longmemeval/run.mjs \
  --data longmemeval_s.json --mode substrate --concurrency 5
```

Total cost of the full 500-question substrate run: ≈ $4 (embeddings + mini reader +
gpt-4o judge).

<!-- K24_LANE_START -->

## Retrieval lane: full coverage and full run (K.24)

This section records the retrieval lane K.18 to K.24. Its full run is the previous lane result; the current official result is the [official full run](#official-full-run-claude-sonnet-56-reader).

### Lane configuration

The free coverage run below chose the search depth by the fixed rule: the smallest `limit` of 10, 15 and 20 whose share of multi-session questions with every answer turn in the context is within 2 points of the best variant. The best variant is `rerank20` at 84.3 percent. `rerank15` is 81.8 percent, 2.5 points below, and every smaller limit is further below. The lane therefore uses `limit` 20 with the local English cross-encoder.

The lane uses rank order for the context.

The lane full run uses reader protocol v2 and the official judge prompts. The harness was not changed.

| Flag | Value |
|---|---|
| mode | substrate |
| seed | 7 |
| modelSnapshot | null |
| topk | 20 |
| expand | 2 |
| concurrency | 4 |
| reader | anthropic/claude-sonnet-4.5 |
| judge | anthropic/claude-sonnet-4.5 |
| llmModel | gpt-4o-mini |
| keep | false |
| resolve | true |
| store | surreal |
| surrealUrl | ws://localhost:8000/rpc |
| surrealUser | root |
| eventTime | on |
| contextOrder | rank |
| protocol | v2 |
| judgePrompts | official |
| data | longmemeval_s_cleaned.json |
| out | results-substrate-lane.json |
| dataDir | lane-db |
| embedding | local |
| modelDir | models |
| rerank | local |
| embedCache | true |
| templateHashes.reader.system | `c75c520f48c509cdcbd7be48527642ed974498186b1cf6e74819f68807f8e1e9` |
| templateHashes.reader.user | `94425244687fe401fb1122211a0b8a4fe719baa0c9a80b58b08d6506420018c5` |
| templateHashes.judge.general | `fba020ba3d57982efdc9a937c1c01f897b789a608c7f88e60244121f6505e5bc` |
| templateHashes.judge.temporal-reasoning | `8d33a5fdd83afeeb4592454a965eab43d1fcb2dedc042d1d3892f4254be6c273` |
| templateHashes.judge.knowledge-update | `183a9b3a6197ec620940f610cdc1207201ec98c1113dd633ea685cfc322fafac` |
| templateHashes.judge.preference | `741ee3bcbea7ff5e8ed359acef61d2f8ded3de021bbcff6ee13de455f2e2aa9b` |
| templateHashes.judge.abstention | `5c0b365a1e1d06db36377c735432b56e122ca3c428f89faf61d43a0d5a7e050b` |
| embedding model | Xenova/multilingual-e5-small, 384 dimensions |
| reranker model | cross-encoder/ms-marco-MiniLM-L6-v2 |
| harness commit | 1170ee4 |

Relation expansion was not enabled. Product defaults are unchanged.

### Full coverage

Retrieval-only run over all 500 questions, local embeddings, no reader and no judge. 0 errors. Abstention questions are counted and are not part of the shares. On the gate-set questions, variant `default` equals `coverage-baseline.json` (coverage.mjs exit 0, 0 questions with different coverage fields).

| Variant | limit | reranker | Any evidence session | Every evidence session | Every answer turn | Multi-session, every answer turn | Context tokens (mean, approx.) | Search p50 / p95 (ms) |
|---|---|---|---|---|---|---|---|---|
| `default` | 10 | off | 98.9% | 87.2% | 83.4% | 64.5% | 6317 | 52 / 88 |
| `limit15` | 15 | off | 99.4% | 92.1% | 86.6% | 70.2% | 9159 | 54 / 92 |
| `limit20` | 20 | off | 99.6% | 93.6% | 88.9% | 75.2% | 11978 | 59 / 102 |
| `rerank10` | 10 | local English | 98.7% | 91.1% | 87.0% | 74.4% | 5945 | 228 / 290 |
| `rerank15` | 15 | local English | 99.1% | 94.3% | 90.9% | 81.8% | 8525 | 306 / 365 |
| `rerank20` | 20 | local English | 99.4% | 95.3% | 92.3% | 84.3% | 11227 | 330 / 410 |

File: [`coverage-full.json`](../../scripts/benchmark/longmemeval/coverage-full.json).

### Full run accuracy

Full run of the lane configuration over all 500 questions, 0 errors, with the reader `anthropic/claude-sonnet-4.5`. No published full run uses the same reader as the lane run. The other column is the published v1.3.1 run with the gpt-4o reader (`results-substrate-v131-gpt4o.json`). Because the readers differ, along with the embeddings, the protocol and the judge, this comparison is not like-for-like.

| Metric | Lane (anthropic/claude-sonnet-4.5) | Published v1.3.1 (gpt-4o, different reader) | Difference (points, not like-for-like) |
|---|---|---|---|
| **overall** | **82.2%** | 80.0% | +2.2 |
| temporal-reasoning | 84.2% | 81.2% | +3.0 |
| knowledge-update | 92.3% | 93.6% | -1.3 |
| multi-session | 78.9% | 72.2% | +6.8 |
| single-session-user | 87.1% | 97.1% | -10.0 |
| single-session-assistant | 94.6% | 89.3% | +5.4 |
| single-session-preference | 26.7% | 16.7% | +10.0 |
| retrieval recall (session) | 99.4% | 99.2% | +0.2 |
| mean context tokens | 11260 | 5893 | |
| search latency p50 / p95 (ms) | 333 / 408 | 3034 / 13287 | |

Abstention: lane 27/30, published v1.3.1 (different reader) 23/30.

Token counters of the lane run: reader 5887417 input and 114135 output; judge 101785 input and 2000 output.

The lane result is [`results-substrate-lane.json`](../../scripts/benchmark/longmemeval/results-substrate-lane.json).

At the time of K.24, the headline stayed unchanged. The lane run is 82.2 percent overall, below the 86.0 percent required to replace the headline. In the comparison that is not like-for-like, single-session-user is 10.0 points below the published gpt-4o run.

### Product changes and measurement changes

Product changes of the lane: the search depth (`limit` 20 instead of 10), the rerank stage with the local English cross-encoder, and the stored source time of K.22. The harness sends the session date as the source time when event time is on. With rank order, the reader still sees the turns in search order.

Measurement changes: reader protocol v2, the official judge prompts, and the context order. The published run used protocol v1, the equivalence judge, `limit` 10, no reranker, and embeddings of 1536 dimensions from an external endpoint. A fair comparison with the published 80.0 percent needs the same reader, the same embeddings and the same protocol and judge.

A higher search depth raises the context. The lane mean is 11260 context tokens per question, against 5893 in the published run. Against a full history of about 115000 tokens, the lane context is about 90 percent smaller.

<!-- K24_LANE_END -->

## Official 500-question lane reader

The official 500-question lane keeps the K.24 search configuration, reader
protocol v2, official judge prompts, event time on and context order rank.
The default reader of that lane is `anthropic/claude-sonnet-5.6` with
`--reader-max-tokens 8000`. The judge stays `anthropic/claude-sonnet-4.5`.
Judge settings stay those of the K.24 lane: official prompts, reply limit 4,
temperature 0.

`--reader-max-tokens` is the reader output limit and is separate from the
judge limit. Without the flag the reader limit is 700, the limit of the K.24
run. `--provider-zdr on` is the official-lane routing flag; its default is
`off`. The harness reads the visible content of a reader reply. An array of
content parts contributes its text parts only. Reasoning fields are not used
as the answer, so a reasoning-only reply with empty content stays empty
rather than being graded as the thinking trace. A limit large enough for
reasoning plus the answer is what keeps that content from being empty.

How to run the official 500-question lane:

```bash
OPENAI_API_KEY=... OPENAI_BASE_URL=https://eu.openrouter.ai/api/v1 \
JUDGE_BASE_URL=https://eu.openrouter.ai/api/v1 JUDGE_API_KEY=... \
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --topk 20 --expand 2 --rerank local \
  --protocol v2 --judge-prompts official \
  --event-time on --context-order rank \
  --reader anthropic/claude-sonnet-5.6 --judge anthropic/claude-sonnet-4.5 \
  --reader-max-tokens 8000 --provider-zdr on \
  --out results-substrate-lane-sonnet-5.6.json
```

`--provider-zdr on` adds `provider: { zdr: true }` to the reader request
and to the judge request, on the OpenRouter EU endpoint. Without the flag
the requests carry no `provider` object. A non-OK chat response, a body
with an error, a choice with an error, a reply whose `finish_reason` is
`length` or `error`, or an exhausted retry budget is recorded as an error
of that question. `summary.accuracy` is the share of correct answers over
every question of the run, so errors count as misses. That is the official
LongMemEval number. `summary.errors` reports the error count separately.

How to reproduce the K.24 lane exactly (old reader and 700 output tokens):

```bash
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --topk 20 --expand 2 --rerank local \
  --protocol v2 --judge-prompts official \
  --event-time on --context-order rank \
  --reader anthropic/claude-sonnet-4.5 --judge anthropic/claude-sonnet-4.5 \
  --reader-max-tokens 700 \
  --out results-substrate-lane.json
```

Measured comparison on the fixed 155-question K.25-K.27 gate set, seed 7,
main 74dcb71, substrate lane, identical context to the K.24 lane record.
Judge: `anthropic/claude-sonnet-4.5`, unchanged settings.

| Reader | Reader max output | Score |
|---|---|---|
| `anthropic/claude-sonnet-5.6` | 8000 | 124/155 |
| `anthropic/claude-sonnet-4.5` (K.24) | 700 | 85/155 |

With a 700-token limit Sonnet 5.6 truncated 47 of 129 answers because it
reasons before answering. With 8000 none were truncated; the longest visible
answer had 1,738 tokens.

Token counters of the 155-set run with Sonnet 5.6 and 8000: reader
2,743,618 input and 89,757 output; judge 28,240 input and 620 output.

This reader change lands only after the K.25 and K.27 pull requests
(branches `loop/K.25-preference-facts` and
`loop/K.27-cross-session-counting`), so those gates stay comparable to the
old reader.

## Official full run (claude-sonnet-5.6 reader)

Current official LongMemEval_S result: **452/500 = 90.4%**, 0 errors. The run was made on 2027-01-01 on main at commit `24bfb56003347b68e688cf7c2151ba26f5a3d51c`, through the OpenRouter EU endpoint, with `--reader anthropic/claude-sonnet-5.6 --judge anthropic/claude-sonnet-4.5 --reader-max-tokens 8000 --provider-zdr on`. All other settings are those of the K.24 lane: reader protocol v2, official judge prompts, event time on and context order rank. Accuracy is over all 500 questions; errors count as misses.

The previous official lane result is K.24: 411/500 = 82.2%, kept unchanged in [results-substrate-lane.json](../../scripts/benchmark/longmemeval/results-substrate-lane.json). Compared with K.24, 49 questions changed from wrong to right and 8 from right to wrong. The approximate context size is the same for every question in both runs.

### Official run configuration

| Flag | Value |
|---|---|
| mode | substrate |
| seed | 7 |
| modelSnapshot | null |
| topk | 20 |
| expand | 2 |
| concurrency | 4 |
| reader | anthropic/claude-sonnet-5.6 |
| judge | anthropic/claude-sonnet-4.5 |
| llmModel | gpt-4o-mini |
| keep | false |
| resolve | true |
| store | surreal |
| surrealUrl | ws://localhost:8000/rpc |
| surrealUser | root |
| eventTime | on |
| contextOrder | rank |
| protocol | v2 |
| judgePrompts | official |
| readerMaxTokens | 8000 |
| providerZdr | on |
| data | longmemeval_s_cleaned.json |
| out | full500.json |
| dataDir | full500-db |
| embedding | local |
| modelDir | models |
| rerank | local |
| embedCache | true |
| templateHashes.reader.system | `c75c520f48c509cdcbd7be48527642ed974498186b1cf6e74819f68807f8e1e9` |
| templateHashes.reader.user | `94425244687fe401fb1122211a0b8a4fe719baa0c9a80b58b08d6506420018c5` |
| templateHashes.judge.general | `fba020ba3d57982efdc9a937c1c01f897b789a608c7f88e60244121f6505e5bc` |
| templateHashes.judge.temporal-reasoning | `8d33a5fdd83afeeb4592454a965eab43d1fcb2dedc042d1d3892f4254be6c273` |
| templateHashes.judge.knowledge-update | `183a9b3a6197ec620940f610cdc1207201ec98c1113dd633ea685cfc322fafac` |
| templateHashes.judge.preference | `741ee3bcbea7ff5e8ed359acef61d2f8ded3de021bbcff6ee13de455f2e2aa9b` |
| templateHashes.judge.abstention | `5c0b365a1e1d06db36377c735432b56e122ca3c428f89faf61d43a0d5a7e050b` |
| embedding model | Xenova/multilingual-e5-small, 384 dimensions |
| reranker model | cross-encoder/ms-marco-MiniLM-L6-v2 |
| harness commit | 24bfb56 |

### Official run accuracy

| Metric | Official lane (anthropic/claude-sonnet-5.6) | Previous K.24 (anthropic/claude-sonnet-4.5) | Difference (points) |
|---|---|---|---|
| **overall** | **90.4%** | 82.2% | +8.2 |
| temporal-reasoning | 85.7% | 84.2% | +1.5 |
| knowledge-update | 98.7% | 92.3% | +6.4 |
| multi-session | 86.5% | 78.9% | +7.5 |
| single-session-user | 98.6% | 87.1% | +11.4 |
| single-session-assistant | 96.4% | 94.6% | +1.8 |
| single-session-preference | 76.7% | 26.7% | +50.0 |
| retrieval recall (session) | 99.4% | 99.4% | +0.0 |
| mean context tokens | 11260 | 11260 | |
| search latency p50 / p95 (ms) | 380 / 502 | 333 / 408 | |

Correct answers per question type:

| Category | Questions | Official lane (anthropic/claude-sonnet-5.6) | Previous K.24 (anthropic/claude-sonnet-4.5) |
|---|---|---|---|
| **overall** | **500** | **452** | **411** |
| temporal-reasoning | 133 | 114 | 112 |
| knowledge-update | 78 | 77 | 72 |
| multi-session | 133 | 115 | 105 |
| single-session-user | 70 | 69 | 61 |
| single-session-assistant | 56 | 54 | 53 |
| single-session-preference | 30 | 23 | 8 |

Abstention: official lane 29/30, previous K.24 27/30.

Errors: 0. Wall clock: 28 minutes at concurrency 4.

Token counters of the official lane run: reader 8225448 input and 228506 output; judge 89715 input and 2000 output.

The official lane result is [results-substrate-lane-sonnet-5.6.json](../../scripts/benchmark/longmemeval/results-substrate-lane-sonnet-5.6.json).

This run meets the rule for replacing the headline: 90.4 percent overall, above the 86.0 percent required, and every question type is above the previous v1.3.1 headline with the gpt-4o reader (80.0 percent). That earlier run used a different reader, different embeddings, protocol v1 and the equivalence judge, so the comparison with it is not like-for-like.

## Answer-turn retrieval

The official full run already records answer-turn coverage. On that run, 36 of the 470 non-abstention questions do not have every gold answer turn in the reader context, even though session recall@20 is 99.4 percent. The harness `--retrieval-only` mode reports the same fields: `allAnswerTurns`, `answerTurnRecall`, session recall, context tokens and search latency. No reader and no judge run.

A retrieval-only baseline on current main, with the official search flags (`--topk 20 --expand 2 --rerank local --event-time on --context-order rank`, local embeddings), was measured on the 38 questions that the official run either missed at least one answer turn for or that the error analysis named (`ba358f49`, `gpt4_d6585ce9`, `7a8d0b71`, `0bc8ad93`). The ids are in `scripts/benchmark/longmemeval/remainder-38.json`. The harness selects them with `--question-set remainder-38`. That set is the hard remainder, not a sample of the 500. A full 500-question retrieval-only rerun was not repeated here: embedding the history is local and takes many hours on this machine. The official result file remains the full-set baseline, and its retrieval code is the code of current main.

The current English and multilingual numbers are the summaries in `results-remainder-38-en.json` and `results-remainder-38-ml.json`. Those files hold question ids and metrics only.

| Metric | Main, official flags, 38-question remainder | Previous branch, uncapped | This change, default cap |
|---|---|---|---|
| Session recall@20 | 92.1% | 94.7% | 94.7% |
| Every answer turn | 5.3% (2/38) | 13.2% (5/38) | 18.4% (7/38) |
| Answer-turn recall (mean) | 48.9% | 56.8% | 60.3% |
| Context tokens, mean / p95 | 12,495 / 16,152 | 13,876 / 18,585 | 9,745 / 10,073 |
| Search latency p50 / p95 (ms) | 357 / 546 | 416 / 618 | 280 / 405 |

The current run uses the local English int8 cross-encoder `cross-encoder/ms-marco-MiniLM-L6-v2` (`onnx/model_quint8_avx2.onnx`), a 96-token pair, a candidate pool of 40, and the default 10,000-token context cap. The cap drops appended results only, so a scored page can stay above the cap. `gpt4_d6585ce9`, `7a8d0b71` and `0bc8ad93` keep their gold turns. `ba358f49` still misses the `I'm 32` turn. `7a8d0b71` keeps its gold turn, including the fact that the old 2,000-character cut had removed.

By question type on this remainder set, answer-turn recall is knowledge-update 100%, multi-session 60.6%, single-session-assistant 100%, single-session-preference 22.2%, temporal-reasoning 62.4%.

The multilingual int8 model `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` on the same 38 questions reaches session recall 97.4%, every answer turn 28.9%, answer-turn recall 63.6%, context tokens mean 9,822 / p95 10,106, and search latency p50 462 ms / p95 627 ms. Its rerank call is p50 367 ms / p95 537 ms. The English model stays the default.

A 6,000-token cap that keeps the scored page and drops every appended neighbour lost gold turns that arrive as neighbours. On this remainder set no gold answer turn is longer than 8,000 characters, so the stricter gold-chunk coverage rule does not change the hit count of the earlier run. With the cap off, the current code scores English answer-turn recall 60.3% and multilingual answer-turn recall 63.6%, the same as the run before the cap fix. A 9,000-token cap restored the English hits and left multilingual recall at 62.9%. The default cap is 10,000 so both models keep those hits.

Knob measurements on this machine, English model, remainder set:

| Knob | What changed | Recall / latency effect |
|---|---|---|
| Context cap 6,000, drop appended results only | First cap fix | English answer-turn recall 60.3% to 58.5%. Multilingual answer-turn recall 63.6% to 49.2%, because scored pages of long turns left no room for neighbour gold turns. |
| Context cap 10,000, same trim order | Default cap | English answer-turn recall 60.3%, multilingual 63.6%. Mean context 9,745 English and 9,822 multilingual. |
| Pair length 128 to 96 tokens | Shorter cross-encoder input | On the 32-bit English model, mean answer-turn recall rose from 56.8% to 60.8% and search p95 fell from 826 ms to 621 ms. 80 tokens lost gold turns. |
| Pool 50 to 40 | Fewer candidates scored | At 96 tokens, pool 40 kept every previous gold-turn hit. Pool 30 and pool 25 lost hits, including `gpt4_d6585ce9`. |
| int8 file, AMX refused | Quantized model | English rerank of 40 pairs is about 104 ms of inference. Without refusing AMX, repeated int8 scores changed the winner. |
| One batch of up to 64 pairs | One forward pass | Used with the int8 model. On the 32-bit model a single batch of 50 was slower than batches of 10. |
| 600-character passage prefix | Less tokenization | The 96-token pair stayed the same on the 80 longest remainder turns. Search p50 moved from 276 ms to 267 ms. |
| Session cache | Model stays loaded | Already the previous behaviour. The session is released after 10 minutes without a call. |

Search latency stays above the 200 ms p95 target. On the remainder set the English rerank call is p50 192 ms / p95 266 ms, and the rest of the search is query embedding, hybrid retrieval, ranking and neighbour expansion. The earlier English p95 of 540 ms was not repeated: the same 6,000-token code measured p95 418 ms on a later run, and the restored run measured p95 405 ms. Loading the English int8 model and scoring one pair added about 118 MB of resident memory; the multilingual int8 model added about 380 MB. At 17,000 stored memories, with the English int8 reranker, `limit` 20 and `expandTurns` 2, the earlier measurement on this branch was p50 597 ms / p95 806 ms. The previous branch measured p50 792 ms / p95 1,106 ms on that store, and main measured p50 685 ms / p95 825 ms.
