/**
 * Reader protocols and judge prompts of the LongMemEval harness.
 *
 * A reader protocol is a system prompt, a user prompt and the rule that takes
 * the final answer out of the reply. `v1` is the protocol of the published
 * v1.3.1 runs: its strings are those `run.mjs` held before this module
 * existed, byte for byte. `v2` is `v1` with rule 5 split and one sentence added, so a
 * question that asks for a suggestion is answered from what the user has
 * stated instead of being refused.
 *
 * A reader prompt is built from the question, the question date and the
 * context. A builder gets nothing else: not the type of a question and not
 * its id. The system prompt of a protocol is one string for every question.
 *
 * A set of judge prompts is how an answer is graded. `equivalence` is the
 * judge of the published v1.3.1 runs, byte for byte: one prompt for every
 * type and one for abstention questions. `official` holds the prompts of the official
 * LongMemEval evaluation script, which has one per question type. The judge
 * is the scoring method of the benchmark, so it may depend on the type where
 * the official script does; the reader never does.
 *
 * Every template has a SHA-256 in `TEMPLATE_HASHES`. A result records the
 * hashes of the templates of its run.
 */
import { createHash } from 'crypto';

export const PROTOCOLS = Object.freeze(['v1', 'v2']);
export const JUDGE_PROMPT_SETS = Object.freeze(['equivalence', 'official']);

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------
// Reader protocol derived from the full miss-cause analysis (191 cases):
// quote-evidence-first, date anchoring, enumerate-then-count, prefer the
// newest value on conflict, never fill gaps with world knowledge.
const V1_SYSTEM = `You are a helpful assistant answering questions from retrieved excerpts of your past conversation history with the user. Follow this protocol strictly:
1. EVIDENCE FIRST: before answering, identify and quote (briefly) the exact excerpt sentence(s) that support your answer, including any dates in [brackets].
2. DATES: anchor all time arithmetic to the explicit dates in the excerpts and the current date given below. Compute durations/orderings from those dates only — show the subtraction.
3. COUNTING: for "how many/which all" questions, first enumerate every distinct matching item from the excerpts as a list (no duplicates, only items matching the question's scope), then count the list.
4. UPDATES: if excerpts give conflicting values for the same fact, the value from the LATER date is the current one — answer with the newest value.
5. NO OUTSIDE KNOWLEDGE: never fill gaps with typical/estimated real-world values. If the excerpts do not contain the needed fact, reply exactly: "I do not have that information in my memory."
6. Finish with a line "Answer: <concise final answer>".`;

const READER_USER = 'Current date: {questionDate}\n\nRetrieved history:\n{context}\n\nQuestion: {question}';

// v2 is v1 with its rule 5 replaced by the three lines below, and nothing
// else. The split rule says what to do by what the question asks for, a fact
// or a suggestion; the reader sees that in the question itself. The third
// line is the one added sentence.
const V1_RULE_5 =
  '5. NO OUTSIDE KNOWLEDGE: never fill gaps with typical/estimated real-world values. If the excerpts do not contain the needed fact, reply exactly: "I do not have that information in my memory."';
const V2_RULE_5 = [
  '5a. NO OUTSIDE KNOWLEDGE: never fill gaps with typical/estimated real-world values. If the question asks for a fact (what, when, how many, which) and the excerpts do not contain it, reply exactly: "I do not have that information in my memory."',
  '5b. SUGGESTIONS: if the question asks for a suggestion, a recommendation or advice, answer it. First list the preferences, constraints and circumstances the user has stated in the excerpts, then give an answer that fits them. Reply with the sentence of 5a only if the excerpts hold nothing about the user that bears on the question.',
  "The personal details in the excerpts are the user's own and are to be used; general knowledge may shape a suggestion, but it never replaces a fact about the user.",
];

function withRule5(system, lines) {
  const rules = system.split('\n');
  const at = rules.indexOf(V1_RULE_5);
  if (at < 0) throw new Error('rule 5 of the v1 reader protocol was not found');
  return [...rules.slice(0, at), ...lines, ...rules.slice(at + 1)].join('\n');
}

/** The templates of a reader protocol. `user` has the slots `{questionDate}`, `{context}` and `{question}`. */
export const READER_TEMPLATES = deepFreeze({
  v1: { system: V1_SYSTEM, user: READER_USER },
  v2: { system: withRule5(V1_SYSTEM, V2_RULE_5), user: READER_USER },
});

// The judge sees the concise final line when present (the protocol keeps the
// reasoning above it). The expression is the one of the published v1.3.1 runs:
// it takes the text after the first "Answer:" of a reply.
const FINAL_ANSWER = /Answer:\s*([\s\S]*)$/i;

// ---------------------------------------------------------------------------
// Judge
// ---------------------------------------------------------------------------
/** Where the `official` templates come from. */
export const OFFICIAL_JUDGE_SOURCE = Object.freeze({
  repository: 'xiaowu0162/LongMemEval',
  file: 'src/evaluation/evaluate_qa.py',
  commit: 'd6dc8b50a2d9ac0c99485ea28fa5755c62414c34',
  license: 'MIT',
});

/**
 * `equivalence`: modeled on the official judge, binary correctness, with the
 * abstention variant for `*_abs` questions. Equivalence-aware grading is a
 * DISCLOSED deviation from the official judge: numeric equivalence
 * ("3 months" == "three months ago, on Nov 1"), approximation markers
 * ("approximately 4 months" == "4 months"), and order equivalence for
 * sequence answers. Substantive mismatches still fail. Slots: `{question}`,
 * `{answer}`, `{hypothesis}`.
 *
 * `official`: the format strings of `get_anscheck_prompt` in the file and at
 * the commit of `OFFICIAL_JUDGE_SOURCE` (Copyright (c) 2024 Di Wu, MIT
 * License), unchanged, trailing spaces included. Each has three `{}` slots:
 * the question, the answer of the data set, the response. For a preference
 * question the answer of the data set is a rubric, for an abstention question
 * an explanation. The official script sends a prompt as the only message of
 * the request.
 */
export const JUDGE_TEMPLATES = deepFreeze({
  equivalence: {
    system: 'You are an impartial grader. Reply with exactly "yes" or "no".',
    answer:
      'Question: {question}\n\nCorrect answer: {answer}\n\nResponse: {hypothesis}\n\nDoes the response contain the correct answer? Judge by substance, not wording: numerically equivalent values, the same value with qualifiers like "approximately"/"about", added correct detail (e.g. an exact date alongside the correct duration), and identical orderings count as correct. A different value, missing key information, or a different ordering counts as wrong. Answer yes or no.',
    abstention:
      "The following question is unanswerable from the assistant's memory — the correct behavior is to acknowledge that the information is not available.\n\nQuestion: {question}\n\nResponse: {hypothesis}\n\nDoes the response correctly indicate that the information is not available (rather than fabricating an answer)? Answer yes or no.",
  },
  official: {
    general:
      'I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. \n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.',
    'temporal-reasoning':
      "I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model's response is still correct. \n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.",
    'knowledge-update':
      'I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.\n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.',
    preference:
      "I will give you a question, a rubric for desired personalized response, and a response from a model. Please answer yes if the response satisfies the desired response. Otherwise, answer no. The model does not need to reflect all the points in the rubric. The response is correct as long as it recalls and utilizes the user's personal information correctly.\n\nQuestion: {}\n\nRubric: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.",
    abstention:
      'I will give you an unanswerable question, an explanation, and a response from a model. Please answer yes if the model correctly identifies the question as unanswerable. The model could say that the information is incomplete, or some other information is given but the asked information is not.\n\nQuestion: {}\n\nExplanation: {}\n\nModel Response: {}\n\nDoes the model correctly identify the question as unanswerable? Answer yes or no only.',
  },
});

/** Which `official` template the official script uses for a question type. */
const OFFICIAL_TEMPLATE_OF_TYPE = new Map([
  ['single-session-user', 'general'],
  ['single-session-assistant', 'general'],
  ['multi-session', 'general'],
  ['temporal-reasoning', 'temporal-reasoning'],
  ['knowledge-update', 'knowledge-update'],
  ['single-session-preference', 'preference'],
]);

// ---------------------------------------------------------------------------
// Hashes
// ---------------------------------------------------------------------------
function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function hashesOf(templates) {
  return Object.fromEntries(Object.entries(templates).map(([name, template]) => [name, sha256(template)]));
}

function hashesOfSets(sets) {
  return Object.fromEntries(Object.entries(sets).map(([name, templates]) => [name, hashesOf(templates)]));
}

/** SHA-256 (hex) of the UTF-8 bytes of every template, under the same names as the templates. */
export const TEMPLATE_HASHES = deepFreeze({
  reader: hashesOfSets(READER_TEMPLATES),
  judge: hashesOfSets(JUDGE_TEMPLATES),
});

/** The hashes a result records: the templates of its reader protocol and of its set of judge prompts. */
export function templateHashes(protocol, judgePrompts) {
  assertProtocol(protocol);
  assertJudgePrompts(judgePrompts);
  return { reader: { ...TEMPLATE_HASHES.reader[protocol] }, judge: { ...TEMPLATE_HASHES.judge[judgePrompts] } };
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------
function deepFreeze(value) {
  for (const inner of Object.values(value)) {
    if (inner && typeof inner === 'object') deepFreeze(inner);
  }
  return Object.freeze(value);
}

function assertProtocol(protocol) {
  if (!PROTOCOLS.includes(protocol)) throw new Error(`unknown protocol ${protocol} (expected ${PROTOCOLS.join(' or ')})`);
}

function assertJudgePrompts(judgePrompts) {
  if (!JUDGE_PROMPT_SETS.includes(judgePrompts)) {
    throw new Error(`unknown judge prompts ${judgePrompts} (expected ${JUDGE_PROMPT_SETS.join(' or ')})`);
  }
}

/** Fill the `{name}` slots in one pass. A value is inserted as it is and is not read again. */
function fillNamed(template, values) {
  return template.replace(/\{([A-Za-z]+)\}/g, (slot, name) => (Object.hasOwn(values, name) ? String(values[name]) : slot));
}

/** Fill the `{}` slots in order, as `str.format` of the official script does. */
function fillPositional(template, values) {
  const parts = template.split('{}');
  if (parts.length !== values.length + 1) throw new Error('the template and the values do not match');
  return parts.reduce((text, part, index) => text + part + (index < values.length ? String(values[index]) : ''), '');
}

/**
 * The prompts of one reader call. The input is the question, the question
 * date and the context; any other field is ignored.
 */
export function readerPrompt(protocol, { question, questionDate, context }) {
  assertProtocol(protocol);
  const template = READER_TEMPLATES[protocol];
  return {
    system: template.system,
    user: fillNamed(template.user, { questionDate, context, question }),
  };
}

/**
 * What the judge gets from a reply of the reader: the text after the first
 * "Answer:" line, trimmed, or the whole reply when it has no such line. Both protocols end
 * with the same rule 6 and use the same expression.
 */
export function finalAnswer(protocol, reply) {
  assertProtocol(protocol);
  const match = reply.match(FINAL_ANSWER);
  return match ? match[1].trim() : reply;
}

/**
 * The name of the `official` template for a question, or null when the
 * official script has none for its type. An abstention question gets the
 * abstention template whatever its type, as in the official script.
 */
export function officialJudgeTemplate(questionType, abstention) {
  if (abstention) return 'abstention';
  return OFFICIAL_TEMPLATE_OF_TYPE.get(questionType) ?? null;
}

/**
 * The prompts of one judge call. `system` is null when the request has no
 * system message. `equivalence` does not read `questionType`.
 */
export function judgePrompt(judgePrompts, { question, answer, hypothesis, abstention, questionType }) {
  assertJudgePrompts(judgePrompts);
  if (judgePrompts === 'official') {
    const name = officialJudgeTemplate(questionType, abstention);
    if (name === null) throw new Error(`the official judge has no prompt for the question type ${questionType}`);
    return { system: null, user: fillPositional(JUDGE_TEMPLATES.official[name], [question, answer, hypothesis]) };
  }
  const templates = JUDGE_TEMPLATES.equivalence;
  return {
    system: templates.system,
    user: fillNamed(abstention ? templates.abstention : templates.answer, { question, answer, hypothesis }),
  };
}
