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
first call and the context of the second look for the 155 questions and calls
no model. `contextsCut` in the summary counts a question when either context
is cut, and it must be 0: with a cut context the gate would not run the lane
configuration. `rerank.unanswered` must be 0 as well.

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
and no abstention without a second look. Three sets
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

**Result: not passed in run 1, run 2 and run 3.** The thresholds above are
not proven.

### Run 1 (protocol `answer-1`)

Run 1 was made on commit `7f37e772ff0bb58aec7a38420a8f9a3c24ae06ba`, source
hash `fc4878b65489934479a9f3c8fe4ba80875dbcda06e4459bcb1089b41ca01b3da`,
protocol `answer-1`. Its record was
`scripts/benchmark/longmemeval/gates/K.26.json` until run 2 replaced it; it
is in the history of the file.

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

### Run 2 (protocol `answer-2`)

Run 2 was made on commit `ecb033bd224e7b849ed21dc6483b0d10cf71d794`, source
hash `def481ea1208405d23f16926e55d4341abcfbeaf1ceb8ac63e788c02488fedbf`,
protocol `answer-2`. Its record replaced the record of run 1 in
`scripts/benchmark/longmemeval/gates/K.26.json`.

| Measure | Run 2 | Pass |
|---|---|---|
| `false-abstention`, judged right | 9 of 32 | no (at least 12) |
| `true-abstention`, judged right | 26 of 30 | yes |
| `control`, judged right | 56 of 60; no question type lost more than 1 | no (at least 57) |
| Net gain | 4 (9 gained, 5 lost) | no (at least 8) |
| `preference`, judged right | 6 of 30 | baseline |
| `multi-session-errors`, judged right | 3 of 28 | reference |
| Questions with a cut context | 0 | yes |
| Errors of the run | 0 | yes |

What the flags and counters of the record say:

- The first call refused 46 of the 155 questions. 20 refusals had no valid
  note and ended without a second look: 13 on abstention questions, judged
  right, and 7 on questions of `false-abstention` that had every answer turn
  in the context.
- The second look ran for 26 questions. On the 12 abstention questions it
  refused 10 times and answered twice, all judged right. On the 14 questions
  that have an answer it refused 14 times; 4 of them had every answer turn in
  the context of the first call. Over both runs the second look, which read
  the noted entries only, answered none of 31 refusals of a question that has
  an answer.
- Of the 21 questions of `false-abstention` with every answer turn in the
  context, 9 were judged right, 8 were refused and judged wrong (7 without a
  second look, 1 after it), and 4 were answered wrong. Of the 11 other
  questions 10 were refused after a second look and one was answered wrong;
  none was judged right, as in run 1.
- The 5 losses: 3 answers of the first call with valid notes, 1 answer of the
  first call without a note, 1 refusal that the second look repeated although
  every answer turn was in the context.
- The 4 wrong results of `true-abstention` are answers of the first call.

### Scope extension after run 2 (protocol `answer-4`)

The maintainer extended the ticket after run 2 by two points, with the
thresholds unchanged: the retrieval of the answer path is to bring the answer
turns of the 11 questions into the context, within the cap of 200,000
characters and without a change for the control questions; and the second
look is to read the whole context and to run for a refusal without a note as
well.

**Why the answer turns were missing.** The search embeds the question, fuses
the dense and the lexical ranking, reranks a pool of 50 candidates, returns
20, and adds two neighbour turns on each side of a hit. A retrieval-only run
with search variants on the 32 questions of `false-abstention` gives, for each
of the 11 questions, where its missing answer turns are. It reads no text of a
question or an answer.

| Where the missing answer turns are | Questions of the 11 |
|---|---|
| In the pool of 50, and ranked below place 20 by the reranker | 1 |
| A neighbour of a candidate that the reranker puts on places 21 to 50 of the pool of 50 | 1 |
| On places 51 to 100 of the fused ranking, outside the pool | 3 |
| On places 101 to 200 of the fused ranking; in the context as a neighbour of a hit once the pool holds 100 candidates and 50 are returned | 4 |
| On places 101 to 200 of the fused ranking, one of three still missing with the wider search | 1 |
| Not on the first 200 places of the fused ranking | 1 |

The answer turns are short turns of the user, 170 to 530 characters, and for
7 of the 11 questions there are two or three of them. The cut of a stored
turn at 2,000 characters, the event time and a filter on sessions or dates
play no part: the search of the gate sets no such filter. The cause is the depth of the search: the size of the
pool, the cut after the rerank, and the neighbour turns that only a hit
brings along. One question is out of reach of any depth up to 200; it needs
another wording of the query, which a search without a model call does not
have.

**What changed.**

- Every refusal of the first call gets a second look, with or without a
  valid note. A refusal is never the result of one call.
- Before the second call the service searches once more with the widest
  search an answer may ask for: 50 memories from a pool of 100 candidates,
  every other option as in the first search, the two neighbour turns
  included. The second call reads the entries of the first call in their
  order and with their labels, and after them the memories that only the
  wider search returned, under the same cap.
- The wider search runs only after a refusal. The search, the context and
  the system text of the first call are those of run 2, so a question that
  the first call answers is read as in run 2.
- The second call has the rules of the first call, the reasons why a first
  reading misses an answer, and the rule that a question about another
  person, item, place or time than the entries state is refused again. It
  writes notes in the grammar of the first call; they are checked against the
  context it read. Its answer stands only with a valid note. Its output limit
  stays at the 400 tokens of the brief; its text asks for short passages and
  a reply under 250 words.
- The second call gives an answer only in a complete reply. The refusal of
  the first call stands when the second call gives no reply, when its reply
  has no `ANSWER:` line, and when its reply was cut off at the output limit,
  whatever the reply holds: a cut after `ANSWER:` leaves a part of an
  answer. A reply counts as cut off when the endpoint says so in its finish
  reason, or when it has as many output tokens as the limit allows. The
  first call is read as before; there a reply without an `ANSWER:` line is
  the answer. A record says in `secondLookIncomplete` that the second look
  of its question gave no complete reply, and the summary counts these
  records, so a run shows how many second looks the limit of 400 tokens
  ended.
- `run.mjs --answer service --retrieval-only` builds the context of the
  second look for every question and writes its size, its entries left out
  and its coverage. `contextsCut` counts a question when either context is
  cut.

**Free context check on the head.** The command of the free context check
above, over the 155 questions, on the measured files with source hash
`5ada98e372f440b953d7c892beeabb697d4144fdc9a49b2a180f6e697c961215` and
protocol `answer-4`, hash
`4096022eef5474c62d94d68830d8c838c0496c1d38652f0650fa94a64defea19`. One
process; the local reranker answered each of its 465 calls
(`rerank.unanswered` 0). The check calls no model.

| Measure | Context of the first call | Context of the second look |
|---|---|---|
| Questions with a cut context (`contextsCut`) | 0 | 0 |
| Entries left out | 0 | 0 |
| The 11 questions: every answer turn in the context | 0 of 11 | 9 of 11 |
| The 11 questions: answer turns in the context | 8 of 21 | 19 of 21 |
| `false-abstention`: every answer turn in the context | 21 of 32 | 30 of 32 |
| `multi-session-errors`: every answer turn in the context | 13 of 28 | 21 of 28 |
| `preference`: every answer turn in the context | 27 of 30 | 29 of 30 |
| `control`, the 52 questions with a marked answer turn | 52 of 52 | 52 of 52 |
| All questions that have an answer: every answer turn in the context | 102 of 125 | 115 of 125 |
| Questions with fewer answer turns than in the first context | | 0 |
| Characters of a context: mean | 49,012 | 121,231 |
| Characters of a context: largest | 76,172 | 192,168 |

The context of the first call is the one of run 2 for each of the 155
questions: the same number of characters, of returned memories and of answer
turns as in the record of run 2. Of the 2 questions of the 11 that stay
incomplete, one has 2 of its 3 answer turns in the context of the second
look, and one is the question that no depth up to 200 reaches.

The wider search reranks 100 candidates in one call. The local reranker has a
time limit of 3,000 ms for a call; a call over the limit is skipped and the
fused order is used. In this check a call took 323 ms at the median and
567 ms at p95. In an earlier check with four processes at the same time on
four cores, calls were skipped, and one of the 9 questions lost an answer
turn. `rerank.unanswered` in the summary must be 0 in the free check and in
a gate run; the record of run 2 has 0.

**What the check does not show.** It calls no model. Which questions get a
second look, and what the second call answers, is only known after a scored
run.

- **The reader input of a run grows above the stop line of the brief.**
  Run 2 used 2,085,673 input tokens of the reader. A second call on the
  questions that run 2 refused reads 123,503 characters on average, about
  32,400 tokens at the 3.92 characters per token of run 2. With the 46
  refusals of run 2 that is about 1.49 million tokens for the second calls
  and about 3.55 million for the run; with the 51 refusals of run 1 about
  3.71 million. The brief stops a run at 2.8 million input tokens of the
  reader. The harness does not enforce that line; the person who runs the
  gate does. The maintainer decided on these numbers to keep the wide second
  look of this head and to raise the line for run 3; the new line is fixed
  before the run starts. Estimates for a narrower second look, from
  the search variants on the 32 questions of `false-abstention`: the whole
  context of the first call without a wider search, 0 of the 11 questions
  complete, about 2.7 million; 20 memories from a pool of 100, 6 of 11,
  about 2.9 million; the same with three neighbour turns, 7 of 11, about
  3.1 million. Each is a change of the options in `widerSearch`. The
  output of the reader stays far below its line of 160,000 tokens: run 2
  wrote 34,977, and a second call may write 400 at most.
- How many second looks end at the output limit of 400 tokens is not
  measured. Such a second look leaves the refusal in place, so it cannot add
  a wrong answer, and it cannot recover a question either. Run 3 counts them
  in `secondLookIncomplete`.
- `true-abstention` has no margin. Run 2 reached 26 of 30 with 4 wrong
  answers of the first call, which this change does not touch. In run 2 the
  first call refused 25 abstention questions; each such refusal now gets a
  second call on the widened context, and each answer it gives there can be
  a loss. The guard of the second call and the rule that its answer needs a
  valid note are the protection; they are not measured.
- The losses of run 1 and run 2 in `control` are mostly answers of the first
  call, and they differ between the runs: 2 questions were lost in both, 6
  only in run 1, 3 only in run 2.

The record `scripts/benchmark/longmemeval/gates/K.26.json` was the record of
run 2 until run 3 replaced it; it is in the history of the file.

### Run 3 (protocol `answer-4`)

Run 3 was made on commit `b0927be0e42ed450dfa49f676df9bd2165402ddf`, source
hash `5ada98e372f440b953d7c892beeabb697d4144fdc9a49b2a180f6e697c961215`,
protocol `answer-4`, hash
`4096022eef5474c62d94d68830d8c838c0496c1d38652f0650fa94a64defea19`. Its record
replaced the record of run 2 in
`scripts/benchmark/longmemeval/gates/K.26.json`. The free context check
before it gave the numbers of the table above: 9 of the 11 questions with
every answer turn in the context of the second look, `contextsCut` 0,
`rerank.unanswered` 0. The stop line of the reader input for this run was
4.0 million tokens.

| Measure | Run 3 | Pass |
|---|---|---|
| `false-abstention`, judged right | 10 of 32 | no (at least 12) |
| `true-abstention`, judged right | 25 of 30 | no (at least 26) |
| `control`, judged right | 54 of 60; no question type lost more than 2 | no (at least 57) |
| Net gain | 2 (10 gained, 8 lost) | no (at least 8) |
| `preference`, judged right | 8 of 30 | baseline |
| `multi-session-errors`, judged right | 5 of 28 | reference |
| Questions with a cut context | 0 | yes |
| Errors of the run | 0 | yes |

What the flags and counters of the record say:

- The first call refused 45 of the 155 questions, and each refusal got a
  second look. The second look refused 38 times and answered 7 times. 2
  second looks gave no complete reply (`secondLookIncomplete` 2); both are
  on questions of `false-abstention`, and the refusal stayed.
- On the 24 abstention questions with a second look it refused 23 times and
  answered once; that one answer is a loss in `true-abstention`. On the 21
  questions that have an answer it answered 6 times, 2 of them judged right,
  and refused 15 times.
- Of the 21 questions of `false-abstention` with every answer turn in the
  context of the first call, 8 were judged right, all by the first call, 9
  were refused after a second look, and 4 were answered wrong by the first
  call. Of the 11 other questions 2 were judged right, both by the second
  look; 4 were refused after a second look, 4 were answered wrong by the
  second look, and 1 was answered wrong by the first call.
- The 8 losses: 6 answers of the first call, 1 refusal that the second look
  repeated, and 1 answer of the second look on an abstention question. 5 of
  them were also losses in run 2.
- The 5 wrong results of `true-abstention` are 4 answers of the first call
  and 1 answer of the second look.
- Compared with run 2: `false-abstention` 9 to 10, `true-abstention` 26 to
  25, `control` 56 to 54, net gain 4 to 2, `preference` 6 to 8,
  `multi-session-errors` 3 to 5.
- The reader used 3,533,103 input tokens and 35,816 output tokens, the judge
  46,972 input tokens and 620 output tokens. `readerRetries` 0,
  `rerank.unanswered` 0 of 200 calls.

The record of run 3 is the gate result of the head: its source hash and its
protocol hash are those of the head.
