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

## Reproduce

```bash
curl -L -o longmemeval_s.json \
  https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main/longmemeval_s_cleaned.json
OPENAI_API_KEY=... node scripts/benchmark/longmemeval/run.mjs \
  --data longmemeval_s.json --mode substrate --concurrency 5
```

Total cost of the full 500-question substrate run: ≈ $4 (embeddings + mini reader +
gpt-4o judge).
