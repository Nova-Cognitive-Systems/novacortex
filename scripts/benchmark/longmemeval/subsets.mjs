#!/usr/bin/env node
/**
 * Question sets of the answer wave, derived from a result file of run.mjs.
 *
 *   node scripts/benchmark/longmemeval/subsets.mjs --result <RESULT_FILE> --seed 7 --out <OUT_FILE>
 *
 * The sets are derived from the records of the result file by the rules in
 * `RULES` and by nothing else. The written file holds ids, counts and the
 * rules as text; it holds no question text, no answer text and no path. The
 * same input gives the same file, byte for byte.
 *
 * Exit 0, or 20 for an input that cannot be read.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

export const SET_NAMES = Object.freeze(['preference', 'true-abstention', 'false-abstention', 'multi-session-errors', 'control']);

/** The refusal sentence of the reader protocols, compared without case and without its final full stop. */
const REFUSAL = 'i do not have that information in my memory';
const PREFERENCE_TYPE = 'single-session-preference';
const MULTI_SESSION_TYPE = 'multi-session';
const CONTROL_PER_GROUP = 10;

export const RULES = Object.freeze({
  preference: 'Question type single-session-preference.',
  'true-abstention': 'Abstention question: the id ends with _abs.',
  'false-abstention':
    'Not an abstention question, no error, judged wrong, and the recorded answer contains the refusal sentence (compared without case and without its final full stop).',
  'multi-session-errors': 'Question type multi-session, no error, judged wrong.',
  control:
    'Judged right, no error, in none of the sets preference, false-abstention and multi-session-errors: the first 10 non-abstention questions of each other question type and the first 10 abstention questions, in the order of the SHA-256 hash of seed, a zero byte, the word control, a zero byte and the id.',
});

/** The sizes that the rules give on the result file of the lane run (K.24) with seed 7. */
export const EXPECTED_COUNTS = Object.freeze({
  preference: 30,
  'true-abstention': 30,
  'false-abstention': 32,
  'multi-session-errors': 28,
  control: 60,
  distinct: 155,
});
export const EXPECTED_ALL_ANSWER_TURNS = Object.freeze({ 'false-abstention': 21, 'multi-session-errors': 13 });

class InputError extends Error {}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const sorted = (ids) => [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const isAbstention = (record) => record.question_id.endsWith('_abs');
const hasError = (record) => record.error !== undefined && record.error !== null;

function refused(record) {
  return typeof record.hypothesis === 'string' && record.hypothesis.toLowerCase().includes(REFUSAL);
}

/** Every answer turn of the question was in the context of the first search variant of the run. */
function allAnswerTurns(record) {
  const coverage = record.coverage;
  if (!coverage || typeof coverage !== 'object') return false;
  const first = Object.keys(coverage)[0];
  return first !== undefined && coverage[first]?.allAnswerTurns === true;
}

/** The sets, the counts and the ids with full answer-turn coverage, from the records of a result file. */
export function deriveSets(records, seed) {
  const preference = records.filter((record) => record.question_type === PREFERENCE_TYPE);
  const trueAbstention = records.filter(isAbstention);
  const falseAbstention = records.filter(
    (record) => !isAbstention(record) && !hasError(record) && record.correct === false && refused(record),
  );
  const multiSessionErrors = records.filter(
    (record) => record.question_type === MULTI_SESSION_TYPE && !hasError(record) && record.correct === false,
  );

  const taken = new Set([...preference, ...falseAbstention, ...multiSessionErrors].map((record) => record.question_id));
  const order = new Map(records.map((record) => [record.question_id, sha256(`${seed}\0control\0${record.question_id}`)]));
  const candidates = records
    .filter((record) => record.correct === true && !hasError(record) && !taken.has(record.question_id))
    .sort((a, b) => {
      const left = order.get(a.question_id);
      const right = order.get(b.question_id);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  const control = [];
  const otherTypes = sorted(new Set(records.map((record) => record.question_type).filter((type) => type !== PREFERENCE_TYPE)));
  for (const type of otherTypes) {
    control.push(...candidates.filter((record) => record.question_type === type && !isAbstention(record)).slice(0, CONTROL_PER_GROUP));
  }
  control.push(...candidates.filter(isAbstention).slice(0, CONTROL_PER_GROUP));

  const groups = {
    preference,
    'true-abstention': trueAbstention,
    'false-abstention': falseAbstention,
    'multi-session-errors': multiSessionErrors,
    control,
  };
  const sets = Object.fromEntries(SET_NAMES.map((name) => [name, sorted(new Set(groups[name].map((record) => record.question_id)))]));
  const counts = Object.fromEntries(SET_NAMES.map((name) => [name, sets[name].length]));
  counts.distinct = new Set(SET_NAMES.flatMap((name) => sets[name])).size;
  const covered = Object.fromEntries(
    ['false-abstention', 'multi-session-errors'].map((name) => [
      name,
      sorted(new Set(groups[name].filter(allAnswerTurns).map((record) => record.question_id))),
    ]),
  );
  return { sets, counts, allAnswerTurns: covered };
}

function readRecords(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    throw new InputError('the result file cannot be read');
  }
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new InputError('the result file is not JSON');
  }
  const records = parsed?.records;
  const wellFormed =
    Array.isArray(records) &&
    records.every((record) => record && typeof record === 'object' && typeof record.question_id === 'string');
  if (!wellFormed) throw new InputError('the result file has no records with question ids');
  return { bytes, records };
}

function flags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue;
    const value = argv[i + 1];
    out[argv[i].slice(2)] = value === undefined || value.startsWith('--') ? undefined : value;
  }
  return out;
}

function main() {
  const args = flags(process.argv.slice(2));
  if (!args.result) throw new InputError('--result <RESULT_FILE> is needed');
  if (!args.out) throw new InputError('--out <OUT_FILE> is needed');
  const seed = args.seed ?? '7';

  const { bytes, records } = readRecords(args.result);
  const derived = deriveSets(records, seed);
  const file = {
    schemaVersion: 1,
    source: { file: path.basename(args.result), sha256: sha256(bytes) },
    seed,
    rules: { ...RULES },
    sets: derived.sets,
    counts: derived.counts,
    allAnswerTurns: derived.allAnswerTurns,
  };
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, `${JSON.stringify(file, null, 2)}\n`);

  for (const name of [...SET_NAMES, 'distinct']) {
    console.log(`${name}: ${derived.counts[name]} (expected ${EXPECTED_COUNTS[name]})`);
  }
  for (const [name, ids] of Object.entries(derived.allAnswerTurns)) {
    console.log(`all answer turns in the context, ${name}: ${ids.length} (expected ${EXPECTED_ALL_ANSWER_TURNS[name]})`);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  try {
    main();
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    console.error(`harness error: ${e.message}`);
    process.exit(20);
  }
}
