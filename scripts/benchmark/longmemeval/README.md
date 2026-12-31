# LongMemEval_S — NovaCortex harness

Reproducible [LongMemEval](https://github.com/xiaowu0162/LongMemEval) (ICLR 2025)
evaluation of NovaCortex, using the cleaned dataset
([xiaowu0162/longmemeval-cleaned](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned), MIT).

## Configurations (both fully disclosed)

| Mode | Ingestion | What it measures |
|---|---|---|
| `substrate` | Verbatim, session-decomposed, turn-level, date-prefixed. **No LLM at write time.** | The zero-LLM-tax retrieval substrate: hybrid (dense + BM25 RRF) search over raw history. |
| `intelligence` | Through the intelligence layer: LLM fact extraction + append-only resolution (typed `supersedes`/`contradicts` edges). | The full v1.3 engine, incl. the typed-graph handling of knowledge updates. |

## Methodology / credibility rules

- Dataset: `longmemeval_s_cleaned.json` — 500 human-curated questions, ~40–60
  sessions (~115k tokens) history each, six categories incl. knowledge-update,
  temporal-reasoning and abstention (`*_abs`).
- Reader: `gpt-4o-mini` (fixed, temperature 0). Judge: `gpt-4o` (fixed,
  temperature 0), binary correctness modeled on the official `evaluate_qa.py`
  judge, with the abstention variant for `*_abs` questions.
- Reported per run: overall + per-category accuracy, session-level retrieval
  recall@k, average context tokens per query, search latency p50/p95, and
  reader/judge token usage. Raw per-question records (hypotheses included) are
  persisted next to the summary.
- Each question runs in an isolated namespace of a dedicated SurrealDB
  database that holds the memories and their vectors (hybrid retrieval
  active), and is cleaned up afterwards.
- We do NOT run competitors ourselves. Compare against their self-reported
  numbers with links, or run their official harnesses.

## Run

```bash
# dataset (~264 MB)
curl -L -o longmemeval_s.json \
  https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main/longmemeval_s_cleaned.json

npm run build --workspace=packages/core

# retrieval-substrate configuration (full 500 questions, ≈$5 OpenAI spend)
OPENAI_API_KEY=... node scripts/benchmark/longmemeval/run.mjs \
  --data longmemeval_s.json --mode substrate --concurrency 5

# intelligence configuration
OPENAI_API_KEY=... node scripts/benchmark/longmemeval/run.mjs \
  --data longmemeval_s.json --mode intelligence --llm gpt-4o-mini

# fully local (privacy-path numbers): embeddings/reader/extraction on Ollama,
# judge pinned to a frontier model via its own endpoint for comparability
OPENAI_API_KEY=ollama OPENAI_BASE_URL=http://localhost:11434/v1 \
EMBEDDING_MODEL=nomic-embed-text \
JUDGE_BASE_URL=https://api.openai.com/v1 JUDGE_API_KEY=sk-... \
node scripts/benchmark/longmemeval/run.mjs --data longmemeval_s.json \
  --mode substrate --reader qwen3:8b --judge gpt-4o
```

Flags: `--subset N`, `--categories a,b`, `--topk` (default 10), `--concurrency`
(default 4), `--reader`, `--judge`, `--llm`, `--resolve false`, `--keep`,
`--data-dir`, `--out`, the flags of the retrieval coverage,
`--event-time` and `--context-order`, and `--protocol` and
`--judge-prompts`, all described below.

Storage: with `--data-dir <dir>` the run uses the embedded SurrealDB engine
under `<dir>/db` and needs no server. Without it the run connects to the
SurrealDB server at `SURREALDB_URL` (default `ws://localhost:8000/rpc`).
With the embedded engine one question at a time is in the store (ingest,
search, clean-up); the engine rejects overlapping writes of two questions.
Reader and judge calls still run `--concurrency` at a time.

## Retrieval coverage

`retrievalRecallAtK` counts a question as a hit when one retrieved memory
comes from one evidence session. A question that needs three sessions is a
hit when one of them is found. Coverage measures how much of the evidence is
in what the search returned, ranked hits and neighbour turns together,
because that is what a reader sees. It needs no reader and no judge.

Every record has `coverage.<variant>`, and the summary has
`coverage.<variant>`, for each set of search options of the run. Without
`--variants` there is one variant, `default`.

Per question and variant:

| Field | Meaning |
|---|---|
| `evidenceSessions` | number of `answer_session_ids` of the question |
| `sessionsHit` | how many of them have at least one returned memory (by tag, or by `source.sessionId`) |
| `anySession`, `allSessions` | at least one, or every, evidence session was hit |
| `answerTurns` | number of turns of the evidence sessions that the data set marks with `has_answer` |
| `answerTurnsHit` | how many of them were returned |
| `allAnswerTurns` | every marked turn was returned; `null` when the question has no marked turn |
| `ranked`, `returned` | number of ranked hits, and of ranked hits plus neighbour turns |
| `contextTokensApprox` | characters of the answer context and the question, divided by four |
| `searchMs` | duration of the search of this variant |

A returned memory is matched to a turn by its content: the harness stores a
turn as `[date] role: content`, cut at 2,000 characters, and builds the same
string for the comparison. The ingest carries no extra tag for this. In
intelligence mode the store holds extracted facts and not turns, so the three
answer-turn fields are `null`.

Summary per variant, overall and per question type, for questions that are
not abstention questions: `n`, the shares `anySession`, `allSessions` and
`allAnswerTurns` (fractions between 0 and 1), the mean `answerTurnRecall`
(`answerTurnsHit / answerTurns`), the mean `contextTokensApprox`, and the
search latency p50 and p95. Abstention questions are counted in
`nAbstention`. Questions without a marked turn are not part of the
answer-turn numbers; `nAnswerTurns` is the number of questions that are.

### Flags

| Flag | Effect |
|---|---|
| `--retrieval-only` | Ingest and search only: no reader call, no judge call. The records have no `hypothesis` and no `correct`; the summary has `retrievalOnly: true` and no accuracy. One question at a time is in the store, in question order, so a coverage number does not depend on timing. |
| `--embedding local\|env` | `env` (default): the OpenAI-compatible endpoint of the environment, as before. `local`: the built-in local model of the core (`Xenova/multilingual-e5-small`, 384 dimensions); the environment is not read. |
| `--model-dir <dir>` | Only with `--embedding local`. The model is read from `/opt/models` (the image path) or from `<dir>/models`. When it is in neither place it is downloaded once into `<dir>/models` and checked against its pinned hashes. Without this flag nothing is downloaded, and a missing model is exit 20. |
| `--embed-cache <dir>` | The vector of an ingested turn is read from and written to `<dir>`. The key is the embedding model id and the SHA-256 of the stored turn text; the file holds the vector as 64-bit floats, so a cached vector is the computed one bit for bit. A second run over the same questions embeds the questions only. `<dir>` must be outside the checkout. Runs that run at the same time can share one directory. |
| `--search-opts '<json>'` | A JSON object of search options, merged over the options the harness sends (`limit` from `--topk`, `expandTurns` from `--expand`, `resolveToCurrent` in intelligence mode). A `namespace` in it is ignored. Works with and without `--retrieval-only`. |
| `--variants <file>` | A JSON file that maps a variant name to a JSON object of search options, merged over the options above. Each question is ingested once and searched once per variant. Only with `--retrieval-only`. |

`--retrieval-only` needs `--data` only. It needs `OPENAI_API_KEY` only when
the embeddings come from the environment (`--embedding env`). A wrong flag
value, an unreadable file or malformed JSON is exit 20 (`harness error: ...`),
and the run ingests nothing and writes no output file.

The output file of a retrieval-only run holds ids, types, flags and numbers.
It holds no question text, no answer text and no turn text.

Two limits:

- Do not use `--keep` in a run that is compared with the baseline. With
  `--keep` the turns of earlier questions stay in the store, and what a search
  returns in one namespace depends on what the other namespaces hold: the
  vector index and the text index are table-wide. Measured on 25 questions of
  the gate set with the earlier questions left in the store: the coverage
  fields of 21 questions differ from the baseline. No result came from another
  namespace. A run with a server store and without `--retrieval-only` has
  several questions in the store at a time, as before.
- The key of the embedding cache holds the model id and not the revision of
  the model. After a change of the model behind the same id, use a new
  directory.

### Gate set

The retrieval lane measures every change on one fixed set: 100 questions, half
multi-session and half temporal-reasoning, the same rows on every run.

```
--categories multi-session,temporal-reasoning --subset 100 --seed 7 --mode substrate --embedding local --retrieval-only
```

The variants of the baseline:

```json
{
  "default": {},
  "limit15": { "limit": 15 },
  "limit20": { "limit": 20 },
  "limit20-expand1": { "limit": 20, "expandTurns": 1 }
}
```

`default` is the published configuration (`limit` 10, `expandTurns` 2).

### Compare with the baseline

`coverage-baseline.json` is the result of the gate set for these variants:
the public configuration, the summary and, per question, the id, the type and
the coverage fields.

```bash
# <...> are paths outside the checkout. Nothing here calls a paid API.
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --categories multi-session,temporal-reasoning --subset 100 --seed 7 \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --retrieval-only --variants <VARIANTS_FILE> --out <OUT_FILE>

node scripts/benchmark/longmemeval/coverage.mjs --result <OUT_FILE> \
  --baseline scripts/benchmark/longmemeval/coverage-baseline.json \
  [--variant <name>] [--min-gain <type>:<metric>:<points>]...
```

`coverage.mjs` compares one variant (default `default`). The comparison is
paired: it uses the questions that are in both files and computes the shares
again from their records. It prints the numbers before and after and how many
questions have different coverage fields.

| Exit | Meaning |
|---|---|
| 0 | baseline held and every `--min-gain` reached |
| 10 | regression: a share (`anySession`, `allSessions`, `allAnswerTurns`) of a question type drops by more than 2 points, or the mean context tokens rise by more than 5 percent and no reached `--min-gain` allows it |
| 11 | no regression, but a `--min-gain` was not reached |
| 20 | harness error: missing file, invalid JSON, no summary, no paired question, malformed `--min-gain` |

`--min-gain multi-session:allAnswerTurns:5` demands at least 5 points more for
that share. The type is a question type or `overall`; the metric is
`anySession`, `allSessions`, `allAnswerTurns` or `answerTurnRecall`. The flag
can be given several times.

### Reproduce the baseline

Run the gate set command above twice with the same `--embed-cache` directory
and a fresh `--data-dir` each time. The first run fills the cache: the gate set
has about 49,000 turns, and the local model embeds a few turns per second on
one core, so this takes hours on a small machine. The second run embeds the
100 questions only. The coverage fields of both runs are the same for every
record; `coverage.mjs --result <second> --baseline <first>` prints
`0 with different coverage fields` for each variant.

To fill the cache faster, split the questions of the gate set into several
data files and run one retrieval-only process per file at the same time, all
with the same `--embed-cache` directory and each with its own `--data-dir`.
The cache holds the same vectors either way.

Write the baseline from the result of a full run over the gate set:

```bash
node scripts/benchmark/longmemeval/coverage.mjs --result <OUT_FILE> \
  --write-baseline scripts/benchmark/longmemeval/coverage-baseline.json
```

## Event time and context order

Two options of the harness. Both are off by default, and a run without them
stores the same turns and builds the same context as before.

| Flag | Effect |
|---|---|
| `--event-time on\|off` | `off` (default): the harness sends no source time. The store writes the time of the create into `source.timestamp`, so it equals `createdAt` of the memory, as in every run before this option existed. `on`: the verbatim write of the modes `substrate` and `enriched` stores a turn with `source.timestamp` set to the date of its session, as a client that replays a history would. The content string, the tags and the session id are the same. |
| `--context-order rank\|chronological` | `rank` (default): the reader gets the returned turns in the order of the search, the ranked page first and the neighbour turns after it. `chronological`: the reader gets them as a timeline. Needs `--event-time on`. |

The session dates of the data set have the form `2023/05/20 (Sat) 02:21`. The
weekday is optional. The data set names no time zone; the harness reads a date
as UTC. With `--event-time on`, a session whose date does not parse is stored
without a source time from the harness, as every session is with `off`: the
store writes the time of the create, as it does for every memory without one.

The timeline (`context.mjs`):

- The returned turns are grouped by session. Sessions are ordered by their
  source time, oldest first.
- A session without an event time, and a turn without a session, follow after
  the dated sessions in rank order. A source time that equals the creation
  time of the memory is not an event time: it is what the store writes for a
  memory without one.
- Inside a session the turns are in the order they were stored.
- Each session starts with one header line that holds a running number and
  the session date. Each turn is one numbered block, as in the rank order.
- A turn that is returned twice appears once. No turn is left out and no text
  is cut: the set of turns is the one of the rank order.

```
=== Session 1: 2023/05/20 (Sat) 02:21 ===
[1] [2023/05/20 (Sat) 02:21] user: ...
[2] [2023/05/20 (Sat) 02:21] assistant: ...
=== Session 2: 2023/05/27 (Sat) 18:40 ===
[3] [2023/05/27 (Sat) 18:40] user: ...
```

The context builder gets the returned turns and nothing else. It does not see
the question, its type or which sessions hold the answer.

What a result records:

| Field | Meaning |
|---|---|
| `config.eventTime`, `config.contextOrder`, and the same two in the summary | the values of the two flags, also when they are the defaults |
| `eventTimeMissing` | only with `--event-time on`: number of stored sessions whose date did not parse |
| `eventTimeChecked` | only with `--event-time on`: number of returned turns of sessions with a parsed date |
| `eventTimeMatched` | only with `--event-time on`: how many of them carry the parsed date of their session as `source.timestamp` |
| `contextTokensApprox`, `avgContextTokens` | computed from the context that was built, so the header lines of a timeline are counted |

`eventTimeMatched` equals `eventTimeChecked` when the store keeps the source
time. The three fields are counts; every record has them too. The coverage
fields are computed from the returned turns and are the same for both orders,
`coverage.<variant>.contextTokensApprox` included: it is always the size of
the rank order. With `--variants`, the context and the three counts belong to
the first variant.

Exit 20 before anything is ingested: an unknown value of either flag,
`--context-order chronological` without `--event-time on`, and
`--event-time on` with `--mode intelligence`. That mode stores extracted facts
through the intelligence layer, which sets the source time of a fact itself.

Limits:

- The order of the turns inside a session comes from the creation time of the
  memories, which the harness reads with millisecond precision. Two turns of
  one session that were stored in the same millisecond keep their rank order.
- Whether the timeline helps a reader is not measured here. It needs a run
  with a reader and a judge.

Check on the gate set that nothing is lost, without a reader and a judge:

```bash
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --categories multi-session,temporal-reasoning --subset 100 --seed 7 \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --retrieval-only --event-time on --context-order chronological --out <OUT_FILE>

node scripts/benchmark/longmemeval/coverage.mjs --result <OUT_FILE> \
  --baseline scripts/benchmark/longmemeval/coverage-baseline.json --variant default
```

The comparison prints `0 with different coverage fields`, and the summary of
the run has `eventTimeMatched` equal to `eventTimeChecked`.

## Reader protocol and judge prompts

Two options of the harness. Without them the reader and the judge get the
same requests, byte for byte, as before the options existed.

| Flag | Effect |
|---|---|
| `--protocol v1\|v2` | `v1` (default): the reader protocol of the v1.3.1 runs. `v2`: `v1` with rule 5 split and one sentence added, so that a question that asks for a suggestion is answered from what the user has stated instead of being refused. |
| `--judge-prompts equivalence\|official` | `equivalence` (default): the judge of the v1.3.1 runs, one prompt for every question type and one for abstention questions. `official`: the prompts of the official LongMemEval evaluation script, one per question type. |

The prompts, the rule that takes the final answer out of a reply, and the
hashes of the prompts are in `protocol.mjs`.

### Reader protocols

Rule 5 of `v1` has one case: if the excerpts do not contain the needed fact,
the reader replies with a fixed refusal sentence. A question that asks what to
do or what to choose has no sentence of the history as its answer, so a reader
that follows `v1` refuses it, also when the history holds what the user likes
and needs.

`v2` is `v1` with two changes:

- Rule 5 has two parts. 5a: a question that asks for a fact (what, when, how
  many, which) that the excerpts do not contain gets the refusal sentence, as
  in `v1`. 5b: a question that asks for a suggestion, a recommendation or
  advice is answered. The reader first lists the preferences, constraints and
  circumstances the user has stated in the excerpts, then gives an answer that
  fits them. It refuses only if the excerpts hold nothing about the user that
  bears on the question.
- One added sentence: the personal details in the excerpts are the user's own
  and are to be used; general knowledge may shape a suggestion, but it never
  replaces a fact about the user.

Everything else is the same in both protocols: the other rules line by line,
the user prompt, the reader model, the token limit, and the rule for the final
answer. The extraction takes the text after the first `Answer:` line of a
reply: everything that follows the first `Answer:`, trimmed. A reply without
such a line is taken whole. The judge gets that text and not what the reader
writes above it. A reply that follows rule 6 has one `Answer:` line, its last
line.

The system prompt of a protocol is one string for every question. The reader
gets the question, the question date and the context. It does not get the
type or the id of a question, and no prompt names a question type. Rule 5 of
`v2` is worded by what a question asks for, which the reader sees in the
question itself.

### Judge prompts

`official` holds the five format strings of `get_anscheck_prompt` in
[`src/evaluation/evaluate_qa.py`](https://github.com/xiaowu0162/LongMemEval/blob/d6dc8b50a2d9ac0c99485ea28fa5755c62414c34/src/evaluation/evaluate_qa.py)
of `xiaowu0162/LongMemEval` at commit
`d6dc8b50a2d9ac0c99485ea28fa5755c62414c34` (MIT License), unchanged:

| Question | Prompt of the official script |
|---|---|
| `single-session-user`, `single-session-assistant`, `multi-session` | `general`: yes when the response contains the correct answer or is equivalent to it; a subset of the required information is no |
| `temporal-reasoning` | `general`, and an off-by-one error in a number of days, weeks or months is not penalized |
| `knowledge-update` | yes when the updated answer is the required one, also when the response names earlier information next to it |
| `single-session-preference` | the response is graded against a rubric: the `answer` field of such a question describes the desired personalized response, and the prompt has no "correct answer" line |
| abstention (`*_abs`), whatever the type | yes when the response identifies the question as unanswerable; the `answer` field is passed as the explanation |

The judge depends on the question type because the official script does. It
is the scoring method of the benchmark and not the system under test; the
reader prompt never depends on the type.

What a run with `official` takes from the official script, and what stays
that of the harness:

| | Official script | Harness with `--judge-prompts official` |
|---|---|---|
| Prompt | one per question type, as above | the same string |
| Request | the prompt is the only message | the same: no system message |
| Judge model | `gpt-4o`, pinned to `gpt-4o-2024-08-06` | the model of `--judge` as it is named (default `gpt-4o`), at `JUDGE_BASE_URL` |
| Token limit of the reply | 10 | 4, as with `equivalence` |
| Verdict | yes when the reply contains "yes" | yes when the reply starts with "yes", as with `equivalence` |
| Abstention question | the id contains `_abs` | the id ends with `_abs`; in the data set these are the same 30 questions |
| A question type without a prompt | the script stops | exit 20 before a store is opened and before any request |

The token limit of 4 and the verdict that starts with "yes" are kept for
`official`, so the two sets of judge prompts differ in the prompt only.
Whether a published number with `official` takes the two values of the
official script instead is an open item for K.24.

`equivalence` does not read the question type. Its deviation from the
official judge is disclosed on the
[benchmark page](../../docs/benchmarks/longmemeval.md): numerically
equivalent values, approximation markers and identical orderings count as
correct.

### What a result records

| Field | Meaning |
|---|---|
| `config.protocol`, `config.judgePrompts`, and the same two in the summary | the values of the two flags, also when they are the defaults and also with `--retrieval-only` |
| `templateHashes.reader.system`, `templateHashes.reader.user` | SHA-256 of the system prompt and of the user prompt template of the reader protocol |
| `templateHashes.judge.<name>` | SHA-256 of every template of the set of judge prompts: `system`, `answer` and `abstention` for `equivalence`; `general`, `temporal-reasoning`, `knowledge-update`, `preference` and `abstention` for `official` |

`templateHashes` is in the summary and in `config`. A hash is the SHA-256 of
the UTF-8 bytes of a template as `protocol.mjs` exports it, with its slots
unfilled. The hash of an `official` template is the hash of the format string
in the official file. To print the templates and all hashes:

```bash
node -e "import('./scripts/benchmark/longmemeval/protocol.mjs').then((m) => console.log(m.READER_TEMPLATES, m.JUDGE_TEMPLATES, m.TEMPLATE_HASHES))"
```

The result files of the published runs were written before these fields
existed and do not hold them. `v1` and `equivalence` are the reader protocol
and the judge of the three v1.3.1 runs: `results-substrate-v131-gpt4o.json`
(the headline), `results-substrate-v131-gpt5mini.json` and
`results-substrate-local-qwen8b.json`. The two older files,
`results-substrate-run1.json` and
`results-intelligence-knowledge-update.json`, were committed before this
reader protocol and this judge wording entered `run.mjs`. The harness of
that time had a shorter reader prompt and a stricter judge wording. Those
two prompts are in the history of `run.mjs` and are not an option of the
harness.

Exit 20 before anything is read or ingested: an unknown value of either flag.

Limits:

- Whether `v2` answers more preference questions correctly, and whether it
  keeps refusing what has to be refused, is not measured: `na (key not
  available in builder env)`. It needs a run with a reader and a judge; the
  [benchmark page](../../docs/benchmarks/longmemeval.md#reader-protocol-and-judge-prompts)
  has the thresholds and the planned run.
- A number measured with `v2` or with `official` is a number of another
  method. It is not comparable with the published numbers unless the protocol
  and the judge prompts are named next to it.

Check on the gate set that the flags change nothing in a run without a
reader:

```bash
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --categories multi-session,temporal-reasoning --subset 100 --seed 7 \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --retrieval-only --protocol v2 --out <OUT_FILE>

node scripts/benchmark/longmemeval/coverage.mjs --result <OUT_FILE> \
  --baseline scripts/benchmark/longmemeval/coverage-baseline.json --variant default
```

The comparison prints `0 with different coverage fields`.

## Answer service, question sets and gate records (K.26)

The answer service of the core (`packages/core/src/services/answer/`) can take
the place of the reader prompt of the harness. The model writes down passages
of the context before it answers, the service checks them, and every refusal
gets one second look: a wider search and one more call on the whole context.
All flags of this section are off by
default: a run without them sends the same requests and writes the same file
as before.

| Flag | Effect |
|---|---|
| `--answer harness\|service` | `harness` (default): the reader prompt of `--protocol`. `service`: the answer comes from the answer service, with the reader model (`--reader`) behind its model port and the search options of the first variant. The results that the service returns fill the coverage fields. The namespace is cleaned after the answer. With `--protocol` or `--context-order chronological` the run ends with exit 20. A search option that the service does not pass on, or a `limit` above 50, is exit 20 as well. |
| `--answer-notes on\|off` | `on` (default), or the plain call of the service: one call, no note check, no second look. Read only with `--answer service`. |
| `--answer-context-chars <n>` | The context cap of the service in characters, clamped to 2,000 to 200,000. Default: the default of the service, 60,000. Needs `--answer service`; otherwise exit 20. |
| `--question-set <file>` and `--sets <a,b>` | The questions are the union of the named sets of the file, each question once. With `--subset` or `--categories` the run ends with exit 20. A set name that the file does not have, or an id that the data file does not hold, is exit 20. Works with and without `--answer service`. |
| `--record-answers on\|off` | `off` writes a gate record, a file that may be committed (see below). Default `on`. |
| `--source-hash` | Prints the source hash of the checkout (see below) and ends with exit 0. No run, no model call, no data set, no key. |

With `--answer service` a record gets `abstained`, `grounded`, `notesValid`,
`notesDropped`, `secondLook`, `secondLookIncomplete`, `calls`,
`contextChars` and `entriesLeftOut`, and with `--question-set` also `sets`: the names of all sets of the file that
hold the question, in the order of the file. `grounded` is true when the
result holds at least one valid note, also for an abstention that stands after
the second look. `secondLookIncomplete` is true when the second look ran and
gave no complete reply: no reply, a reply without an `ANSWER:` line, or a
reply that was cut off at its output limit of 400 tokens. The refusal of the
first call is then the result. The reader of the harness takes a reply as cut
off when the endpoint says so in its finish reason (`length` or
`max_tokens`), or when the reply has as many output tokens as the limit
allows. A record of a question where the second look ran also gets
`secondLookContextChars`, `secondLookEntriesLeftOut` and the coverage fields
of its context under `coverage.secondLook`; `contextChars`, `entriesLeftOut`
and `coverage.default` stay those of the first call. The summary gets
`answerService` with the totals, among them `secondLookIncomplete` (the
number of second looks without a complete reply), `secondLookContexts` (the number
of records with these fields), `secondLookContextChars` and
`secondLookEntriesLeftOut`, and `contextsCut`, the number of questions with at
least one entry left out of the context of the first call or of the second
look. `coverage.secondLook` in the summary covers the questions that have the
fields. With `--question-set` the summary gets the accuracy per
named set under `perSet`; a question with an error counts as wrong there. The
public configuration names `answer`, `answerNotes`, `answerContextChars` (the
cap in use), `answerProtocol` (version and hash of the protocol texts),
`commit` and `sourceHash`. It has no `protocol`, and `templateHashes` holds the
judge templates only: no reader template of the harness is used. The token
counters of the reader include the second look.

The service gets the question text, the question date as the current date,
the namespace and the options. It never gets the id or the type of a question.
A call of the reader model that fails is an error of the question; the service
does not repeat a call, the harness repeats one after a rate limit or a server
error as for every model call. A call of the service that gets an empty reply
is sent once more by the harness; the service sees one call. Two empty replies
in a row are an error of the question. The summary counts the calls that were
sent once more as `readerRetries`; their tokens are in the reader counter.

`--answer service --retrieval-only` makes no model call. Per question the
harness builds the context of the service and records the coverage fields,
`contextChars` and `entriesLeftOut`. It also builds, for every question, the
context that a second look would read, and records `coverage.secondLook`,
`secondLookContextChars` and `secondLookEntriesLeftOut`. This is the free
check before a gate run: `contextsCut` must be 0, and
`coverage.secondLook` says for how many questions every answer turn is in the
context of the second look. Which questions get a second look is decided by
the reader in a scored run; the free check builds its context for all of them.
With `--answer service` a variant of `--variants` may not have the name
`secondLook`; the run ends with exit 20.

### Question sets

`subsets.mjs` derives the question sets of the answer wave from a result file:

```bash
node scripts/benchmark/longmemeval/subsets.mjs \
  --result scripts/benchmark/longmemeval/results-substrate-lane.json --seed 7 \
  --out scripts/benchmark/longmemeval/subsets/lane-gates.json
```

Exit 0, or 20 for an input that cannot be read. The same input gives the same
file, byte for byte. The tool prints each count next to the expected one. The
file holds the schema version, the name and the SHA-256 of the result file,
the seed, the rules as text, the ids of each set in sorted order, the counts,
and for `false-abstention` and `multi-session-errors` the ids for which every
answer turn was in the context of the run. It holds no question text and no
answer text. The rules and the sizes are in
`docs/benchmarks/longmemeval-gates.md`.

### Gate records

A gate record is the output of a run with `--record-answers off`. It holds no
text of the data set, of a model or of the environment:

- The records have no `hypothesis`. A string is only the value of
  `question_id`, `question_type`, `retrievalMode` and `error`, and an element
  of `sets`.
- The `error` of a question is one of the codes `ingest`, `search`, `reader`,
  `judge` and `other`. The message of the error goes to the standard error
  stream and not into the file.
- The public configuration and the summary leave out `surrealUrl` and
  `surrealUser`, `llmModel` unless `--llm` was passed, and a model name that
  the harness read from the environment (`RERANK_MODEL`, the embedding model
  of `--embedding env`).

Gate records are committed under `scripts/benchmark/longmemeval/gates/`, one
file per ticket. `tests/benchmark/lme-gate-records.test.ts` checks every file
in that directory.

### Source hash

The source hash says which code and which question sets a record was measured
on. It is a SHA-256 over the measured files:

- every file under `packages/core/src/`, on all levels;
- the `.mjs` files that are direct children of
  `scripts/benchmark/longmemeval/`. The directory is not read recursively: a
  `.mjs` file in a directory below it is not measured;
- `scripts/benchmark/longmemeval/subsets/lane-gates.json`.

The files are taken in the order of their paths relative to the repository,
with `/` as the separator, sorted as strings. For each file the hash takes the
path, a zero byte, the length of the file in bytes as a decimal number, a zero
byte, and the bytes of the file as they are on disk. The hash is the same
after a rebase that changes no measured file. `sourceHash()` is exported by
`run.mjs`.

A gate record is valid for a head when this command on that head prints the
`sourceHash` of the record:

```bash
node scripts/benchmark/longmemeval/run.mjs --source-hash
```

### Gate run

The harness runs against `packages/core/dist`, so every block starts with the
build of the core. The search flags are those of the lane configuration below.

The free context check, before any paid call (`contextsCut` must be 0):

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

The gate run, which calls the reader and the judge:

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

## Lane configuration (K.24)

The lane full run uses `limit` 20, `expandTurns` 2, the local English reranker, reader protocol v2, the official judge prompts, event time on and context order rank. Embeddings are the local model.

```bash
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --mode substrate --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --topk 20 --expand 2 --rerank local \
  --protocol v2 --judge-prompts official \
  --event-time on --context-order rank \
  --reader <READER> --judge <JUDGE> \
  --out results-substrate-lane.json
```

The free coverage run over all 500 questions uses `--retrieval-only` and a variants file with `default`, `limit15`, `limit20`, `rerank10`, `rerank15` and `rerank20`. The three rerank variants set `rerank` true, and the other three set `rerank` false, with `--rerank local`.
