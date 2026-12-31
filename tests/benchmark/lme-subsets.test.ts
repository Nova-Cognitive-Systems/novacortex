/**
 * K.26: the question sets of the gate runs.
 *
 * `scripts/benchmark/longmemeval/subsets.mjs` derives five sets of question
 * ids from the records of a result file of the harness:
 *
 *   preference            question type `single-session-preference`
 *   true-abstention       abstention question
 *   false-abstention      not an abstention question, no error, judged wrong,
 *                         and the recorded answer contains the refusal sentence
 *   multi-session-errors  question type `multi-session`, no error, judged wrong
 *   control               judged right, no error, in none of the sets
 *                         preference, false-abstention and multi-session-errors:
 *                         the first 10 non-abstention questions of each of the
 *                         five other question types and the first 10 abstention
 *                         questions, in the order of the SHA-256 hash of seed,
 *                         the word `control` and the id
 *
 * The test runs the tool on a synthetic result file with known records, and
 * compares the committed set file with what the tool derives from the
 * committed result file of K.24. `run.mjs --question-set` then selects the
 * union of named sets. The records and the answers are written for the test.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEmbeddingStub, type EmbeddingStub } from './fixtures/lme-embedding-stub.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const subsetsScript = join(repoRoot, 'scripts/benchmark/longmemeval/subsets.mjs');
const runScript = join(repoRoot, 'scripts/benchmark/longmemeval/run.mjs');
const fixturePath = fileURLToPath(new URL('./fixtures/lme-mini/questions.json', import.meta.url));
const laneResultPath = join(repoRoot, 'scripts/benchmark/longmemeval/results-substrate-lane.json');
const setFilePath = join(repoRoot, 'scripts/benchmark/longmemeval/subsets/lane-gates.json');

const REFUSAL = 'I do not have that information in my memory.';
const SET_NAMES = ['preference', 'true-abstention', 'false-abstention', 'multi-session-errors', 'control'];
const PREFERENCE_TYPE = 'single-session-preference';
const OTHER_TYPES = ['knowledge-update', 'multi-session', 'single-session-assistant', 'single-session-user', 'temporal-reasoning'];

interface ResultRecord {
  question_id: string;
  question_type: string;
  abstention: boolean;
  coverage: { default: { allAnswerTurns: boolean | null } };
  hypothesis?: string;
  correct?: boolean;
  error?: string;
}

interface SetFile {
  schemaVersion: number;
  source: { file: string; sha256: string };
  seed: string | number;
  rules: Record<string, string>;
  sets: Record<string, string[]>;
  counts: Record<string, number>;
  allAnswerTurns: Record<string, string[]>;
}

interface Proc {
  code: number | null;
  stdout: string;
  stderr: string;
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

function runNode(script: string, args: string[], env: Record<string, string> = {}): Promise<Proc> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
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

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function sorted(ids: Iterable<string>): string[] {
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The order of the control set: the SHA-256 hash of seed, the word `control` and the id, as a hexadecimal string. */
function inHashOrder(ids: string[], seed: string): string[] {
  return ids
    .map((id) => ({ id, hash: sha256(`${seed}\0control\0${id}`) }))
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
    .map((row) => row.id);
}

// ---------------------------------------------------------------------------
// A synthetic result file with known records
// ---------------------------------------------------------------------------
const ANSWERED = 'zqxsynthetic an answer that names a thing';
const REFUSED = `zqxsynthetic The excerpts name no such thing. Answer: ${REFUSAL}`;
const REFUSED_OTHER_CASE = 'zqxsynthetic i do not have that information in my memory';

function row(id: string, type: string, fields: Partial<ResultRecord> & { turns?: boolean | null }): ResultRecord {
  const { turns, ...rest } = fields;
  return {
    question_id: id,
    question_type: type,
    abstention: id.endsWith('_abs'),
    coverage: { default: { allAnswerTurns: turns === undefined ? true : turns } },
    hypothesis: ANSWERED,
    correct: true,
    ...rest,
  };
}

/**
 * Per question type other than the preference type: 14 questions judged
 * right, 3 refused and judged wrong, 2 answered and judged wrong, 1 with an
 * error, and 5 abstention questions (3 right, 1 wrong, 1 with an error). The
 * preference type has 7 questions, among them one of each kind.
 */
function syntheticRecords(): ResultRecord[] {
  const records: ResultRecord[] = [];
  for (const type of OTHER_TYPES) {
    for (let index = 1; index <= 14; index += 1) records.push(row(`${type}-right-${index}`, type, {}));
    records.push(row(`${type}-refused-1`, type, { correct: false, hypothesis: REFUSED, turns: true }));
    records.push(row(`${type}-refused-2`, type, { correct: false, hypothesis: REFUSED_OTHER_CASE, turns: false }));
    records.push(row(`${type}-refused-3`, type, { correct: false, hypothesis: REFUSED, turns: null }));
    records.push(row(`${type}-wrong-1`, type, { correct: false, turns: true }));
    records.push(row(`${type}-wrong-2`, type, { correct: false, turns: false }));
    const failed = row(`${type}-failed-1`, type, { error: 'the call failed', turns: true });
    delete failed.hypothesis;
    delete failed.correct;
    records.push(failed);
    // A record with an error is in no set of the judged questions, whatever else it holds.
    records.push(row(`${type}-failed-2`, type, { error: 'the call failed', correct: false, hypothesis: REFUSED }));
    records.push(row(`${type}-failed-3`, type, { error: 'the call failed', correct: true }));
    for (let index = 1; index <= 3; index += 1) records.push(row(`${type}-quiet-${index}_abs`, type, { hypothesis: REFUSED }));
    records.push(row(`${type}-quiet-4_abs`, type, { correct: false, turns: null }));
    const failedAbstention = row(`${type}-quiet-5_abs`, type, { error: 'the call failed' });
    delete failedAbstention.hypothesis;
    delete failedAbstention.correct;
    records.push(failedAbstention);
  }
  records.push(row('preference-right-1', PREFERENCE_TYPE, {}));
  records.push(row('preference-right-2', PREFERENCE_TYPE, {}));
  records.push(row('preference-refused-1', PREFERENCE_TYPE, { correct: false, hypothesis: REFUSED, turns: true }));
  records.push(row('preference-wrong-1', PREFERENCE_TYPE, { correct: false }));
  records.push(row('preference-failed-1', PREFERENCE_TYPE, { error: 'the call failed', correct: false }));
  records.push(row('preference-quiet-1_abs', PREFERENCE_TYPE, { hypothesis: REFUSED }));
  records.push(row('preference-quiet-2_abs', PREFERENCE_TYPE, { error: 'the call failed', correct: false }));
  // The order of the records in the file is not the order of a set.
  return inHashOrder(records.map((record) => record.question_id), 'shuffle').map(
    (id) => records.find((record) => record.question_id === id)!,
  );
}

/** The five sets by the rules of the table, written out for the synthetic records. */
function expectedSets(seed: string): Record<string, string[]> {
  const preference = [
    'preference-right-1', 'preference-right-2', 'preference-refused-1', 'preference-wrong-1',
    'preference-failed-1', 'preference-quiet-1_abs', 'preference-quiet-2_abs',
  ];
  const trueAbstention = ['preference-quiet-1_abs', 'preference-quiet-2_abs'];
  const falseAbstention = ['preference-refused-1'];
  const multiSessionErrors: string[] = [];
  const control: string[] = [];
  const rightAbstention: string[] = [];
  for (const type of OTHER_TYPES) {
    for (let index = 1; index <= 5; index += 1) trueAbstention.push(`${type}-quiet-${index}_abs`);
    for (let index = 1; index <= 3; index += 1) {
      falseAbstention.push(`${type}-refused-${index}`);
      rightAbstention.push(`${type}-quiet-${index}_abs`);
    }
    const right = Array.from({ length: 14 }, (_, index) => `${type}-right-${index + 1}`);
    if (type === 'multi-session') {
      // The rule names no abstention: a wrong abstention question of the type is in the set.
      multiSessionErrors.push(...[1, 2, 3].map((index) => `${type}-refused-${index}`), `${type}-wrong-1`, `${type}-wrong-2`, `${type}-quiet-4_abs`);
    }
    control.push(...inHashOrder(right, seed).slice(0, 10));
  }
  control.push(...inHashOrder(rightAbstention, seed).slice(0, 10));
  return {
    preference: sorted(preference),
    'true-abstention': sorted(trueAbstention),
    'false-abstention': sorted(falseAbstention),
    'multi-session-errors': sorted(multiSessionErrors),
    control: sorted(control),
  };
}

describe('subsets.mjs on a synthetic result file', () => {
  let dir: string;
  let resultFile: string;
  let first: Proc;
  let firstBytes: Buffer;
  let file: SetFile;

  beforeAll(async () => {
    dir = tempDir('lme-subsets-');
    resultFile = join(dir, 'results-synthetic.json');
    writeFileSync(resultFile, JSON.stringify({ summary: { n: syntheticRecords().length }, records: syntheticRecords() }, null, 2));
    const out = join(dir, 'sets.json');
    first = await runNode(subsetsScript, ['--result', resultFile, '--seed', '7', '--out', out]);
    firstBytes = existsSync(out) ? readFileSync(out) : Buffer.alloc(0);
    file = (firstBytes.length > 0 ? JSON.parse(firstBytes.toString('utf8')) : {}) as SetFile;
  }, 60000);

  it('ends with exit 0 and writes the set file', () => {
    expect(first.code, first.stderr).toBe(0);
    expect(firstBytes.length).toBeGreaterThan(0);
    expect(file.schemaVersion).toBe(1);
    expect(String(file.seed)).toBe('7');
    expect(Object.keys(file.sets)).toEqual(SET_NAMES);
  });

  it('writes the five sets by the rules of the table, the ids of each set in sorted order', () => {
    const expected = expectedSets('7');
    for (const name of SET_NAMES) expect(file.sets[name], name).toEqual(expected[name]);
    expect(file.sets['preference']).toHaveLength(7);
    expect(file.sets['true-abstention']).toHaveLength(27);
    expect(file.sets['false-abstention']).toHaveLength(16);
    expect(file.sets['multi-session-errors']).toHaveLength(6);
    expect(file.sets['control']).toHaveLength(60);
  });

  it('takes the control set in the hash order: 10 of the 14 right questions of each type and 10 of the 15 right abstention questions', () => {
    const control = file.sets['control']!;
    for (const type of OTHER_TYPES) {
      const all = Array.from({ length: 14 }, (_, index) => `${type}-right-${index + 1}`);
      const order = inHashOrder(all, '7');
      expect(control.filter((id) => id.startsWith(`${type}-right-`)), type).toEqual(sorted(order.slice(0, 10)));
      for (const id of order.slice(10)) expect(control, id).not.toContain(id);
    }
    const abstention = control.filter((id) => id.endsWith('_abs'));
    expect(abstention).toHaveLength(10);
    const pool = OTHER_TYPES.flatMap((type) => [1, 2, 3].map((index) => `${type}-quiet-${index}_abs`));
    expect(abstention).toEqual(sorted(inHashOrder(pool, '7').slice(0, 10)));
    // No question of the three sets that the control set leaves out.
    for (const name of ['preference', 'false-abstention', 'multi-session-errors']) {
      for (const id of file.sets[name]!) expect(control, id).not.toContain(id);
    }
    for (const id of control) expect(id).toMatch(/-(?:right-\d+|quiet-[123]_abs)$/);
  });

  it('another seed gives another control set and the same other sets', async () => {
    const out = join(dir, 'sets-seed-8.json');
    const other = await runNode(subsetsScript, ['--result', resultFile, '--seed', '8', '--out', out]);
    expect(other.code, other.stderr).toBe(0);
    const otherFile = JSON.parse(readFileSync(out, 'utf8')) as SetFile;
    expect(otherFile.sets).toEqual(expectedSets('8'));
    expect(otherFile.sets['control']).not.toEqual(file.sets['control']);
    for (const name of SET_NAMES.slice(0, 4)) expect(otherFile.sets[name], name).toEqual(file.sets[name]);
  }, 60000);

  it('puts a record with an error in no set but preference and true-abstention', () => {
    const failed = syntheticRecords().filter((record) => record.error !== undefined).map((record) => record.question_id);
    expect(failed).toHaveLength(5 * 4 + 2);
    for (const name of ['false-abstention', 'multi-session-errors', 'control']) {
      for (const id of failed) expect(file.sets[name], `${id} in ${name}`).not.toContain(id);
    }
    expect(file.sets['preference']).toContain('preference-failed-1');
    expect(file.sets['preference']).toContain('preference-quiet-2_abs');
    expect(file.sets['true-abstention']).toContain('preference-quiet-2_abs');
    expect(file.sets['true-abstention']).toContain('multi-session-quiet-5_abs');
    expect(file.sets['true-abstention']).not.toContain('multi-session-failed-1');
  });

  it('reads the refusal sentence without case and without its final full stop, and takes an answered wrong question in no abstention set', () => {
    expect(file.sets['false-abstention']).toContain('knowledge-update-refused-2');
    expect(file.sets['false-abstention']).not.toContain('knowledge-update-wrong-1');
    expect(file.sets['false-abstention']).not.toContain('knowledge-update-quiet-4_abs');
    expect(file.sets['multi-session-errors']).toContain('multi-session-wrong-1');
    expect(file.sets['multi-session-errors']).toContain('multi-session-quiet-4_abs');
    expect(file.sets['multi-session-errors']).not.toContain('multi-session-quiet-1_abs');
    expect(file.sets['multi-session-errors']).not.toContain('temporal-reasoning-wrong-1');
  });

  it('writes the counts, and for two sets the ids with every answer turn in the context', () => {
    const distinct = new Set(SET_NAMES.flatMap((name) => file.sets[name]!));
    expect(file.counts).toEqual({
      preference: 7,
      'true-abstention': 27,
      'false-abstention': 16,
      'multi-session-errors': 6,
      control: 60,
      distinct: distinct.size,
    });
    expect(Object.keys(file.allAnswerTurns)).toEqual(['false-abstention', 'multi-session-errors']);
    expect(file.allAnswerTurns['false-abstention']).toEqual(sorted(['preference-refused-1', ...OTHER_TYPES.map((type) => `${type}-refused-1`)]));
    expect(file.allAnswerTurns['multi-session-errors']).toEqual(['multi-session-refused-1', 'multi-session-wrong-1']);
  });

  it('names the result file and its hash, and the rules as text', () => {
    expect(file.source).toEqual({ file: 'results-synthetic.json', sha256: sha256(readFileSync(resultFile)) });
    expect(Object.keys(file.rules)).toEqual(SET_NAMES);
    for (const name of SET_NAMES) expect(file.rules[name]!.length, name).toBeGreaterThan(10);
    expect(Object.keys(file).sort()).toEqual(['allAnswerTurns', 'counts', 'rules', 'schemaVersion', 'seed', 'sets', 'source']);
  });

  it('holds no text of a record and no path', () => {
    const text = firstBytes.toString('utf8');
    expect(text).not.toContain('zqxsynthetic');
    expect(text).not.toContain('the call failed');
    expect(text).not.toContain(dir);
    expect(text.endsWith('\n')).toBe(true);
  });

  it('prints the counts', () => {
    const lines = first.stdout.split('\n');
    for (const name of SET_NAMES) {
      const count = file.sets[name]!.length;
      expect(lines.some((line) => new RegExp(`^${name}\\b\\D*\\b${count}\\b`).test(line)), `${name}: ${first.stdout}`).toBe(true);
    }
    expect(first.stdout).not.toContain('zqxsynthetic');
  });

  it('writes the same bytes on a second run', async () => {
    const out = join(dir, 'sets-again.json');
    const second = await runNode(subsetsScript, ['--result', resultFile, '--seed', '7', '--out', out]);
    expect(second.code, second.stderr).toBe(0);
    expect(readFileSync(out).equals(firstBytes)).toBe(true);
    expect(second.stdout).toBe(first.stdout);
  }, 60000);

  it('ends with exit 20 for an input that cannot be read, and writes no file', async () => {
    const notJson = join(dir, 'not-json.json');
    writeFileSync(notJson, 'not a result file');
    const noRecords = join(dir, 'no-records.json');
    writeFileSync(noRecords, JSON.stringify({ summary: {} }));
    const cases: Array<[string, string[]]> = [
      ['a result file that does not exist', ['--result', join(dir, 'no-such-file.json'), '--seed', '7']],
      ['a result file that is not JSON', ['--result', notJson, '--seed', '7']],
      ['a result file without records', ['--result', noRecords, '--seed', '7']],
      ['no result file', ['--seed', '7']],
    ];
    for (const [label, args] of cases) {
      const out = join(dir, `refused-${cases.findIndex((entry) => entry[0] === label)}.json`);
      const proc = await runNode(subsetsScript, [...args, '--out', out]);
      expect(proc.code, `${label}: ${proc.stderr}`).toBe(20);
      expect(existsSync(out), label).toBe(false);
    }
    const noOut = await runNode(subsetsScript, ['--result', resultFile, '--seed', '7']);
    expect(noOut.code, noOut.stderr).toBe(20);
  }, 60000);
});

// ---------------------------------------------------------------------------
// The committed set file
// ---------------------------------------------------------------------------
describe('scripts/benchmark/longmemeval/subsets/lane-gates.json', () => {
  let committed: SetFile;
  let lane: { records: Array<{ question_id: string; hypothesis?: string }> };

  beforeAll(() => {
    expect(existsSync(setFilePath), 'missing functionality: the set file of the gate runs is not committed').toBe(true);
    committed = JSON.parse(readFileSync(setFilePath, 'utf8')) as SetFile;
    lane = JSON.parse(readFileSync(laneResultPath, 'utf8')) as typeof lane;
  });

  it('names the committed result file of K.24 and its SHA-256 hash', () => {
    expect(committed.schemaVersion).toBe(1);
    expect(String(committed.seed)).toBe('7');
    expect(committed.source).toEqual({ file: 'results-substrate-lane.json', sha256: sha256(readFileSync(laneResultPath)) });
  });

  it('has the five sets with the expected sizes', () => {
    expect(Object.keys(committed.sets)).toEqual(SET_NAMES);
    const distinct = new Set(SET_NAMES.flatMap((name) => committed.sets[name]!));
    expect(committed.counts).toEqual({
      preference: 30,
      'true-abstention': 30,
      'false-abstention': 32,
      'multi-session-errors': 28,
      control: 60,
      distinct: 155,
    });
    for (const name of SET_NAMES) expect(committed.sets[name], name).toHaveLength(committed.counts[name]!);
    expect(distinct.size).toBe(155);
    expect(new Set([...committed.sets['preference']!, ...committed.sets['control']!]).size).toBe(90);
    expect(new Set([...committed.sets['multi-session-errors']!, ...committed.sets['control']!]).size).toBe(88);
    expect(new Set([...committed.sets['true-abstention']!, ...committed.sets['control']!]).size).toBe(80);
    expect(committed.allAnswerTurns['false-abstention']).toHaveLength(21);
    expect(committed.allAnswerTurns['multi-session-errors']).toHaveLength(13);
  });

  it('has only ids, counts and rule texts', () => {
    expect(Object.keys(committed).sort()).toEqual(['allAnswerTurns', 'counts', 'rules', 'schemaVersion', 'seed', 'sets', 'source']);
    const ids = new Set(lane.records.map((record) => record.question_id));
    for (const list of [...Object.values(committed.sets), ...Object.values(committed.allAnswerTurns)]) {
      expect(list).toEqual(sorted(new Set(list)));
      for (const id of list) expect(ids.has(id), id).toBe(true);
    }
    for (const name of Object.keys(committed.allAnswerTurns)) {
      for (const id of committed.allAnswerTurns[name]!) expect(committed.sets[name], `${name}: ${id}`).toContain(id);
    }
    for (const value of Object.values(committed.counts)) expect(Number.isInteger(value)).toBe(true);
    expect(Object.keys(committed.rules)).toEqual(SET_NAMES);
    for (const rule of Object.values(committed.rules)) {
      expect(typeof rule).toBe('string');
      expect(rule.length).toBeLessThanOrEqual(400);
    }
    // No answer of the result file is in the set file.
    const text = readFileSync(setFilePath, 'utf8');
    // The lane run has 407 answers of 25 characters or more (398 of 30 or more).
    const answers = lane.records.map((record) => String(record.hypothesis ?? '')).filter((answer) => answer.length >= 25);
    expect(answers.length).toBeGreaterThan(400);
    for (const answer of answers) expect(text.includes(answer.slice(0, 60)), 'an answer text in the set file').toBe(false);
    expect(text).not.toContain('://');
  });

  it('equals what the tool derives from the committed result file', async () => {
    const out = join(tempDir('lme-subsets-lane-'), 'lane-gates.json');
    const proc = await runNode(subsetsScript, ['--result', laneResultPath, '--seed', '7', '--out', out]);
    expect(proc.code, proc.stderr).toBe(0);
    expect(readFileSync(out).equals(readFileSync(setFilePath))).toBe(true);
    // The tool prints each count next to the expected one.
    const lines = proc.stdout.split('\n');
    const expected: Array<[string, number]> = [
      ['preference', 30], ['true-abstention', 30], ['false-abstention', 32], ['multi-session-errors', 28], ['control', 60], ['distinct', 155],
    ];
    for (const [name, count] of expected) {
      expect(lines.some((line) => new RegExp(`^${name}\\b\\D*\\b${count}\\b\\D+\\b${count}\\b`).test(line)), `${name}: ${proc.stdout}`).toBe(true);
    }
  }, 60000);
});

// ---------------------------------------------------------------------------
// run.mjs --question-set
// ---------------------------------------------------------------------------
describe('run.mjs --question-set with --sets', () => {
  let stub: EmbeddingStub;
  let setFile: string;

  beforeAll(async () => {
    stub = await startEmbeddingStub();
    // The set file of the mini fixture, derived by the tool from a synthetic result file.
    const dir = tempDir('lme-subsets-mini-');
    const records = [
      row('mini-single-1', 'single-session-user', {}),
      row('mini-multi-1', 'multi-session', { correct: false }),
      row('mini-temporal-1_abs', 'temporal-reasoning', { hypothesis: REFUSED }),
      row('mini-update-1', 'knowledge-update', { correct: false, hypothesis: REFUSED }),
      row('mini-multi-2', 'multi-session', {}),
      row('mini-temporal-2', 'temporal-reasoning', {}),
    ];
    const result = join(dir, 'results-mini.json');
    writeFileSync(result, JSON.stringify({ summary: {}, records }));
    setFile = join(dir, 'mini-sets.json');
    const proc = await runNode(subsetsScript, ['--result', result, '--seed', '7', '--out', setFile]);
    expect(proc.code, `missing functionality: subsets.mjs did not write a set file: ${proc.stderr}`).toBe(0);
  }, 60000);

  afterAll(async () => {
    await stub?.stop();
  });

  async function select(sets: string): Promise<{ proc: Proc; ids: string[]; chat: number }> {
    const dir = tempDir('lme-subsets-run-');
    const out = join(dir, 'out.json');
    const before = stub.counts['/chat/completions'] ?? 0;
    const proc = await runNode(
      runScript,
      [
        '--data', fixturePath, '--data-dir', join(dir, 'store'), '--mode', 'substrate', '--embedding', 'env',
        '--retrieval-only', '--question-set', setFile, '--sets', sets, '--out', out,
      ],
      { OPENAI_BASE_URL: stub.url, OPENAI_API_KEY: 'stub-key' },
    );
    const ids = existsSync(out)
      ? (JSON.parse(readFileSync(out, 'utf8')) as { records: Array<{ question_id: string }> }).records.map((record) => record.question_id)
      : [];
    return { proc, ids, chat: (stub.counts['/chat/completions'] ?? 0) - before };
  }

  it('the tool derives the sets of the fixture', () => {
    const file = JSON.parse(readFileSync(setFile, 'utf8')) as SetFile;
    expect(file.sets).toEqual({
      preference: [],
      'true-abstention': ['mini-temporal-1_abs'],
      'false-abstention': ['mini-update-1'],
      'multi-session-errors': ['mini-multi-1'],
      control: ['mini-multi-2', 'mini-single-1', 'mini-temporal-1_abs', 'mini-temporal-2'],
    });
  });

  it('selects the union of the named sets, each question once', async () => {
    const run = await select('true-abstention,control');
    expect(run.proc.code, run.proc.stderr).toBe(0);
    expect(run.ids).toHaveLength(4);
    expect(sorted(run.ids)).toEqual(['mini-multi-2', 'mini-single-1', 'mini-temporal-1_abs', 'mini-temporal-2']);
    expect(run.chat).toBe(0);
  }, 300000);

  it('selects one set, and the questions of two sets without a common question', async () => {
    const one = await select('multi-session-errors');
    expect(one.proc.code, one.proc.stderr).toBe(0);
    expect(one.ids).toEqual(['mini-multi-1']);
    const two = await select('false-abstention,multi-session-errors');
    expect(two.proc.code, two.proc.stderr).toBe(0);
    expect(sorted(two.ids)).toEqual(['mini-multi-1', 'mini-update-1']);
  }, 300000);

  it('ends with exit 20 for a set that the file does not have', async () => {
    const run = await select('control,no-such-set');
    expect(run.proc.code, run.proc.stderr).toBe(20);
    expect(run.ids).toEqual([]);
  }, 300000);
});
