# LongMemEval: question sets and gate results of the answer wave

The answer wave (K.25 to K.27) changes how an answer is made from retrieved
memories. Its tickets are measured on fixed question sets that are derived
from the lane full run of K.24 (`scripts/benchmark/longmemeval/results-substrate-lane.json`,
documented in [longmemeval.md](./longmemeval.md)). This page defines the sets,
says how a gate run is made and recorded, and gives the gate result of each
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
`false-abstention` share 9 questions, `true-abstention` and `control` share
10. Unions that later gates use: `preference` with `control` 90 questions,
`multi-session-errors` with `control` 88, `true-abstention` with `control` 80.

For 21 of the 32 questions of `false-abstention` and for 13 of the 28
questions of `multi-session-errors`, every answer turn was in the context of
the lane run. The file lists these ids under `allAnswerTurns`.

To derive the file again and compare the counts:

```bash
node scripts/benchmark/longmemeval/subsets.mjs \
  --result scripts/benchmark/longmemeval/results-substrate-lane.json --seed 7 \
  --out scripts/benchmark/longmemeval/subsets/lane-gates.json
```

The tool prints each count next to the expected one. The same input gives the
same file, byte for byte; `tests/benchmark/lme-subsets.test.ts` checks the
committed file against the output of the tool.

## The lane run on these sets

These numbers are read from the result file of K.24 and are not measured
again. They are the comparison for every gate of the wave.

| Set | Judged right in the lane run |
|---|---|
| `false-abstention` | 0 of 32 |
| `true-abstention` | 27 of 30 |
| `control` | 60 of 60 |
| `preference` | 8 of 30 |
| `multi-session-errors` | 0 of 28 |

Of the 80 different questions of `true-abstention` and `control`, the lane run
answered 77 right.

## Gate runs and gate records

A gate run uses the lane configuration of K.24 for the search (`limit` 20,
`expandTurns` 2, the local reranker, event time on, local embeddings), the
official judge prompts, and the reader and the judge of the lane run. The
answer comes from the answer service (`--answer service`) with the context cap
at 200,000 characters, the upper end of its range, so that no context is cut.
The default cap of the product stays 60,000.

The harness runs against `packages/core/dist`. Every block starts with the
build of the core.

The free context check, before any paid call. It builds the context of the
service for the 155 questions and calls no model. `contextsCut` in the summary
must be 0: with a cut context the gate would not run the lane configuration.

```bash
npm run build --workspace=packages/core
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --topk 20 --expand 2 --rerank local --event-time on \
  --answer service --answer-context-chars 200000 --retrieval-only \
  --question-set scripts/benchmark/longmemeval/subsets/lane-gates.json \
  --sets false-abstention,true-abstention,control,preference,multi-session-errors \
  --out <OUT_FILE>
```

The gate run. It calls the reader and the judge and writes the gate record:

```bash
npm run build --workspace=packages/core
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --topk 20 --expand 2 --rerank local --event-time on --judge-prompts official \
  --answer service --answer-context-chars 200000 \
  --question-set scripts/benchmark/longmemeval/subsets/lane-gates.json \
  --sets false-abstention,true-abstention,control,preference,multi-session-errors \
  --reader <READER> --judge <JUDGE> --record-answers off \
  --out scripts/benchmark/longmemeval/gates/K.26.json
```

A gate record (`--record-answers off`) holds, per question, the id, the type,
the sets it is in, whether it was judged right, and the flags and counters of
the answer service. It holds no text of the data set, of a model or of the
environment; an error is one of the codes `ingest`, `search`, `reader`,
`judge` and `other`. Its public configuration names the commit and the source
hash it was measured on and the version and the hash of the answer protocol.
`tests/benchmark/lme-gate-records.test.ts` checks every file under
`scripts/benchmark/longmemeval/gates/`.

### Source hash

The source hash is a SHA-256 over the measured files:

- every file under `packages/core/src/`, on all levels;
- the `.mjs` files that are direct children of
  `scripts/benchmark/longmemeval/`. The directory is not read recursively: a
  `.mjs` file in a directory below it is not measured;
- `scripts/benchmark/longmemeval/subsets/lane-gates.json`.

The files are taken in the order of their paths relative to the repository,
with `/` as the separator, sorted as strings. For each file the hash takes the
path, a zero byte, the length of the file in bytes as a decimal number, a zero
byte, and the bytes of the file as they are on disk.

```bash
node scripts/benchmark/longmemeval/run.mjs --source-hash
```

### Validity of a gate record

- A gate run is made on a built checkout of the head, rebased onto `main`,
  with every dependency of the ticket merged.
- A record is valid for a head when the command above, run on that head,
  prints the `sourceHash` of the record.
- A commit or a rebase that changes a measured file gives another hash. The
  record is then stale and is reported as stale, not as a gate result.

## Gate of K.26: answer service

K.26 adds the answer service: notes before an answer, a check of the notes,
and no abstention without a second look when a valid note exists. Three sets
carry its thresholds. `preference` and `multi-session-errors` are run without
a threshold: the first is the baseline of K.25, the second a reference for
K.27.

| Measure | Lane run | Pass | Aim |
|---|---|---|---|
| `false-abstention`, judged right | 0 of 32 | at least 12 | 16 |
| `true-abstention`, judged right | 27 of 30 | at least 26 | 27 |
| `control`, judged right | 60 of 60 | at least 57, and no question type loses more than 2 of its 10 | 59 |
| Net gain: the questions of `false-abstention` judged right, minus the losses | | at least 8 | |
| `preference`, judged right | 8 of 30 | none (baseline of K.25) | |
| `multi-session-errors`, judged right | 0 of 28 | none (reference for K.27) | |
| Questions with a cut context | 0 | 0 | |
| Errors of the run | | at most 2 | |

A loss is a question that the lane run answered right and the gate run
answers wrong, in `true-abstention` or `control`; each of their 80 different
questions counts once.

**Result: pending (paid run executed by maintainer side after the fast and
deep stages approve the code).** No gate record of K.26 is committed yet, and
the thresholds above are not proven. The record is added as
`scripts/benchmark/longmemeval/gates/K.26.json` by a separate commit after the
code is approved, so that a review fix does not make the record stale. This
section then gets the numbers of the record, its commit and its source hash.
