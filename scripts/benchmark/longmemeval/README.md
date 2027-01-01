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

## Profile memory (K.25)

A preference question asks for a suggestion, and the turn in which the user
said what they like is often not near the question in meaning. The profile
extraction of the core turns what the user says about themselves into
memories of their own (tag `profile`), and the search option `profile`
returns those that fit a query as a group next to the ranked page. The
[Profile Memory guide](../../../docs/novacortex-docs/user-guide/profile-memory.md)
describes both. All flags of this section are off by default, and a run
without them is unchanged.

### Flags

| Flag | Effect |
|---|---|
| `--enrich profile` | After the verbatim write of a session, its user turns go through the profile extraction of the core (`IntelligenceService.ingestProfile`), and the statements are stored in the namespace of the question; with `--event-time on` a statement carries the date of its session. Needs `--mode enriched`. The model is the one of `--llm`. |
| `--profile <N>` | Sets the search option `profile` (0 to 20) for every search of the run. The reader gets the profile group as a block in front of the excerpts. Needs `--enrich profile`. |
| `--extract-cache <dir>` | Keeps the reply of every extraction call in `<dir>`, a directory outside the checkout. A later run with the same model, the same instructions and the same user text reads the reply from there and calls no model for it. |
| `--extract-estimate` | Prints the number of extraction calls of the selected questions and their approximate input tokens, split into what `--extract-cache` already holds and what a run would ask the model for. Calls no model, opens no store, needs no key and writes no result file. |
| `--question-set <file> --sets <a,b>` | Runs the union of the named sets of question ids of `<file>` (`{ "sets": { "<name>": { "ids": [...] } } }`). Every record names its sets in `sets`, and the summary holds `perSet`. Cannot be combined with `--subset` or `--categories`. |
| `--record-answers on\|off` | `off` writes a gate record: no answer text, an error as a code (`ingest`, `search`, `reader`, `judge`, `other`) with the message on stderr only, and no value of the environment in the config. Default `on`. |
| `--source-hash` | Prints the hash of the measured files and exits. Needs no other flag. |

What the extraction sends and what it does not: one call per chunk of the
user turns of a session (about 6,000 characters, a turn up to its first 2,000
characters), with the fixed instructions of the core. The assistant turns, the
question, the expected answer, the question type and the question id are not
sent. A statement is stored only when it quotes a user turn of its chunk.
The calls of one question run up to 8 at a time, before the question enters
the store.

The profile block of the reader, when the search returned profile memories:

```
Profile: statements the user made about themselves in earlier sessions, newest first.
[P1] 2023/05/20: The user is vegetarian.
[P2] 2023/04/02: The user cooks for two most evenings.

Excerpts of the history:
[1] ...
```

The block stands in front of the unchanged context of the run. The numbered
excerpts, their order and the coverage fields are those of the same run
without the profile flags: with `--profile`, profile memories are no
candidates of the ranked page. The reader protocol and the judge prompts are
unchanged. With `--enrich profile` and without `--profile`, the statements are
stored and are ordinary candidates of the search.

What a result records, only with these flags: `profileStored` and
`profileInContext` per record and as sums in the summary, `profileDropped`
(statements left out because their evidence was not in a user turn),
`extractionUnusable` (replies that were no JSON of the expected form),
`tokens.extraction` with `calls`, `in` and `out`, and in the config `enrich`,
`profile`, `extraction.model`, `extraction.instructionsHash`, `extractCache`,
`questionSet` (the file name), `sets`, `commit` and `sourceHash`.

Exit 20 before anything is read, sent or stored: `--enrich` with another
value than `profile` or without `--mode enriched`; `--profile` outside 0 to
20 or without `--enrich profile`; `--extract-cache` without a directory,
inside the checkout or without `--enrich profile`; `--extract-estimate`
without `--enrich profile`; `--question-set` without `--sets` and the other
way round, with `--subset` or `--categories`, with a set the file does not
have or an id the data does not have; `--record-answers` with another value
than `on` or `off`; `--answer service` and `--answer-context-chars` (the
answer service is not part of this build).

### Source hash

```bash
npm run build --workspace=packages/core
node scripts/benchmark/longmemeval/run.mjs --source-hash
```

The hash is the SHA-256 over every file under `packages/core/src`, every
`.mjs` file directly in `scripts/benchmark/longmemeval/`, and
`scripts/benchmark/longmemeval/subsets/lane-gates.json` when the checkout has
it. The files are taken in the order of their repository paths; per file the
hash takes the path, a zero byte, the length in bytes, a zero byte and the
bytes. A result with `--enrich`, with question sets or with
`--record-answers off` holds it as `config.sourceHash` next to
`config.commit`. A gate record counts for a head when its `sourceHash` is the
one this command prints on that head. The record file itself, the README and
the tests are not measured, so the commit that adds the record does not change
the hash.

### Gate run

The question sets are those of the lane run of K.24: `preference` (the 30
questions of the type `single-session-preference`) and `control` (60
questions the lane run answered right, 10 per group). The file that holds the
ids is not part of this checkout; [the gate page](../../../docs/benchmarks/longmemeval-gates.md)
says where it comes from. Keep it outside the checkout as `<SETS_FILE>`, so
the source hash of the head stays the one of the commit.

The estimate first. It is free and replaces every number guessed before it:

```bash
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> \
  --mode enriched --enrich profile --llm <EXTRACTION_MODEL> --extract-cache <EXTRACT_CACHE_DIR> \
  --extract-estimate --question-set <SETS_FILE> --sets preference,control
```

Do not start the run when the estimate is above 6 million input tokens for the
calls that are not cached.

The search part without a model call, to see that the flags change no
coverage field (`--embedding local` and `--retrieval-only` need no key):

```bash
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --mode enriched --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --topk 20 --expand 2 --rerank local --event-time on --context-order rank \
  --retrieval-only --question-set <SETS_FILE> --sets preference,control --out <OUT_FILE>
```

The gate run. The search flags, the reader protocol and the judge prompts are
those of the lane configuration below; the reader is the reader of the
harness:

```bash
node scripts/benchmark/longmemeval/run.mjs --data <LME_DATA> --data-dir <TMP_DIR> \
  --mode enriched --enrich profile --llm <EXTRACTION_MODEL> --extract-cache <EXTRACT_CACHE_DIR> \
  --embedding local --model-dir <MODEL_DIR> --embed-cache <CACHE_DIR> \
  --topk 20 --expand 2 --rerank local \
  --protocol v2 --judge-prompts official \
  --event-time on --context-order rank \
  --profile 10 --question-set <SETS_FILE> --sets preference,control \
  --reader <READER> --judge <JUDGE> --record-answers off \
  --out scripts/benchmark/longmemeval/gates/K.25.json
```

A run that stops can be started again with the same `--extract-cache`: the
extraction replies it already has are not asked for again. The summary holds
the token counters of the extraction, the reader and the judge.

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
