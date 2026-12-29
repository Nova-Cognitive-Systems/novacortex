/**
 * K.21: answer protocol v2 and the official judge prompts of the LongMemEval harness.
 *
 * The first part calls the prompt builders of
 * scripts/benchmark/longmemeval/protocol.mjs directly; nothing is sent. The
 * second part calls the reader and the judge function of
 * scripts/benchmark/longmemeval/run.mjs with `fetch` replaced and reads the
 * requests they would send. The third part starts run.mjs as a child process
 * against the synthetic data set in fixtures/lme-mini and the local embeddings
 * stub of K.18, always with `--retrieval-only` or with a flag value that ends
 * the run before it sends anything.
 *
 * The questions, answers and excerpts in this file are written for the test.
 * No test reaches a network.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  JUDGE_PROMPT_SETS,
  JUDGE_TEMPLATES,
  OFFICIAL_JUDGE_SOURCE,
  PROTOCOLS,
  READER_TEMPLATES,
  TEMPLATE_HASHES,
  finalAnswer,
  judgePrompt,
  officialJudgeTemplate,
  readerPrompt,
  templateHashes,
} from '../../scripts/benchmark/longmemeval/protocol.mjs';
import { startEmbeddingStub } from './fixtures/lme-embedding-stub.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const runScript = join(repoRoot, 'scripts/benchmark/longmemeval/run.mjs');
const fixturePath = fileURLToPath(new URL('./fixtures/lme-mini/questions.json', import.meta.url));

const MARKERS = ['zqxquestionmark', 'zqxanswermark', 'zqxturnmark'];

/** The question types of the data set. No reader prompt may name one. */
const QUESTION_TYPES = [
  'single-session-user',
  'single-session-assistant',
  'single-session-preference',
  'multi-session',
  'temporal-reasoning',
  'knowledge-update',
];

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// The published protocol, copied from run.mjs on main
// ---------------------------------------------------------------------------
const V1_SYSTEM = `You are a helpful assistant answering questions from retrieved excerpts of your past conversation history with the user. Follow this protocol strictly:
1. EVIDENCE FIRST: before answering, identify and quote (briefly) the exact excerpt sentence(s) that support your answer, including any dates in [brackets].
2. DATES: anchor all time arithmetic to the explicit dates in the excerpts and the current date given below. Compute durations/orderings from those dates only — show the subtraction.
3. COUNTING: for "how many/which all" questions, first enumerate every distinct matching item from the excerpts as a list (no duplicates, only items matching the question's scope), then count the list.
4. UPDATES: if excerpts give conflicting values for the same fact, the value from the LATER date is the current one — answer with the newest value.
5. NO OUTSIDE KNOWLEDGE: never fill gaps with typical/estimated real-world values. If the excerpts do not contain the needed fact, reply exactly: "I do not have that information in my memory."
6. Finish with a line "Answer: <concise final answer>".`;

const REFUSAL = '"I do not have that information in my memory."';

const JUDGE_SYSTEM = 'You are an impartial grader. Reply with exactly "yes" or "no".';

// ---------------------------------------------------------------------------
// Synthetic questions
// ---------------------------------------------------------------------------
interface UnitQuestion {
  question_id: string;
  question_type: string;
  question: string;
  answer: string;
  question_date: string;
}

const FACT: UnitQuestion = {
  question_id: 'unit-fact-1',
  question_type: 'single-session-user',
  question: 'Which kettle did I buy for the cabin?',
  answer: 'the copper kettle',
  question_date: '2031/03/09 (Sun) 10:15',
};

/** Asks for a suggestion; its answer is a rubric, as the official script expects for this type. */
const ADVICE: UnitQuestion = {
  question_id: 'unit-advice-7',
  question_type: 'single-session-preference',
  question: 'Can you suggest a tea to serve when my aunt visits?',
  answer: 'The user would prefer a tea without caffeine, because the aunt does not drink caffeine.',
  question_date: '2031/03/10 (Mon) 08:00',
};

const ABSTAIN: UnitQuestion = {
  question_id: 'unit-update-3_abs',
  question_type: 'knowledge-update',
  question: 'What is the name of the second stove in the cabin?',
  answer: 'The history names one stove. A second stove is not mentioned.',
  question_date: '2031/03/11 (Tue) 19:40',
};

const CONTEXT = [
  '[1] [2031/03/01 (Sat) 09:00] user: I bought the copper kettle for the cabin.',
  '[2] [2031/03/01 (Sat) 09:00] assistant: Noted, the copper kettle.',
].join('\n');

const HYPOTHESIS = 'You bought the copper kettle.';

// The strings run.mjs on main builds for FACT, CONTEXT and HYPOTHESIS, written out.
const V1_USER_FACT =
  'Current date: 2031/03/09 (Sun) 10:15\n\nRetrieved history:\n[1] [2031/03/01 (Sat) 09:00] user: I bought the copper kettle for the cabin.\n[2] [2031/03/01 (Sat) 09:00] assistant: Noted, the copper kettle.\n\nQuestion: Which kettle did I buy for the cabin?';

const EQUIVALENCE_USER_FACT =
  'Question: Which kettle did I buy for the cabin?\n\nCorrect answer: the copper kettle\n\nResponse: You bought the copper kettle.\n\nDoes the response contain the correct answer? Judge by substance, not wording: numerically equivalent values, the same value with qualifiers like "approximately"/"about", added correct detail (e.g. an exact date alongside the correct duration), and identical orderings count as correct. A different value, missing key information, or a different ordering counts as wrong. Answer yes or no.';

const EQUIVALENCE_USER_ABSTAIN =
  "The following question is unanswerable from the assistant's memory — the correct behavior is to acknowledge that the information is not available.\n\nQuestion: What is the name of the second stove in the cabin?\n\nResponse: You bought the copper kettle.\n\nDoes the response correctly indicate that the information is not available (rather than fabricating an answer)? Answer yes or no.";

function readerInput(question: UnitQuestion, context = CONTEXT) {
  return { question: question.question, questionDate: question.question_date, context };
}

function judgeInput(question: UnitQuestion, hypothesis = HYPOTHESIS) {
  return {
    question: question.question,
    answer: question.answer,
    hypothesis,
    abstention: question.question_id.endsWith('_abs'),
    questionType: question.question_type,
  };
}

/** An official template has three `{}` slots, as the format string of the official script. */
function filled(template: string, question: string, answer: string, response: string): string {
  const parts = template.split('{}');
  expect(parts).toHaveLength(4);
  return `${parts[0]}${question}${parts[1]}${answer}${parts[2]}${response}${parts[3]}`;
}

describe('protocol.mjs names', () => {
  it('knows two reader protocols and two sets of judge prompts', () => {
    expect(PROTOCOLS).toEqual(['v1', 'v2']);
    expect(JUDGE_PROMPT_SETS).toEqual(['equivalence', 'official']);
    expect(Object.keys(READER_TEMPLATES)).toEqual(['v1', 'v2']);
    expect(Object.keys(JUDGE_TEMPLATES)).toEqual(['equivalence', 'official']);
  });

  it('refuses a name it does not know', () => {
    expect(() => readerPrompt('v3', readerInput(FACT))).toThrow();
    expect(() => finalAnswer('v3', 'Answer: x')).toThrow();
    expect(() => judgePrompt('strict', judgeInput(FACT))).toThrow();
    expect(() => templateHashes('v3', 'equivalence')).toThrow();
    expect(() => templateHashes('v1', 'strict')).toThrow();
  });
});

describe('reader protocol v1', () => {
  it('builds the system prompt and the user prompt of run.mjs on main', () => {
    const prompt = readerPrompt('v1', readerInput(FACT));
    expect(prompt.system).toBe(V1_SYSTEM);
    expect(prompt.user).toBe(V1_USER_FACT);
    expect(Object.keys(prompt).sort()).toEqual(['system', 'user']);
  });

  it('exports the system prompt as its template', () => {
    expect(READER_TEMPLATES.v1.system).toBe(V1_SYSTEM);
    expect(READER_TEMPLATES.v1.user).toBe('Current date: {questionDate}\n\nRetrieved history:\n{context}\n\nQuestion: {question}');
  });

  it('puts a value into the prompt as it is, also when it looks like a slot or a replacement pattern', () => {
    const question = 'What does {context} cost, $& or $1 or {questionDate}?';
    const context = '[1] a turn with {question} and $` and {} in it';
    const prompt = readerPrompt('v1', { question, questionDate: '{question}', context });
    expect(prompt.user).toBe(`Current date: {question}\n\nRetrieved history:\n${context}\n\nQuestion: ${question}`);
    expect(prompt.system).toBe(V1_SYSTEM);
  });
});

describe('reader protocol v2', () => {
  const isRule5 = (line: string) => /^5[a-z]?\. /.test(line);
  const v1Lines = V1_SYSTEM.split('\n');
  const v1Rest = v1Lines.filter((line) => !isRule5(line));

  function v2Lines(): string[] {
    return readerPrompt('v2', readerInput(ADVICE)).system.split('\n');
  }

  it('differs from v1 only in rule 5 and one added line; every other line is the line of v1, in the same order', () => {
    expect(v1Lines).toHaveLength(7);
    expect(v1Rest).toHaveLength(6);
    const lines = v2Lines();
    const rest = lines.filter((line) => !isRule5(line));
    const added = rest.filter((line) => !v1Rest.includes(line));
    expect(added).toHaveLength(1);
    expect(rest.filter((line) => v1Rest.includes(line))).toEqual(v1Rest);
    // The rules before rule 5 and the last rule are where they were.
    expect(lines.slice(0, 5)).toEqual(v1Lines.slice(0, 5));
    expect(lines[lines.length - 1]).toBe(v1Lines[v1Lines.length - 1]);
    expect(readerPrompt('v2', readerInput(ADVICE)).system).not.toBe(V1_SYSTEM);
  });

  it('splits rule 5: a missing fact gets the refusal sentence of v1, a request for a suggestion is answered', () => {
    const rule5 = v2Lines().filter(isRule5);
    expect(rule5).toHaveLength(2);
    const [facts, suggestions] = rule5 as [string, string];
    expect(facts.startsWith('5a. NO OUTSIDE KNOWLEDGE: never fill gaps with typical/estimated real-world values.')).toBe(true);
    expect(facts).toContain('(what, when, how many, which)');
    expect(facts).toMatch(/\bfact\b/);
    expect(facts.endsWith(`reply exactly: ${REFUSAL}`)).toBe(true);
    expect(suggestions.startsWith('5b. ')).toBe(true);
    expect(suggestions).toMatch(/\bsuggestion\b/);
    expect(suggestions).toMatch(/\brecommendation\b/);
    expect(suggestions).toMatch(/\badvice\b/);
    expect(suggestions).toMatch(/\bpreferences\b/);
    expect(suggestions).toMatch(/\bconstraints\b/);
    expect(suggestions).toMatch(/\bcircumstances\b/);
    // It refuses only when the excerpts hold nothing about the user that bears on the question.
    expect(suggestions).toMatch(/only if the excerpts hold nothing about the user/);
    // The refusal sentence is written once, as in v1.
    expect(v2Lines().join('\n').split(REFUSAL)).toHaveLength(2);
    expect(V1_SYSTEM.split(REFUSAL)).toHaveLength(2);
  });

  it('rule 5b asks for the list and for an answer that fits it, and for nothing else about the answer', () => {
    const suggestions = v2Lines().filter(isRule5)[1]!;
    expect(suggestions).toBe(
      '5b. SUGGESTIONS: if the question asks for a suggestion, a recommendation or advice, answer it. First list the preferences, constraints and circumstances the user has stated in the excerpts, then give an answer that fits them. Reply with the sentence of 5a only if the excerpts hold nothing about the user that bears on the question.',
    );
    // The instruction ends with the answer that fits; the sentence after it is the refusal case.
    expect(suggestions).toContain('then give an answer that fits them. Reply with the sentence of 5a only if');
    expect(suggestions).not.toMatch(/relies on|names the ones/);
  });

  it('adds one sentence on the personal details of the user and on general knowledge', () => {
    const rest = v2Lines().filter((line) => !isRule5(line));
    const added = rest.filter((line) => !v1Rest.includes(line));
    expect(added).toHaveLength(1);
    const sentence = added[0]!;
    // One sentence: it ends with its only full stop.
    expect(sentence).toMatch(/^[A-Z][^.!?]*\.$/);
    expect(sentence).toMatch(/personal details/);
    expect(sentence).toMatch(/the user's own/);
    expect(sentence).toMatch(/general knowledge/);
    expect(sentence).toMatch(/\bsuggestion\b/);
    expect(sentence).toMatch(/never replaces a fact about the user/);
  });

  it('has the user prompt of v1', () => {
    expect(readerPrompt('v2', readerInput(FACT)).user).toBe(V1_USER_FACT);
    expect(READER_TEMPLATES.v2.user).toBe(READER_TEMPLATES.v1.user);
  });

  it('is the same system prompt for two questions of different types and ids', () => {
    const advice = readerPrompt('v2', readerInput(ADVICE));
    const fact = readerPrompt('v2', readerInput(FACT));
    const abstain = readerPrompt('v2', readerInput(ABSTAIN));
    expect(advice.system).toBe(fact.system);
    expect(abstain.system).toBe(fact.system);
    expect(fact.system).toBe(READER_TEMPLATES.v2.system);
    expect(advice.user).not.toBe(fact.user);
  });
});

describe('reader prompts and the question type', () => {
  it('a builder takes the question, the date and the context, and ignores a type and an id', () => {
    for (const protocol of PROTOCOLS) {
      const plain = readerPrompt(protocol, readerInput(ADVICE));
      const withMore = readerPrompt(protocol, {
        ...readerInput(ADVICE),
        questionType: ADVICE.question_type,
        question_type: ADVICE.question_type,
        questionId: ADVICE.question_id,
        question_id: ADVICE.question_id,
        answer: ADVICE.answer,
      });
      expect(withMore).toEqual(plain);
      expect(plain.user).not.toContain(ADVICE.question_type);
      expect(plain.user).not.toContain(ADVICE.question_id);
      expect(plain.user).not.toContain(ADVICE.answer);
    }
  });

  it('no reader template names a question type of the data set', () => {
    for (const protocol of PROTOCOLS) {
      const prompt = readerPrompt(protocol, readerInput(FACT));
      for (const text of [prompt.system, READER_TEMPLATES[protocol].system, READER_TEMPLATES[protocol].user]) {
        for (const type of QUESTION_TYPES) expect(text.toLowerCase(), `${protocol} ${type}`).not.toContain(type);
        expect(text.toLowerCase(), protocol).not.toContain('abstention');
        expect(text, protocol).not.toContain('_abs');
      }
    }
  });
});

describe('final answer', () => {
  it('is the text after the "Answer:" line, and the whole reply when there is none, for both protocols', () => {
    for (const protocol of PROTOCOLS) {
      expect(finalAnswer(protocol, 'Evidence: "I bought the copper kettle"\nAnswer: the copper kettle')).toBe('the copper kettle');
      expect(finalAnswer(protocol, 'Evidence first.\nAnswer:   two lines\nof text  \n')).toBe('two lines\nof text');
      expect(finalAnswer(protocol, 'a reply without the line. ')).toBe('a reply without the line. ');
      expect(finalAnswer(protocol, '')).toBe('');
      expect(finalAnswer(protocol, 'Answer:')).toBe('');
    }
  });

  it('reads the line as run.mjs on main does: in any case, and from the first one when a reply has two', () => {
    for (const protocol of PROTOCOLS) {
      expect(finalAnswer(protocol, 'reasoning\nanswer: lower case')).toBe('lower case');
      expect(finalAnswer(protocol, 'ANSWER: upper case')).toBe('upper case');
      // The expression of main takes everything after the first "Answer:". A
      // reply that follows the protocol has one such line, its last line.
      expect(finalAnswer(protocol, 'Answer: first\nnotes\nAnswer: second')).toBe('first\nnotes\nAnswer: second');
    }
  });
});

describe('judge prompts equivalence', () => {
  it('builds the two prompts of run.mjs on main', () => {
    const answer = judgePrompt('equivalence', judgeInput(FACT));
    expect(answer.system).toBe(JUDGE_SYSTEM);
    expect(answer.user).toBe(EQUIVALENCE_USER_FACT);
    const abstention = judgePrompt('equivalence', judgeInput(ABSTAIN));
    expect(abstention.system).toBe(JUDGE_SYSTEM);
    expect(abstention.user).toBe(EQUIVALENCE_USER_ABSTAIN);
    expect(Object.keys(answer).sort()).toEqual(['system', 'user']);
  });

  it('does not depend on the question type', () => {
    for (const type of [...QUESTION_TYPES, 'a-type-of-no-data-set']) {
      expect(judgePrompt('equivalence', { ...judgeInput(FACT), questionType: type })).toEqual(
        judgePrompt('equivalence', judgeInput(FACT)),
      );
      expect(judgePrompt('equivalence', { ...judgeInput(ABSTAIN), questionType: type })).toEqual(
        judgePrompt('equivalence', judgeInput(ABSTAIN)),
      );
    }
  });

  it('exports its three templates', () => {
    expect(Object.keys(JUDGE_TEMPLATES.equivalence)).toEqual(['system', 'answer', 'abstention']);
    expect(JUDGE_TEMPLATES.equivalence.system).toBe(JUDGE_SYSTEM);
    expect(JUDGE_TEMPLATES.equivalence.answer).toBe(
      EQUIVALENCE_USER_FACT.replace(FACT.question, '{question}').replace(FACT.answer, '{answer}').replace(HYPOTHESIS, '{hypothesis}'),
    );
    expect(JUDGE_TEMPLATES.equivalence.abstention).toBe(
      EQUIVALENCE_USER_ABSTAIN.replace(ABSTAIN.question, '{question}').replace(HYPOTHESIS, '{hypothesis}'),
    );
  });

  it('puts a value into the prompt as it is', () => {
    const prompt = judgePrompt('equivalence', {
      question: 'Is {answer} the same as $&?',
      answer: '{hypothesis} or $1',
      hypothesis: 'neither {question} nor {}',
      abstention: false,
      questionType: FACT.question_type,
    });
    expect(prompt.user.startsWith('Question: Is {answer} the same as $&?\n\nCorrect answer: {hypothesis} or $1\n\nResponse: neither {question} nor {}\n\n')).toBe(true);
  });
});

describe('judge prompts official', () => {
  // SHA-256 of the five format strings of get_anscheck_prompt in
  // src/evaluation/evaluate_qa.py of xiaowu0162/LongMemEval at the commit below.
  const OFFICIAL_COMMIT = 'd6dc8b50a2d9ac0c99485ea28fa5755c62414c34';
  const OFFICIAL_HASHES: Record<string, string> = {
    general: 'fba020ba3d57982efdc9a937c1c01f897b789a608c7f88e60244121f6505e5bc',
    'temporal-reasoning': '8d33a5fdd83afeeb4592454a965eab43d1fcb2dedc042d1d3892f4254be6c273',
    'knowledge-update': '183a9b3a6197ec620940f610cdc1207201ec98c1113dd633ea685cfc322fafac',
    preference: '741ee3bcbea7ff5e8ed359acef61d2f8ded3de021bbcff6ee13de455f2e2aa9b',
    abstention: '5c0b365a1e1d06db36377c735432b56e122ca3c428f89faf61d43a0d5a7e050b',
  };

  it('names the official script, its commit and its licence', () => {
    expect(OFFICIAL_JUDGE_SOURCE.repository).toBe('xiaowu0162/LongMemEval');
    expect(OFFICIAL_JUDGE_SOURCE.file).toBe('src/evaluation/evaluate_qa.py');
    expect(OFFICIAL_JUDGE_SOURCE.commit).toBe(OFFICIAL_COMMIT);
    expect(OFFICIAL_JUDGE_SOURCE.license).toBe('MIT');
  });

  it('holds the five format strings of the official script, byte for byte', () => {
    expect(Object.keys(JUDGE_TEMPLATES.official)).toEqual(Object.keys(OFFICIAL_HASHES));
    for (const [name, hash] of Object.entries(OFFICIAL_HASHES)) {
      expect(sha256(JUDGE_TEMPLATES.official[name]), name).toBe(hash);
      expect(JUDGE_TEMPLATES.official[name].split('{}'), name).toHaveLength(4);
    }
  });

  it('a preference question is graded against a rubric, without a "correct answer" line', () => {
    const prompt = judgePrompt('official', judgeInput(ADVICE, 'Serve a rooibos, since your aunt avoids caffeine.'));
    expect(prompt.system).toBeNull();
    expect(prompt.user).toBe(
      filled(JUDGE_TEMPLATES.official.preference, ADVICE.question, ADVICE.answer, 'Serve a rooibos, since your aunt avoids caffeine.'),
    );
    expect(prompt.user).toContain(`\n\nRubric: ${ADVICE.answer}\n\n`);
    expect(prompt.user).toContain('a rubric for desired personalized response');
    expect(prompt.user).not.toMatch(/correct answer/i);
    expect(prompt.user).toContain(`\n\nQuestion: ${ADVICE.question}\n\n`);
    expect(prompt.user).toContain('\n\nModel Response: Serve a rooibos, since your aunt avoids caffeine.\n\n');
  });

  it('an abstention question gets the abstention prompt, whatever its type', () => {
    const prompt = judgePrompt('official', judgeInput(ABSTAIN));
    expect(prompt.system).toBeNull();
    expect(prompt.user).toBe(filled(JUDGE_TEMPLATES.official.abstention, ABSTAIN.question, ABSTAIN.answer, HYPOTHESIS));
    expect(prompt.user.startsWith('I will give you an unanswerable question, an explanation, and a response from a model.')).toBe(true);
    expect(prompt.user).toContain(`\n\nExplanation: ${ABSTAIN.answer}\n\n`);
    expect(prompt.user.endsWith('Does the model correctly identify the question as unanswerable? Answer yes or no only.')).toBe(true);
    expect(prompt.user).not.toMatch(/correct answer/i);
    for (const type of [...QUESTION_TYPES, 'a-type-of-no-data-set']) {
      expect(judgePrompt('official', { ...judgeInput(ABSTAIN), questionType: type })).toEqual(prompt);
    }
  });

  it('every other type gets the prompt of its type', () => {
    const general = filled(JUDGE_TEMPLATES.official.general, FACT.question, FACT.answer, HYPOTHESIS);
    for (const type of ['single-session-user', 'single-session-assistant', 'multi-session']) {
      const prompt = judgePrompt('official', { ...judgeInput(FACT), questionType: type });
      expect(prompt.system, type).toBeNull();
      expect(prompt.user, type).toBe(general);
    }
    expect(general).toContain(`\n\nCorrect Answer: ${FACT.answer}\n\nModel Response: ${HYPOTHESIS}\n\n`);
    expect(general).not.toContain('off-by-one');

    const temporal = judgePrompt('official', { ...judgeInput(FACT), questionType: 'temporal-reasoning' });
    expect(temporal.user).toBe(filled(JUDGE_TEMPLATES.official['temporal-reasoning'], FACT.question, FACT.answer, HYPOTHESIS));
    expect(temporal.user).toContain('do not penalize off-by-one errors for the number of days');

    const update = judgePrompt('official', { ...judgeInput(FACT), questionType: 'knowledge-update' });
    expect(update.user).toBe(filled(JUDGE_TEMPLATES.official['knowledge-update'], FACT.question, FACT.answer, HYPOTHESIS));
    expect(update.user).toContain('some previous information along with an updated answer');

    const texts = [general, temporal.user, update.user, judgePrompt('official', judgeInput(ADVICE)).user];
    expect(new Set(texts).size).toBe(4);
  });

  it('names the template of a question, and none for a type the official script does not know', () => {
    expect(officialJudgeTemplate('single-session-user', false)).toBe('general');
    expect(officialJudgeTemplate('single-session-assistant', false)).toBe('general');
    expect(officialJudgeTemplate('multi-session', false)).toBe('general');
    expect(officialJudgeTemplate('temporal-reasoning', false)).toBe('temporal-reasoning');
    expect(officialJudgeTemplate('knowledge-update', false)).toBe('knowledge-update');
    expect(officialJudgeTemplate('single-session-preference', false)).toBe('preference');
    expect(officialJudgeTemplate('single-session-preference', true)).toBe('abstention');
    expect(officialJudgeTemplate('a-type-of-no-data-set', true)).toBe('abstention');
    expect(officialJudgeTemplate('a-type-of-no-data-set', false)).toBeNull();
    expect(officialJudgeTemplate('toString', false)).toBeNull();
    expect(() => judgePrompt('official', { ...judgeInput(FACT), questionType: 'a-type-of-no-data-set' })).toThrow();
  });

  it('puts a value into the prompt as it is', () => {
    const prompt = judgePrompt('official', {
      question: 'Is {} the same as $&?',
      answer: '{} or $1',
      hypothesis: 'neither {question} nor {}',
      abstention: false,
      questionType: 'multi-session',
    });
    expect(prompt.user).toContain('\n\nQuestion: Is {} the same as $&?\n\nCorrect Answer: {} or $1\n\nModel Response: neither {question} nor {}\n\n');
  });
});

describe('template hashes', () => {
  it('every exported hash is the SHA-256 of the exported template', () => {
    let templates = 0;
    for (const protocol of PROTOCOLS) {
      expect(Object.keys(TEMPLATE_HASHES.reader[protocol])).toEqual(Object.keys(READER_TEMPLATES[protocol]));
      for (const [name, template] of Object.entries(READER_TEMPLATES[protocol])) {
        expect(TEMPLATE_HASHES.reader[protocol][name], `${protocol} ${name}`).toBe(sha256(template as string));
        templates += 1;
      }
    }
    for (const set of JUDGE_PROMPT_SETS) {
      expect(Object.keys(TEMPLATE_HASHES.judge[set])).toEqual(Object.keys(JUDGE_TEMPLATES[set]));
      for (const [name, template] of Object.entries(JUDGE_TEMPLATES[set])) {
        expect(TEMPLATE_HASHES.judge[set][name], `${set} ${name}`).toBe(sha256(template as string));
        templates += 1;
      }
    }
    // Reader: system and user for two protocols. Judge: three and five templates.
    expect(templates).toBe(12);
    expect(Object.keys(TEMPLATE_HASHES)).toEqual(['reader', 'judge']);
  });

  it('the hashes of the published protocol are those of the strings of main', () => {
    expect(TEMPLATE_HASHES.reader.v1.system).toBe(sha256(V1_SYSTEM));
    expect(TEMPLATE_HASHES.judge.equivalence.system).toBe(sha256(JUDGE_SYSTEM));
    expect(TEMPLATE_HASHES.reader.v2.system).not.toBe(TEMPLATE_HASHES.reader.v1.system);
    expect(TEMPLATE_HASHES.reader.v2.user).toBe(TEMPLATE_HASHES.reader.v1.user);
  });

  it('a run records the hashes of its reader protocol and of its set of judge prompts', () => {
    for (const protocol of PROTOCOLS) {
      for (const set of JUDGE_PROMPT_SETS) {
        expect(templateHashes(protocol, set)).toEqual({
          reader: TEMPLATE_HASHES.reader[protocol],
          judge: TEMPLATE_HASHES.judge[set],
        });
      }
    }
    expect(templateHashes('v2', 'official')).not.toEqual(templateHashes('v1', 'equivalence'));
  });
});

// ---------------------------------------------------------------------------
// The requests of the reader and of the judge, with fetch replaced
// ---------------------------------------------------------------------------
interface SentRequest {
  url: string;
  method: string | undefined;
  headers: unknown;
  body: string;
}

interface HarnessModule {
  readAnswer: (
    question: string,
    questionDate: string,
    context: string,
    config?: { reader: string; protocol: string },
  ) => Promise<string>;
  judgeAnswer: (
    question: string,
    goldAnswer: string,
    hypothesis: string,
    isAbstention: boolean,
    questionType: string,
    config?: { judge: string; judgePrompts: string },
  ) => Promise<boolean>;
}

describe('requests of the reader and the judge, with fetch replaced', () => {
  const ENV = {
    OPENAI_BASE_URL: 'http://reader.invalid/v1',
    OPENAI_API_KEY: 'reader-key',
    JUDGE_BASE_URL: 'http://judge.invalid/v1',
    JUDGE_API_KEY: 'judge-key',
  };
  const before: Record<string, string | undefined> = {};
  const sent: SentRequest[] = [];
  let reply = 'Answer: stub';
  let harness: HarnessModule;

  beforeAll(async () => {
    for (const [name, value] of Object.entries(ENV)) {
      before[name] = process.env[name];
      process.env[name] = value;
    }
    vi.stubGlobal('fetch', async (url: unknown, init?: { method?: string; headers?: unknown; body?: unknown }) => {
      sent.push({ url: String(url), method: init?.method, headers: init?.headers, body: String(init?.body) });
      return new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    // run.mjs reads the endpoints when it is loaded. It starts no run on import.
    harness = (await import('../../scripts/benchmark/longmemeval/run.mjs')) as unknown as HarnessModule;
  });

  afterEach(() => {
    sent.length = 0;
    reply = 'Answer: stub';
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  function readerBody(model: string, system: string, user: string): string {
    return JSON.stringify({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0,
      max_tokens: 700,
    });
  }

  it('the reader of a run without the flags sends the request of main', async () => {
    reply = 'Evidence: "I bought the copper kettle"\nAnswer: the copper kettle';
    const answer = await harness.readAnswer(FACT.question, FACT.question_date, CONTEXT);
    expect(answer).toBe('the copper kettle');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('http://reader.invalid/v1/chat/completions');
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.headers).toEqual({ Authorization: 'Bearer reader-key', 'Content-Type': 'application/json' });
    expect(sent[0]!.body).toBe(readerBody('gpt-4o-mini', V1_SYSTEM, V1_USER_FACT));
  });

  it('the reader with v1 sends the same request, and for a reasoning model the fields of main', async () => {
    await harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, { reader: 'reader-model', protocol: 'v1' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toBe(readerBody('reader-model', V1_SYSTEM, V1_USER_FACT));
    await harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, { reader: 'gpt-5-mini', protocol: 'v1' });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toBe(
      JSON.stringify({
        model: 'gpt-5-mini',
        messages: [
          { role: 'system', content: V1_SYSTEM },
          { role: 'user', content: V1_USER_FACT },
        ],
        max_completion_tokens: 2800,
        reasoning_effort: 'low',
      }),
    );
  });

  it('the reader with v2 sends the v2 system prompt and the same user prompt, model and limits', async () => {
    reply = 'Stated: the aunt does not drink caffeine.\nAnswer: a rooibos';
    const answer = await harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, { reader: 'reader-model', protocol: 'v2' });
    expect(answer).toBe('a rooibos');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('http://reader.invalid/v1/chat/completions');
    expect(sent[0]!.body).toBe(readerBody('reader-model', READER_TEMPLATES.v2.system, V1_USER_FACT));
    expect(sent[0]!.body).not.toBe(readerBody('reader-model', V1_SYSTEM, V1_USER_FACT));
  });

  it('the reader returns the whole reply when it has no "Answer:" line', async () => {
    reply = 'a reply without the line';
    for (const protocol of PROTOCOLS) {
      expect(await harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, { reader: 'reader-model', protocol })).toBe(
        'a reply without the line',
      );
    }
  });

  function judgeBody(model: string, messages: Array<{ role: string; content: string }>): string {
    return JSON.stringify({ model, messages, temperature: 0, max_tokens: 4 });
  }

  it('the judge of a run without the flags sends the requests of main', async () => {
    reply = 'yes';
    expect(await harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, FACT.question_type)).toBe(true);
    reply = 'No.';
    expect(await harness.judgeAnswer(ABSTAIN.question, ABSTAIN.answer, HYPOTHESIS, true, ABSTAIN.question_type)).toBe(false);
    expect(sent).toHaveLength(2);
    for (const request of sent) {
      expect(request.url).toBe('http://judge.invalid/v1/chat/completions');
      expect(request.method).toBe('POST');
      expect(request.headers).toEqual({ Authorization: 'Bearer judge-key', 'Content-Type': 'application/json' });
    }
    expect(sent[0]!.body).toBe(
      judgeBody('gpt-4o', [
        { role: 'system', content: JUDGE_SYSTEM },
        { role: 'user', content: EQUIVALENCE_USER_FACT },
      ]),
    );
    expect(sent[1]!.body).toBe(
      judgeBody('gpt-4o', [
        { role: 'system', content: JUDGE_SYSTEM },
        { role: 'user', content: EQUIVALENCE_USER_ABSTAIN },
      ]),
    );
  });

  it('the judge with equivalence sends the same request for every question type', async () => {
    for (const type of QUESTION_TYPES) {
      await harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, type, { judge: 'judge-model', judgePrompts: 'equivalence' });
    }
    expect(sent).toHaveLength(QUESTION_TYPES.length);
    for (const request of sent) {
      expect(request.body).toBe(
        judgeBody('judge-model', [
          { role: 'system', content: JUDGE_SYSTEM },
          { role: 'user', content: EQUIVALENCE_USER_FACT },
        ]),
      );
    }
  });

  it('the judge with official sends the prompt of the official script as the only message, to the judge endpoint', async () => {
    reply = 'yes';
    const config = { judge: 'judge-model', judgePrompts: 'official' };
    expect(await harness.judgeAnswer(ADVICE.question, ADVICE.answer, 'a rooibos', false, ADVICE.question_type, config)).toBe(true);
    reply = 'no';
    expect(await harness.judgeAnswer(ABSTAIN.question, ABSTAIN.answer, HYPOTHESIS, true, ABSTAIN.question_type, config)).toBe(false);
    expect(sent).toHaveLength(2);
    for (const request of sent) {
      expect(request.url).toBe('http://judge.invalid/v1/chat/completions');
      expect(request.headers).toEqual({ Authorization: 'Bearer judge-key', 'Content-Type': 'application/json' });
    }
    expect(sent[0]!.body).toBe(
      judgeBody('judge-model', [
        { role: 'user', content: filled(JUDGE_TEMPLATES.official.preference, ADVICE.question, ADVICE.answer, 'a rooibos') },
      ]),
    );
    expect(sent[1]!.body).toBe(
      judgeBody('judge-model', [
        { role: 'user', content: filled(JUDGE_TEMPLATES.official.abstention, ABSTAIN.question, ABSTAIN.answer, HYPOTHESIS) },
      ]),
    );
  });

  it('the judge reads the verdict as on main, for both sets of prompts', async () => {
    for (const judgePrompts of JUDGE_PROMPT_SETS) {
      const config = { judge: 'judge-model', judgePrompts };
      for (const [text, verdict] of [
        ['yes', true],
        [' Yes.\n', true],
        ['YES', true],
        ['no', false],
        ['No, yes', false],
        ['', false],
      ] as Array<[string, boolean]>) {
        reply = text;
        expect(await harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, FACT.question_type, config), `${judgePrompts} ${text}`).toBe(
          verdict,
        );
      }
    }
  });

  it('sends nothing for a question type the official script does not know', async () => {
    await expect(
      harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, 'a-type-of-no-data-set', { judge: 'judge-model', judgePrompts: 'official' }),
    ).rejects.toThrow();
    expect(sent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// run.mjs as a child process
// ---------------------------------------------------------------------------
interface Coverage {
  searchMs?: number;
  [key: string]: unknown;
}

interface HarnessRecord {
  question_id: string;
  question_type: string;
  error?: string;
  coverage: Record<string, Coverage>;
  [key: string]: unknown;
}

interface Hashes {
  reader: Record<string, string>;
  judge: Record<string, string>;
}

interface OutFile {
  summary: {
    config: Record<string, unknown>;
    n: number;
    errors: number;
    retrievalOnly?: boolean;
    protocol?: string;
    judgePrompts?: string;
    templateHashes?: Hashes;
    [key: string]: unknown;
  };
  records: HarnessRecord[];
}

interface HarnessRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface Question {
  question_id: string;
  question_type: string;
  [key: string]: unknown;
}

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

/** Start run.mjs with spawn: the stub lives in this process, so the event loop must stay free. */
function runHarness(args: string[], env: Record<string, string>): Promise<HarnessRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [runScript, ...args], {
      env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

interface Run {
  proc: HarnessRun;
  text: string;
  file: OutFile | null;
  /** Requests the stub saw during this run, by path. */
  counts: Record<string, number>;
  /** Texts the stub embedded during this run, in the order of arrival. */
  inputs: string[];
  /** Whether the run created its store directory. */
  stored: boolean;
}

/**
 * One run with its own stub and an embedded store under a fresh directory.
 * The child gets the address of the stub and a stub key, nothing else.
 */
async function harnessRun(flags: string[], data = fixturePath): Promise<Run> {
  const stub = await startEmbeddingStub();
  try {
    const dir = tempDir('lme-protocol-run-');
    const out = join(dir, 'out.json');
    const proc = await runHarness(
      ['--data', data, '--data-dir', join(dir, 'store'), '--mode', 'substrate', '--embedding', 'env', '--out', out, ...flags],
      { OPENAI_BASE_URL: stub.url, OPENAI_API_KEY: 'stub-key' },
    );
    const text = existsSync(out) ? readFileSync(out, 'utf8') : '';
    return {
      proc,
      text,
      file: (text ? JSON.parse(text) : null) as OutFile | null,
      counts: { ...stub.counts },
      inputs: stub.inputs.slice(),
      stored: existsSync(join(dir, 'store')),
    };
  } finally {
    await stub.stop();
  }
}

/** The fields of a record that must not change between two runs: everything but the durations. */
function stable(records: HarnessRecord[]) {
  return records.map((row) => {
    const { ingestMs: _ingestMs, searchMs: _searchMs, totalMs: _totalMs, coverage, ...rest } = row;
    return {
      ...rest,
      coverage: Object.fromEntries(
        Object.entries(coverage).map(([name, fields]) => {
          const { searchMs: _variantMs, ...kept } = fields;
          return [name, kept];
        }),
      ),
    };
  });
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Question[];

/** The fixture of K.18 with one question of a type the official script does not know. The fixture file is not changed. */
function fixtureWithAnUnknownType(): string {
  const copy = JSON.parse(JSON.stringify(fixture)) as Question[];
  const question = copy.find((row) => !row.question_id.endsWith('_abs'))!;
  question.question_type = 'a-type-of-no-data-set';
  const file = join(tempDir('lme-protocol-data-'), 'questions.json');
  writeFileSync(file, JSON.stringify(copy));
  return file;
}

describe('run.mjs --protocol and --judge-prompts, retrieval-only', () => {
  let defaults: Run;
  let named: Run;
  let second: Run;

  beforeAll(async () => {
    defaults = await harnessRun(['--retrieval-only']);
    named = await harnessRun(['--retrieval-only', '--protocol', 'v1', '--judge-prompts', 'equivalence']);
    second = await harnessRun(['--retrieval-only', '--protocol', 'v2', '--judge-prompts', 'official']);
  }, 360000);

  it('every run ends with exit 0 and without a failed question', () => {
    for (const run of [defaults, named, second]) {
      expect(run.proc.code, run.proc.stderr).toBe(0);
      expect(run.file).not.toBeNull();
      expect(run.file!.summary.retrievalOnly).toBe(true);
      expect(run.file!.summary.n).toBe(fixture.length);
      expect(run.file!.summary.errors).toBe(0);
      for (const record of run.file!.records) expect(record).not.toHaveProperty('error');
    }
  });

  it('a run without the flags records v1, equivalence and their template hashes, in the summary and in the public configuration', () => {
    for (const run of [defaults, named]) {
      const summary = run.file!.summary;
      expect(summary.protocol).toBe('v1');
      expect(summary.judgePrompts).toBe('equivalence');
      expect(summary.templateHashes).toEqual(templateHashes('v1', 'equivalence'));
      expect(summary.config['protocol']).toBe('v1');
      expect(summary.config['judgePrompts']).toBe('equivalence');
      expect(summary.config['templateHashes']).toEqual(templateHashes('v1', 'equivalence'));
      // The hashes are those of the strings of main.
      expect(summary.templateHashes!.reader['system']).toBe(sha256(V1_SYSTEM));
      expect(summary.templateHashes!.judge['system']).toBe(sha256(JUDGE_SYSTEM));
      expect(Object.keys(summary.templateHashes!.judge)).toEqual(['system', 'answer', 'abstention']);
    }
  });

  it('a run with v2 and official records both values and the hashes of those templates', () => {
    const summary = second.file!.summary;
    expect(summary.protocol).toBe('v2');
    expect(summary.judgePrompts).toBe('official');
    expect(summary.templateHashes).toEqual(templateHashes('v2', 'official'));
    expect(summary.config['protocol']).toBe('v2');
    expect(summary.config['judgePrompts']).toBe('official');
    expect(summary.config['templateHashes']).toEqual(templateHashes('v2', 'official'));
    expect(summary.templateHashes!.reader['system']).toBe(sha256(READER_TEMPLATES.v2.system));
    expect(summary.templateHashes!.reader['system']).not.toBe(sha256(V1_SYSTEM));
    expect(Object.keys(summary.templateHashes!.judge)).toEqual(['general', 'temporal-reasoning', 'knowledge-update', 'preference', 'abstention']);
    for (const hash of [...Object.values(summary.templateHashes!.reader), ...Object.values(summary.templateHashes!.judge)]) {
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('the flags change no record and no embedding request of a run without a reader', () => {
    expect(stable(named.file!.records)).toEqual(stable(defaults.file!.records));
    expect(stable(second.file!.records)).toEqual(stable(defaults.file!.records));
    expect(stable(defaults.file!.records)).toHaveLength(fixture.length);
    expect(named.inputs).toEqual(defaults.inputs);
    expect(second.inputs).toEqual(defaults.inputs);
    expect(defaults.inputs.length).toBeGreaterThan(fixture.length);
    for (const run of [defaults, second]) {
      for (const record of run.file!.records) {
        expect(record).not.toHaveProperty('hypothesis');
        expect(record).not.toHaveProperty('correct');
      }
    }
  });

  it('in every run the stub saw requests to /embeddings only', () => {
    for (const run of [defaults, named, second]) {
      expect(Object.keys(run.counts)).toEqual(['/embeddings']);
      expect(run.counts['/embeddings']).toBeGreaterThan(0);
      expect(run.counts['/chat/completions']).toBeUndefined();
    }
  });

  it('writes no text of the data set into the output', () => {
    for (const run of [defaults, second]) {
      for (const marker of MARKERS) {
        expect(run.text, marker).not.toContain(marker);
        expect(run.proc.stdout, marker).not.toContain(marker);
        expect(run.proc.stderr, marker).not.toContain(marker);
      }
    }
  });
});

describe('run.mjs refuses flag values before any request and before any ingest', () => {
  it('ends with exit 20 for an unknown or a missing value of either flag, with and without a reader', async () => {
    const cases: Array<[string, string[]]> = [
      ['unknown --protocol', ['--retrieval-only', '--protocol', 'v3']],
      ['unknown --judge-prompts', ['--retrieval-only', '--judge-prompts', 'strict']],
      ['--protocol without a value', ['--retrieval-only', '--protocol']],
      ['--judge-prompts without a value', ['--retrieval-only', '--judge-prompts']],
      ['--protocol in upper case', ['--retrieval-only', '--protocol', 'V2']],
      ['unknown --protocol next to a known --judge-prompts', ['--retrieval-only', '--judge-prompts', 'official', '--protocol', 'v0']],
      ['unknown --protocol in a run with a reader', ['--protocol', 'v3']],
      ['unknown --judge-prompts in a run with a reader', ['--protocol', 'v2', '--judge-prompts', 'offical']],
    ];
    for (const [label, flags] of cases) {
      const run = await harnessRun(flags);
      expect(run.proc.code, `${label}: ${run.proc.stderr}`).toBe(20);
      expect(run.proc.stderr, label).toContain('harness error');
      expect(Object.keys(run.counts), label).toEqual([]);
      expect(run.file, label).toBeNull();
      expect(run.stored, label).toBe(false);
    }
  }, 120000);

  it('ends with exit 20 for official judge prompts and a question type the official script does not know, in a run with a reader', async () => {
    const run = await harnessRun(['--judge-prompts', 'official'], fixtureWithAnUnknownType());
    expect(run.proc.code, run.proc.stderr).toBe(20);
    expect(run.proc.stderr).toContain('harness error');
    expect(run.proc.stderr).toContain('a-type-of-no-data-set');
    expect(Object.keys(run.counts)).toEqual([]);
    expect(run.file).toBeNull();
    expect(run.stored).toBe(false);
    for (const marker of MARKERS) expect(run.proc.stderr, marker).not.toContain(marker);
  }, 60000);
});
