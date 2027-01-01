# LongMemEval: question sets and gate results of the answer wave

The answer wave changes how an answer is made from retrieved memories. Its
tickets are measured on fixed question sets that are derived from the lane
full run of K.24 (`scripts/benchmark/longmemeval/results-substrate-lane.json`,
documented in [longmemeval.md](./longmemeval.md)). This page defines the sets,
says how a gate run is made and recorded, and gives the gate state of each
ticket. It changes no published number.

## Question sets

The sets are in `scripts/benchmark/longmemeval/subsets/lane-gates.json`. The
file holds ids, counts and the rules as text; it holds no question text and no
answer text. `subsets.mjs` derives it from the records of the lane run by
these rules and by nothing else, with seed 7:

| Set | Rule | Size |
|---|---|---|
| `preference` | question type `single-session-preference` | 30 |
| `true-abstention` | abstention question | 30 |
| `false-abstention` | not an abstention question, no error, judged wrong, and the recorded answer contains the refusal sentence | 32 |
| `multi-session-errors` | question type `multi-session`, no error, judged wrong | 28 |
| `control` | judged right, no error, in none of the sets `preference`, `false-abstention` and `multi-session-errors`: the first 10 non-abstention questions of each of the five other question types, and the first 10 abstention questions, in the order of the SHA-256 hash of seed, the word `control` and the id | 60 |

The five sets hold 155 different questions. `multi-session-errors` and
`control` share no question; their union has 88. 9 questions of
`multi-session-errors` are also in `false-abstention`. For 13 of the 28
questions of `multi-session-errors`, every answer turn was in the context of
the lane run; the file lists these ids under `allAnswerTurns`.

To derive the file again and compare the counts:

```bash
node scripts/benchmark/longmemeval/subsets.mjs \
  --result scripts/benchmark/longmemeval/results-substrate-lane.json --seed 7 \
  --out scripts/benchmark/longmemeval/subsets/lane-gates.json
```

The tool prints each count next to the expected one. The same input gives the
same file, byte for byte.

## The lane run on the sets of K.27

These numbers are read from the result file of K.24 and are not measured
again. They follow from the rules of the sets.

| Set | Judged right in the lane run |
|---|---|
| `multi-session-errors` | 0 of 28 |
| `control` | 60 of 60 |

## Gate runs and gate records

A gate run uses the lane configuration of K.24 for the search (`limit` 20,
`expandTurns` 2, the local reranker, event time on, local embeddings), the
official judge prompts, and the reader and the judge of the lane run. The
answer comes from the answer service (`--answer service`) with the context cap
at 200,000 characters, the upper end of its range, so that no context is cut.
The default cap of the product stays 60,000.

The harness runs against `packages/core/dist`. Every block starts with the
build of the core.

A gate record (`--record-answers off`) holds, per question, the id, the type,
the sets it is in, whether it was judged right, and the flags and counters of
the answer service. It holds no text of the data set, of a model or of the
environment: no answer, no sub-query, no store address, and an error as one of
the codes `ingest`, `search`, `reader`, `judge` and `other` (the message goes
to the error output of the run). Its public configuration names the commit
and the source hash it was measured on, and the version and the hashes of the
answer protocol and of the plan instructions.

Two rules of a pass concern replies of the reader. A reply that was cut at the
output limit, or a list of notes without an answer line, is an error with the
code `reader` and counts as wrong; the product answers 502 for it. A call
without any reply is sent once more by the harness, which the product does
not do; `readerRetries` in the summary counts these requests, and a gate
report gives the number next to the errors of the pass.

### Source hash

`node scripts/benchmark/longmemeval/run.mjs --source-hash` prints the hash of
the measured files and ends. No data set and no model is needed. The hash is a
SHA-256 over

- every file under `packages/core/src/`, at all levels,
- the `.mjs` files that are direct children of `scripts/benchmark/longmemeval/`,
- `scripts/benchmark/longmemeval/subsets/lane-gates.json`,

in the order of their paths relative to the repository (with `/`, sorted as
strings). For each file the hash takes the path, a zero byte, the length in
bytes as a decimal number, a zero byte, and the bytes of the file.

### Validity of a gate record

- A record is valid for a head when `run.mjs --source-hash` on that head
  prints the `sourceHash` of the record.
- A commit or a rebase that changes a measured file makes the record stale.
- A stale record is reported as stale, not as a gate result, and is replaced
  by a new run or by `na`.

A record is added by a commit of its own that changes nothing but files under
`scripts/benchmark/longmemeval/gates/` and this page. Such a commit changes no
measured file, so the record stays valid for the head that holds it.

## K.27: counting and aggregation across sessions

State: **pending**. The code, the free tests and the free checks are done.
The paid gate run is made by the maintainer after the review stages approve
the code. No number of the gate is measured yet, and the thresholds are not
proven.

The gate run has two passes over the sets `multi-session-errors` and `control`
(88 questions), once per value of `--answer-decompose`, and a baseline pass
over `multi-session-errors` (28 questions).

The free context check, before any paid call. It builds the context for the 88
questions and calls no model. `contextsCut` in the summary must be 0, and
`rerank.unanswered` must be 0 as well:

```bash
npm run build --workspace=packages/core
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --topk 20 --expand 2 --rerank local --event-time on \
  --answer service --answer-context-chars 200000 --retrieval-only \
  --question-set scripts/benchmark/longmemeval/subsets/lane-gates.json \
  --sets multi-session-errors,control --out <OUT_FILE>
```

The two passes, with `<VARIANT>` `off` and `auto`:

```bash
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --topk 20 --expand 2 --rerank local --event-time on --judge-prompts official \
  --answer service --answer-decompose <VARIANT> --answer-context-chars 200000 \
  --question-set scripts/benchmark/longmemeval/subsets/lane-gates.json \
  --sets multi-session-errors,control \
  --reader <READER> --judge <JUDGE> --record-answers off \
  --out scripts/benchmark/longmemeval/gates/K.27-<VARIANT>.json
```

### Thresholds

| Measure | Lane run | Pass |
|---|---|---|
| `multi-session-errors`, judged right, better variant | 0 of 28 | at least 8 of 28, and at least 4 more than the baseline pass |
| `control`, judged right, the same variant | 60 of 60 | at least 57, and no group of 10 loses more than 2 |
| Questions with a cut context, each pass | 0 | 0 |
| Errors of a pass | | at most 2 |

`auto` is recommended only if it is right on at least 2 more questions of
`multi-session-errors` than `off` and loses at most 1 more question of
`control`. Otherwise the option stays off by default and is documented as
measured without a gain.

### The baseline pass (open)

The brief defines the baseline as the answer service without this ticket,
measured on the base commit. The base commit has no answer service: the ticket
that was to add it ended without a merge, and this ticket brings the service
itself. The baseline pass of the brief can therefore not be made, and the
baseline is set by the planner and the maintainer, not by this page.

A baseline that can be measured on the head, as a proposal: the reader of the
lane run (`--answer harness --protocol v2`, the default answer path of the
harness) over `multi-session-errors`, with the flags of the two passes. The
difference to a pass is then the answer service of this ticket and nothing
else. A test pins that a run without the new flags sends the requests of
before.

```bash
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --topk 20 --expand 2 --rerank local --event-time on --judge-prompts official \
  --protocol v2 \
  --question-set scripts/benchmark/longmemeval/subsets/lane-gates.json \
  --sets multi-session-errors \
  --reader <READER> --judge <JUDGE> --record-answers off \
  --out scripts/benchmark/longmemeval/gates/K.27-base.json
```

### Token estimate of one gate run

From the token counters of the lane run (reader: about 11,800 input and 230
output tokens per question; judge: about 200 input tokens per question), the
longer system text, the notes, and for a decomposed question a context of up
to one and a half times the size:

| Pass | Questions | Reader input | Reader output |
|---|---|---|---|
| Baseline | 28 | about 0.35 million | about 7,000 |
| `off` | 88 | about 1.1 million | about 30,000 |
| `auto` | 88 | about 1.35 million, plan calls included | about 38,000 |
| Total | | about 2.8 million | about 75,000 |

The judge adds about 50,000 input tokens over the three passes. The ingest
uses local embeddings and no model tokens. A run is stopped when it passes 3.8
million input tokens or 220,000 output tokens in total.

The run can be staged: the free context check first, then the baseline pass
and `off` (about 1.45 million input tokens), and `auto` only when the
decomposition is to be measured.

### Result

Not measured. The records `gates/K.27-base.json`, `gates/K.27-off.json` and
`gates/K.27-auto.json` are added by a separate commit after the paid run, and
this section then gives the numbers per set, per group of 10 of `control`, and
the counters of the service (plan calls, decomposed questions, answers with a
calculation, valid notes, tokens).
