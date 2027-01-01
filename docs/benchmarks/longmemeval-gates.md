# LongMemEval: gate of the profile memory (K.25)

K.25 adds profile memories: what a user says about themselves is extracted at
ingest and returned next to a search. Whether that answers more preference
questions is measured on two fixed sets of questions of the lane full run of
K.24 (`scripts/benchmark/longmemeval/results-substrate-lane.json`, documented
in [longmemeval.md](./longmemeval.md)). This page defines the sets, the gate
and how a gate run is recorded, and it holds the result. It changes no
published number.

## Status

**Pending.** No gate run was made for this ticket. The numbers below that are
marked as measured are read from result files that exist; nothing on this page
is a result of the profile memory.

## Question sets

| Set | Rule | Size |
|---|---|---|
| `preference` | question type `single-session-preference` | 30 |
| `control` | judged right in the lane run, no error, not a preference question and in none of the error sets of the wave: the first 10 non-abstention questions of each of the five other question types and the first 10 abstention questions, in the order of the SHA-256 hash of seed 7, the word `control` and the question id | 60 |

The two sets share no question: a gate run has 90 questions.

The ids are in the set file `lane-gates.json` that the tool `subsets.mjs` of
K.26 derives from the records of the lane run. Neither file is on `main`: K.26
is not merged. Both are on the branch `loop/K.26-answer-service` at commit
`1d57de5cf9a48c5cf5f7fc95655974e842b7852d`. The sets were derived again from
the lane result file of `main` with that tool and seed 7: `preference` 30,
`control` 60, 90 different questions in the two, and the output is identical,
byte for byte, to the file of that commit.

To get the set file for a run, outside the checkout:

```bash
git show 1d57de5cf9a48c5cf5f7fc95655974e842b7852d:scripts/benchmark/longmemeval/subsets/lane-gates.json > <SETS_FILE>
```

The file holds ids, counts and rules; it holds no question text and no answer
text.

## Comparison numbers

Read from existing result files, not measured again:

| Set | Lane run of K.24 (`main`) | Run 3 of K.26 (not merged) |
|---|---|---|
| `preference` | 8 of 30 | 8 of 30 |
| `control` | 60 of 60 | 54 of 60 |

The lane run answers with the reader of the harness (reader protocol v2). Run
3 of K.26 answers with the answer service of that ticket; its record is
`scripts/benchmark/longmemeval/gates/K.26.json` at the commit named above.

## The gate

A gate run is the lane configuration of K.24 (`limit` 20, `expandTurns` 2, the
local reranker, event time on, context order rank, local embeddings, reader
protocol v2, the official judge prompts, the reader and the judge of the lane
run) with the profile extraction at ingest (`--enrich profile`) and
`--profile 10`. The command is in the
[README of the harness](../../scripts/benchmark/longmemeval/README.md#gate-run).

Thresholds, as the brief of the ticket sets them:

| Check | Threshold |
|---|---|
| `preference` | at least 20 of 30 judged right, and at least 6 above the baseline |
| `control` | at least 57 of 60 judged right, and no group of 10 loses more than 2 |
| Errors | at most 2 of 90 records with an error |
| Extraction estimate | at most 6 million input tokens for the calls that are not cached; above that the run is not started |
| Token counters of the run | the run is stopped above 7.5 million input tokens or 0.8 million output tokens in total |

### The baseline of the relative threshold

The brief defines "6 above" against the gate record of K.26 on `main`. That
record is not on `main`, and the code of K.26 is not part of this ticket. The
rule is applied like this, and nothing else in the gate is changed:

- The baseline is the lane run of K.24 on `main`: 8 of 30. It is the run with
  the same answer path as a gate run of this ticket, the reader of the
  harness, and it is the only one of the two whose result file is on `main`.
- Run 3 of K.26 gives the same number, 8 of 30, so either baseline puts the
  relative threshold at 14 of 30.
- The absolute threshold, 20 of 30, is above both and decides.

The brief also requires that no context is cut by the context cap of the
answer service. The reader of the harness has no such cap, so that check does
not apply to a run of this ticket.

## Recording a gate run

A gate run is made on the head that is to be judged, with a built core, and is
written with `--record-answers off` to
`scripts/benchmark/longmemeval/gates/K.25.json`. The record holds per question
its id, type, sets, counts and the verdict, no answer text and no error text,
and in `summary.config` the `commit` and the `sourceHash` of the checkout that
made it. The record is added by a commit of its own.

A record counts for a head when `summary.config.sourceHash` equals the output
of this command on that head:

```bash
npm run build --workspace=packages/core
node scripts/benchmark/longmemeval/run.mjs --source-hash
```

The record file is not one of the measured files, so the commit that adds it
does not change the hash. A change of a file under `packages/core/src` or of a
`.mjs` file of the harness does, and a record made before it is stale.

To read the gate numbers from a record:

```bash
node -e "
const r = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
const groups = {};
for (const x of r.records) {
  if (!x.sets.includes('control')) continue;
  const name = x.abstention ? 'abstention' : x.question_type;
  groups[name] ??= { n: 0, correct: 0 };
  groups[name].n += 1;
  if (x.correct) groups[name].correct += 1;
}
console.log(r.summary.perSet, groups, { errors: r.summary.errors }, r.summary.tokens);
" scripts/benchmark/longmemeval/gates/K.25.json
```

## Result

| Check | Threshold | Result |
|---|---|---|
| `preference` | at least 20 of 30 | pending |
| `control` | at least 57 of 60, no group loses more than 2 | pending |
| Errors | at most 2 | pending |
| Extraction estimate | at most 6 million input tokens | pending (needs the data set) |
| Token counters | 7.5 million in, 0.8 million out | pending |
