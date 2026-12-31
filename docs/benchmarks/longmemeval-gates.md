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

**Result: not passed in run 1; run 2 is pending.** The thresholds above are
not proven.

### Run 1 (protocol `answer-1`)

Run 1 was made on commit `7f37e772ff0bb58aec7a38420a8f9a3c24ae06ba`, source
hash `fc4878b65489934479a9f3c8fe4ba80875dbcda06e4459bcb1089b41ca01b3da`,
protocol `answer-1`. Its record is
`scripts/benchmark/longmemeval/gates/K.26.json`.

| Measure | Run 1 | Pass |
|---|---|---|
| `false-abstention`, judged right | 8 of 32 | no (at least 12) |
| `true-abstention`, judged right | 27 of 30 | yes |
| `control`, judged right | 53 of 60; one question type lost 3 of its 10 | no (at least 57, no type more than 2) |
| Net gain | 0 (8 gained, 8 lost) | no (at least 8) |
| `preference`, judged right | 7 of 30 | baseline |
| `multi-session-errors`, judged right | 4 of 28 | reference |
| Questions with a cut context | 0 | yes |
| Errors of the run | 1 (`reader`) | yes |

What the flags and counters of the record say, without any text of a question
or an answer:

- The second look ran for 32 of the 155 questions and refused 29 times. 12 of
  these refusals are on abstention questions and are judged right. 11 are on
  questions for which not every answer turn was in the context. 6 are on
  questions with every answer turn in the context; for 3 of them the first
  call had written fewer notes than the history has answer turns. The 3
  answers of the second look are all on abstention questions. On a question
  that has an answer the second look gave no answer in 17 calls.
- Of the 21 questions of `false-abstention` with every answer turn in the
  context, 8 were judged right, all of them by the first call. 6 were refused
  without a note, which ends without a second look; 3 were refused by the
  second look; 4 were answered wrong. Of the 11 other questions none was
  judged right.
- An answer with at least one valid note was judged right in 59 of 77 cases on
  questions that have an answer, an answer without one in 4 of 23 cases over
  all questions. Right answers with notes had at least as many notes as the
  history has answer turns in 54 of 59 cases, wrong ones in 8 of 18.
- The reader wrote 156 output tokens per call on average. The reply format of
  `answer-1` had no place for the working that its rules on dates and on
  counting ask for.
- The one error is a call of the reader that ended without a reply.

### Changes after run 1 (protocol `answer-2`)

Each change follows from the counters above and names no question:

- The first call writes a note for every passage that states what is asked or
  a part of it, not only for the passage it uses, and an answer that is not a
  refusal rests on at least one note. More complete notes also decide what the
  second look gets to read.
- An answer that is worked out from the entries names in one sentence what it
  is worked out from and then gives the result. No `COMPUTE:` line and no
  value of a note are asked for.
- The system text of the second look is unchanged. Its refusals in run 1
  follow what it was given to read.
- The harness sends a call of the service once more after an empty reply; the
  summary counts these calls as `readerRetries`.

These changes are in measured files. The record of run 1 is therefore **stale
for the current head**: it has another source hash and another protocol hash
than the head. It stays in the repository as the record of run 1 and is not
the gate result of the head. Run 2 replaces
`scripts/benchmark/longmemeval/gates/K.26.json`, and this section then gets
its numbers, its commit and its source hash.

Two limits that the changes do not remove: for 11 of the 32 questions of
`false-abstention` the context does not hold every answer turn, and a refusal
without a note is final by the decision table of the service.
