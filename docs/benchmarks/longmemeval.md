# LongMemEval_S results

NovaCortex evaluated on [LongMemEval](https://arxiv.org/abs/2410.10813) (ICLR 2025),
the current de-facto standard for agent-memory evaluation — 500 human-curated
questions, each against ~40–60 chat sessions (~115k tokens) of history, across six
categories including knowledge updates, temporal reasoning and abstention.

Dataset: [`longmemeval_s_cleaned`](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned)
(the maintainer's cleaned revision). Harness: [`scripts/benchmark/longmemeval/`](../../scripts/benchmark/longmemeval/)
— fully reproducible, raw per-question outputs published alongside the summaries.

## Headline: v1.3.1 configuration — 80.0% (gpt-4o reader)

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

These numbers are not the retrieval numbers of the published runs above. The
published runs embed through an OpenAI-compatible endpoint with other models.
The baseline below embeds with the built-in local model of the core
(`Xenova/multilingual-e5-small`, 384 dimensions), which is the default of the
product and makes the run repeatable without a model API.

Gate set: 100 questions of the categories multi-session and
temporal-reasoning (`--subset 100 --seed 7`), substrate mode, 49,354 ingested
turns with 49,257 different texts. 7 of the 100 are abstention questions; they
are counted and are not part of the shares. Every other question has at least
one turn marked as holding the answer. `default` is the published search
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

- With the published configuration, at least one evidence session is found
  for 98.9% of the questions, every evidence session for 76.3%, and every
  answer turn for 67.7%. For multi-session questions every answer turn is in
  the context for 56.8%.
- A higher `limit` raises every share and the context size with it: `limit`
  20 has every answer turn for 80.6% at 1.83 times the context tokens of the
  published configuration.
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
and not a threshold: no reranker is configured by default, and the published
runs above did not use one.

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

## Event time and context order

The published runs send no source time with a turn, so the store writes the
time the turn was stored, and they hand the reader the retrieved turns in the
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

**No score on this page changes, and there is no score for the timeline
yet.** Every number above was measured with the defaults, `--event-time off`
and `--context-order rank`, and a run with the defaults builds the same
context and stores the same memories as before. Whether a reader answers
better from a timeline can only be measured with a reader and a judge. That
run is approved (Q-36) and planned, and it was not made yet: the environment
that built this change holds no key for a model endpoint.

| Measurement | Status |
|---|---|
| Accuracy with `chronological` against `rank`, paired, on temporal-reasoning and multi-session questions | na (key not available in builder env) |

The planned run, as the maintainer set it:

- Question set: `--categories temporal-reasoning,multi-session --subset 100 --seed 7`,
  the 100 questions of the gate set.
- Two runs over it, paired by question: `--event-time on --context-order rank`
  and `--event-time on --context-order chronological`. Reader, judge and
  protocol are those of the headline run, the same in both.
- Thresholds on the paired questions: for temporal-reasoning `chronological`
  is at least 3 points above `rank`; for multi-session it is at most 2 points
  below `rank`.
- Reported: the accuracy per question type of both runs and the token counters
  of the result (`tokens.reader`, `tokens.judge`).

What was measured without a reader and without a judge, on the gate set of the
retrieval lane (100 questions, the local embedding model, the published search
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

The v1.3.1 runs above (the headline, the reader sweep and the fully-local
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

This is where `single-session-preference` stands in the tables above: 16.7%
with the `gpt-4o` reader and 33.3% with the `gpt-5-mini` reader. Counted from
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

**No score on this page changes, and there is no score for `v2` or for the
official judge prompts yet.** Every accuracy above that comes from a reader
and a judge was measured with `v1` and `equivalence`. The exceptions are the
two oldest result files, the v1.3.0 baseline and the knowledge-update run of
the intelligence configuration: they were committed before this protocol and
this judge wording entered the harness, which then had a shorter reader
prompt and a stricter judge wording. A run without the two flags sends the reader and the judge the
same requests as before. What `v2` changes can only be measured with a reader
and a judge. That run is approved (Q-36) and planned, and it was not made
yet: the environment that built this change holds no key for a model
endpoint.

| Measurement | Threshold | Status |
|---|---|---|
| `single-session-preference` questions answered correctly with `v2` | at least 50% | na (key not available in builder env) |
| Abstention questions answered correctly with `v2`, against `v1` | at most one question lost | na (key not available in builder env) |

The planned run:

- Question set: the 30 `single-session-preference` questions and the 30
  abstention questions of the data set (12 multi-session, and 6 each of
  single-session-user, temporal-reasoning and knowledge-update).
- Two runs over it, paired by question: `--protocol v1` and `--protocol v2`.
  Reader and judge are those of the headline run, and the set of judge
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
another method. It is published only next to its configuration and next to the
numbers above, and the numbers and result files above stay (Q-36). Every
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
