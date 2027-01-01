/**
 * K.25: the profile options of the LongMemEval harness.
 *
 *   --enrich profile      after the verbatim write of a session its user
 *                         turns go through the profile extraction
 *   --extract-cache <dir> a cache of extraction replies
 *   --extract-estimate    the number of extraction calls and their input
 *                         tokens, without a model call
 *   --profile <N>         the search option; the reader gets the profile
 *                         group as a block in front of the excerpts
 *
 * and the options a committed gate record needs: `--question-set` with
 * `--sets`, `--record-answers off` and `--source-hash`.
 *
 * Every test starts run.mjs as a child process against the synthetic data
 * set in fixtures/lme-mini. The embeddings stub of K.18 also answers the
 * chat requests, with a fake extraction, a fixed answer and a fixed verdict.
 * No test reaches a network.
 *
 * The brief of K.25 runs these options with `--answer service`. The answer
 * service is not in the base of this branch, so the reader of the harness
 * gets the profile block.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEmbeddingStub } from './fixtures/lme-embedding-stub.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const runScript = join(repoRoot, 'scripts/benchmark/longmemeval/run.mjs');
const fixturePath = fileURLToPath(new URL('./fixtures/lme-mini/questions.json', import.meta.url));

interface Turn {
  role: string;
  content: string;
}
interface Question {
  question_id: string;
  question_type: string;
  question: string;
  answer: string;
  haystack_sessions: Turn[][];
}
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Question[];
const assistantTurns = fixture.flatMap((question) => question.haystack_sessions.flat()).filter((turn) => turn.role === 'assistant');
const userTurns = fixture.flatMap((question) => question.haystack_sessions.flat()).filter((turn) => turn.role !== 'assistant');

interface HarnessRecord {
  question_id: string;
  question_type: string;
  coverage: Record<string, Record<string, unknown>>;
  retrievalHit?: boolean;
  hypothesis?: string;
  correct?: boolean;
  error?: string;
  sets?: string[];
  profileStored?: number;
  profileInContext?: number;
  ingestMs?: number;
  searchMs?: number;
  totalMs?: number;
  [key: string]: unknown;
}

interface OutFile {
  summary: {
    config: Record<string, any>;
    n: number;
    errors: number;
    tokens?: Record<string, Record<string, number>>;
    [key: string]: any;
  };
  records: HarnessRecord[];
}

interface ChatRequest {
  model: string;
  system: string;
  user: string;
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

/** An extraction request asks for a JSON object of items; the reader and the judge do not. */
const isExtraction = (request: ChatRequest): boolean => request.system.includes('"items"');
const isJudge = (request: ChatRequest): boolean => request.model === 'fake-judge';

/**
 * The fake of the chat endpoint. For an extraction it quotes the start of
 * the first message of the chunk, so the evidence check keeps the item.
 */
function fakeChat(requests: ChatRequest[]): (body: unknown) => string {
  return (body) => {
    const parsed = body as { model: string; messages: Array<{ role: string; content: string }> };
    const request: ChatRequest = {
      model: parsed.model,
      system: parsed.messages.find((message) => message.role === 'system')?.content ?? '',
      user: parsed.messages.filter((message) => message.role === 'user').map((message) => message.content).join('\n'),
    };
    requests.push(request);
    if (isExtraction(request)) {
      const first = /^\[1\] (.*)$/m.exec(request.user);
      const evidence = (first?.[1] ?? '').slice(0, 48).trim();
      if (evidence.length < 8) return JSON.stringify({ items: [] });
      return JSON.stringify({
        items: [
          { statement: `The user wrote this: ${evidence}`, kind: 'fact', evidence, confidence: 0.9 },
          { statement: 'The user likes what the assistant proposed.', kind: 'preference', evidence: 'a passage no user wrote', confidence: 0.9 },
        ],
      });
    }
    return isJudge(request) ? 'yes' : 'Answer: stub';
  };
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  text: string;
  file: OutFile | null;
  requests: ChatRequest[];
  counts: Record<string, number>;
  stored: boolean;
}

/** One run with its own stub and an embedded store under a fresh directory. */
async function harnessRun(flags: string[], options: { data?: string; env?: Record<string, string>; bare?: boolean } = {}): Promise<Run> {
  const requests: ChatRequest[] = [];
  const stub = await startEmbeddingStub({ chat: fakeChat(requests) });
  try {
    const dir = tempDir('lme-profile-run-');
    const out = join(dir, 'out.json');
    const args = options.bare
      ? flags
      : ['--data', options.data ?? fixturePath, '--data-dir', join(dir, 'store'), '--embedding', 'env', '--out', out, ...flags];
    const proc = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [runScript, ...args], {
        env: {
          PATH: process.env['PATH'] ?? '',
          HOME: process.env['HOME'] ?? '',
          OPENAI_BASE_URL: stub.url,
          OPENAI_API_KEY: 'stub-key',
          ...(options.env ?? {}),
        },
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
    const text = existsSync(out) ? readFileSync(out, 'utf8') : '';
    return {
      ...proc,
      text,
      file: (text ? JSON.parse(text) : null) as OutFile | null,
      requests,
      counts: { ...stub.counts },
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
    return { ...rest, coverage: coverageOf(coverage) };
  });
}

function coverageOf(coverage: HarnessRecord['coverage']) {
  return Object.fromEntries(
    Object.entries(coverage).map(([name, fields]) => {
      const { searchMs: _variantMs, ...kept } = fields;
      return [name, kept];
    }),
  );
}

/** The last line of the standard output that is a JSON object. */
function lastJsonLine(stdout: string): Record<string, any> {
  const lines = stdout.trim().split('\n').filter((line) => line.startsWith('{'));
  return JSON.parse(lines[lines.length - 1] ?? 'null');
}

const PROFILE_FLAGS = [
  '--mode', 'enriched',
  '--enrich', 'profile',
  '--profile', '5',
  '--llm', 'fake-extraction-model',
  '--reader', 'fake-reader',
  '--judge', 'fake-judge',
  '--protocol', 'v2',
  '--event-time', 'on',
];

describe('run.mjs --enrich profile --profile', () => {
  const cacheDir = tempDir('lme-profile-cache-');
  let first: Run;
  let second: Run;
  let plain: Run;

  beforeAll(async () => {
    first = await harnessRun([...PROFILE_FLAGS, '--extract-cache', cacheDir]);
    second = await harnessRun([...PROFILE_FLAGS, '--extract-cache', cacheDir]);
    plain = await harnessRun(['--mode', 'enriched', '--reader', 'fake-reader', '--judge', 'fake-judge', '--protocol', 'v2', '--event-time', 'on']);
  }, 600000);

  it('every run ends with exit 0 and without a failed question', () => {
    for (const run of [first, second, plain]) {
      expect(run.code, run.stderr).toBe(0);
      expect(run.file).not.toBeNull();
      expect(run.file!.summary.n).toBe(fixture.length);
      expect(run.file!.summary.errors).toBe(0);
      for (const record of run.file!.records) expect(record).not.toHaveProperty('error');
    }
  });

  it('sends the user turns of a session to the extraction, and nothing of the question', () => {
    const extractions = first.requests.filter(isExtraction);
    expect(extractions.length).toBeGreaterThanOrEqual(fixture.reduce((sum, question) => sum + question.haystack_sessions.length, 0));
    for (const request of extractions) {
      expect(request.model).toBe('fake-extraction-model');
      expect(request.user).toContain('zqxturnmark');
      for (const turn of assistantTurns) expect(request.user).not.toContain(turn.content);
      expect(request.user).not.toContain('zqxquestionmark');
      expect(request.user).not.toContain('zqxanswermark');
      expect(request.system).not.toContain('zqxquestionmark');
      for (const question of fixture) {
        expect(request.user).not.toContain(question.question_type);
        expect(request.user).not.toContain(question.question);
        expect(request.user).not.toContain(question.answer);
        // The namespace of a question is built from its id.
        expect(request.user).not.toContain(`lme_${question.question_id}`.replace(/[^a-zA-Z0-9_]/g, '_'));
      }
    }
    // Every user turn went to the extraction.
    const sent = extractions.map((request) => request.user).join('\n');
    for (const turn of userTurns) expect(sent).toContain(turn.content.slice(0, 2000));
    // All extraction requests carry the same instructions.
    expect(new Set(extractions.map((request) => request.system)).size).toBe(1);
  });

  it('puts the profile block in front of the excerpts of the reader request', () => {
    const readers = first.requests.filter((request) => !isExtraction(request) && !isJudge(request));
    expect(readers).toHaveLength(fixture.length);
    for (const request of readers) {
      expect(request.model).toBe('fake-reader');
      const block = request.user.indexOf('[P1] ');
      const excerpts = request.user.indexOf('[1] ');
      expect(block, request.user.slice(0, 400)).toBeGreaterThan(-1);
      expect(excerpts).toBeGreaterThan(block);
      // The heading says whose statements these are.
      expect(request.user.slice(0, block)).toMatch(/the user (?:has )?(?:made|said|stated)[^\n]*(?:about themselves|themselves)/i);
      const entries = request.user.split('\n').filter((line) => /^\[P\d+\] /.test(line));
      expect(entries.length).toBeGreaterThanOrEqual(1);
      expect(entries.length).toBeLessThanOrEqual(5);
      entries.forEach((line, index) => {
        expect(line.startsWith(`[P${index + 1}] `)).toBe(true);
        expect(line).toContain('The user wrote this: ');
      });
      // Newest first: each entry carries the date of its session.
      const dates = entries.map((line) => /^\[P\d+\] (\d{4}\/\d{2}\/\d{2})/.exec(line)?.[1]);
      expect(dates.every((date) => typeof date === 'string')).toBe(true);
      expect([...dates].sort().reverse()).toEqual(dates);
      // A profile memory is not an excerpt.
      const numbered = request.user.split('\n').filter((line) => /^\[\d+\] /.test(line));
      expect(numbered.some((line) => line.includes('The user wrote this: '))).toBe(false);
    }
    // Without the options the reader request holds no block.
    const plainReaders = plain.requests.filter((request) => !isJudge(request));
    expect(plainReaders).toHaveLength(fixture.length);
    for (const request of plainReaders) {
      expect(request.user).not.toContain('[P1] ');
      expect(request.user).toMatch(/^Current date: [^\n]*\n\nRetrieved history:\n\[1\] /);
    }
    expect(plain.requests.filter(isExtraction)).toEqual([]);
  });

  it('records the two counts per question, their totals and the third token counter', () => {
    const file = first.file!;
    const extractions = first.requests.filter(isExtraction).length;
    for (const record of file.records) {
      const question = fixture.find((entry) => entry.question_id === record.question_id)!;
      expect(record.profileStored).toBeGreaterThanOrEqual(1);
      expect(record.profileStored).toBeLessThanOrEqual(question.haystack_sessions.length);
      expect(record.profileInContext).toBeGreaterThanOrEqual(1);
      expect(record.profileInContext).toBeLessThanOrEqual(5);
      expect(record.hypothesis).toBe('stub');
      expect(record.correct).toBe(true);
    }
    const total = (key: 'profileStored' | 'profileInContext'): number =>
      file.records.reduce((sum, record) => sum + (record[key] ?? 0), 0);
    expect(file.summary.profileStored).toBe(total('profileStored'));
    expect(file.summary.profileInContext).toBe(total('profileInContext'));
    // One item of each reply quotes no user: the evidence check dropped it.
    expect(file.summary.profileDropped).toBe(extractions);
    expect(Object.keys(file.summary.tokens!).sort()).toEqual(['extraction', 'judge', 'reader']);
    expect(file.summary.tokens!['extraction']).toEqual({ calls: extractions, in: 0, out: 0 });
    expect(file.summary.config['enrich']).toBe('profile');
    expect(file.summary.config['profile']).toBe(5);
    expect(file.summary.config['extraction'].model).toBe('fake-extraction-model');
    expect(file.summary.config['extraction'].instructionsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(file.summary.config['extractCache']).toBe(true);
    expect(first.text).not.toContain(cacheDir);

    // A run without the options has none of the fields.
    for (const record of plain.file!.records) {
      expect(record).not.toHaveProperty('profileStored');
      expect(record).not.toHaveProperty('profileInContext');
    }
    expect(plain.file!.summary).not.toHaveProperty('profileStored');
    expect(Object.keys(plain.file!.summary.tokens!).sort()).toEqual(['judge', 'reader']);
    for (const key of ['enrich', 'profile', 'extraction', 'extractCache']) {
      expect(plain.file!.summary.config).not.toHaveProperty(key);
    }
  });

  it('a second run with the same cache sends no extraction request and gives the same records', () => {
    expect(first.requests.filter(isExtraction).length).toBeGreaterThan(0);
    expect(second.requests.filter(isExtraction)).toEqual([]);
    expect(stable(second.file!.records)).toEqual(stable(first.file!.records));
    expect(second.file!.summary.tokens!['extraction']).toEqual({ calls: 0, in: 0, out: 0 });
    expect(second.file!.summary.profileStored).toBe(first.file!.summary.profileStored);
    expect(second.file!.summary.config['extraction']).toEqual(first.file!.summary.config['extraction']);
  });

  it('computes the coverage fields without the profile group', () => {
    const withProfile = first.file!.records;
    const without = plain.file!.records;
    expect(withProfile.map((record) => record.question_id)).toEqual(without.map((record) => record.question_id));
    withProfile.forEach((record, index) => {
      expect(coverageOf(record.coverage), record.question_id).toEqual(coverageOf(without[index]!.coverage));
      expect(record.retrievalHit, record.question_id).toBe(without[index]!.retrievalHit);
    });
  });

  it('--extract-estimate sends no request and prints the calls and the input tokens', async () => {
    const cold = await harnessRun([...PROFILE_FLAGS, '--extract-cache', tempDir('lme-profile-cold-'), '--extract-estimate']);
    expect(cold.code, cold.stderr).toBe(0);
    expect(cold.counts).toEqual({});
    expect(cold.file).toBeNull();
    expect(cold.stored).toBe(false);
    const estimate = lastJsonLine(cold.stdout)['extractEstimate'];
    const calls = first.requests.filter(isExtraction).length;
    expect(estimate.questions).toBe(fixture.length);
    expect(estimate.calls).toBe(calls);
    expect(estimate.notCached.calls).toBe(calls);
    expect(estimate.cached).toEqual({ calls: 0, inputTokensApprox: 0 });
    expect(estimate.inputTokensApprox).toBe(estimate.notCached.inputTokensApprox);
    // Characters divided by 4, plus the instructions of every call.
    const characters = first.requests.filter(isExtraction).reduce((sum, request) => sum + request.system.length + request.user.length, 0);
    expect(Math.abs(estimate.inputTokensApprox - characters / 4)).toBeLessThanOrEqual(calls);
    expect(cold.stdout).toMatch(/extraction calls/i);
    expect(cold.stdout).toMatch(/input tokens/i);

    const warm = await harnessRun([...PROFILE_FLAGS, '--extract-cache', cacheDir, '--extract-estimate']);
    expect(warm.code, warm.stderr).toBe(0);
    expect(warm.counts).toEqual({});
    const warmEstimate = lastJsonLine(warm.stdout)['extractEstimate'];
    expect(warmEstimate.calls).toBe(calls);
    expect(warmEstimate.cached.calls).toBe(calls);
    expect(warmEstimate.notCached).toEqual({ calls: 0, inputTokensApprox: 0 });

    // The estimate needs no key: it calls no endpoint.
    const keyless = await harnessRun([...PROFILE_FLAGS, '--extract-estimate'], { env: { OPENAI_API_KEY: '' } });
    expect(keyless.code, keyless.stderr).toBe(0);
    expect(keyless.counts).toEqual({});
  }, 120000);

  it('ends with exit 20 for a combination of flags that cannot run', async () => {
    const cases: Array<[string, string[]]> = [
      ['--enrich profile without --mode enriched', ['--mode', 'substrate', '--enrich', 'profile']],
      ['--enrich with an unknown value', ['--mode', 'enriched', '--enrich', 'entities']],
      ['--profile without --enrich profile', ['--mode', 'enriched', '--profile', '5']],
      ['--profile above 20', ['--mode', 'enriched', '--enrich', 'profile', '--profile', '21']],
      ['--profile that is not a number', ['--mode', 'enriched', '--enrich', 'profile', '--profile', 'many']],
      ['--extract-cache without --enrich profile', ['--mode', 'enriched', '--extract-cache', tempDir('lme-profile-x-')]],
      ['--extract-cache inside the checkout', ['--mode', 'enriched', '--enrich', 'profile', '--extract-cache', join(repoRoot, 'tests')]],
      ['--extract-estimate without --enrich profile', ['--mode', 'enriched', '--extract-estimate']],
      ['--answer service, which this build does not have', ['--mode', 'enriched', '--enrich', 'profile', '--profile', '5', '--answer', 'service']],
    ];
    for (const [label, flags] of cases) {
      const run = await harnessRun(flags);
      expect(run.code, `${label}\n${run.stderr}`).toBe(20);
      expect(run.stderr, label).toMatch(/harness error/);
      expect(run.counts, label).toEqual({});
      expect(run.file, label).toBeNull();
      expect(run.stored, label).toBe(false);
    }
  }, 120000);
});

describe('run.mjs: what a committed gate record needs', () => {
  const setFile = join(tempDir('lme-profile-sets-'), 'sets.json');
  const ids = fixture.map((question) => question.question_id);
  writeFileSync(setFile, JSON.stringify({
    schemaVersion: 1,
    sets: { preference: [ids[0], ids[1]], control: [ids[1], ids[3]], unused: [ids[5]] },
  }));

  it('--source-hash prints 64 hexadecimal characters, the same on a second call, and calls nothing', async () => {
    const one = await harnessRun(['--source-hash'], { bare: true });
    const two = await harnessRun(['--source-hash'], { bare: true, env: { OPENAI_API_KEY: '' } });
    expect(one.code, one.stderr).toBe(0);
    expect(one.stdout.trim()).toMatch(/^[0-9a-f]{64}$/);
    expect(two.stdout).toBe(one.stdout);
    expect(one.counts).toEqual({});
  });

  it('--question-set with --sets runs the union of the named sets and names the sets of every record', async () => {
    const run = await harnessRun([
      ...PROFILE_FLAGS, '--question-set', setFile, '--sets', 'preference,control',
    ]);
    expect(run.code, run.stderr).toBe(0);
    const file = run.file!;
    expect(file.records.map((record) => record.question_id).sort()).toEqual([ids[0], ids[1], ids[3]].sort());
    const setsOf = Object.fromEntries(file.records.map((record) => [record.question_id, record.sets]));
    expect(setsOf[ids[0]!]).toEqual(['preference']);
    expect(setsOf[ids[1]!]).toEqual(['preference', 'control']);
    expect(setsOf[ids[3]!]).toEqual(['control']);
    expect(file.summary.perSet).toEqual({
      preference: { n: 2, correct: 2, accuracy: 1 },
      control: { n: 2, correct: 2, accuracy: 1 },
    });
    expect(file.summary.config['sets']).toEqual(['preference', 'control']);
    expect(file.summary.config['questionSet']).toBe('sets.json');
    // The extraction saw the sessions of the selected questions only.
    const sessions = [ids[0], ids[1], ids[3]].reduce(
      (sum, id) => sum + fixture.find((question) => question.question_id === id)!.haystack_sessions.length, 0,
    );
    expect(run.requests.filter(isExtraction).length).toBeGreaterThanOrEqual(sessions);
    expect(run.requests.filter(isJudge)).toHaveLength(3);
  }, 300000);

  it('--question-set ends with exit 20 next to --subset, without --sets, and for an id the data does not hold', async () => {
    const unknown = join(tempDir('lme-profile-sets-'), 'unknown.json');
    writeFileSync(unknown, JSON.stringify({ schemaVersion: 1, sets: { preference: [ids[0], 'no-such-question'] } }));
    const cases: Array<[string, string[]]> = [
      ['with --subset', ['--question-set', setFile, '--sets', 'preference', '--subset', '2']],
      ['with --categories', ['--question-set', setFile, '--sets', 'preference', '--categories', 'multi-session']],
      ['without --sets', ['--question-set', setFile]],
      ['--sets without --question-set', ['--sets', 'preference']],
      ['a set the file does not hold', ['--question-set', setFile, '--sets', 'preference,other']],
      ['an id the data does not hold', ['--question-set', unknown, '--sets', 'preference']],
      ['--record-answers with another value', ['--record-answers', 'maybe']],
    ];
    for (const [label, flags] of cases) {
      const run = await harnessRun(['--mode', 'enriched', ...flags]);
      expect(run.code, `${label}\n${run.stderr}`).toBe(20);
      expect(run.counts, label).toEqual({});
      expect(run.file, label).toBeNull();
    }
  }, 120000);

  it('--record-answers off writes a record without a text of the data set, of a model or of the environment', async () => {
    const markers = {
      SURREALDB_URL: 'ws://marker-host-7f3a.invalid:8000/rpc',
      SURREALDB_USER: 'marker-user-7f3a',
      SURREALDB_PASS: 'marker-pass-7f3a',
      LLM_MODEL: 'marker-llm-7f3a',
    };
    const flags = PROFILE_FLAGS.filter((flag, index, all) => flag !== '--llm' && all[index - 1] !== '--llm');
    const run = await harnessRun(
      [...flags, '--question-set', setFile, '--sets', 'preference,control', '--record-answers', 'off'],
      { env: markers },
    );
    expect(run.code, run.stderr).toBe(0);
    const file = run.file!;
    expect(file.records).toHaveLength(3);
    for (const record of file.records) {
      expect(record).not.toHaveProperty('hypothesis');
      expect(record.correct).toBe(true);
      expect(Array.isArray(record.sets)).toBe(true);
      expect(typeof record.profileStored).toBe('number');
      expect(typeof record.profileInContext).toBe('number');
    }
    for (const value of Object.values(markers)) expect(run.text).not.toContain(value);
    expect(run.text).not.toContain('://');
    expect(run.text).not.toContain('zqxturnmark');
    expect(run.text).not.toContain('zqxquestionmark');
    expect(run.text).not.toContain('zqxanswermark');
    expect(run.text).not.toContain('The user wrote this');
    const config = file.summary.config;
    for (const key of ['surrealUrl', 'surrealUser', 'surrealPass', 'llmModel']) expect(config).not.toHaveProperty(key);
    expect(config['recordAnswers']).toBe('off');
    expect(config['sourceHash']).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof config['commit']).toBe('string');
    expect(config['commit'].length).toBeGreaterThan(0);
    expect(config['templateHashes'].reader.system).toMatch(/^[0-9a-f]{64}$/);
    // The model of the extraction is the one of the environment here; the record names its hash only through the flags.
    expect(config['extraction'].instructionsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(config['extraction']).not.toHaveProperty('model');
    expect(file.summary.models ?? {}).not.toHaveProperty('llm');

    const hash = await harnessRun(['--source-hash'], { bare: true });
    expect(config['sourceHash']).toBe(hash.stdout.trim());
  }, 300000);

  it('--record-answers off stores the error of a question as a code and prints the message to the error stream', async () => {
    // The second question has a session that is no list: its ingest fails.
    const broken = join(tempDir('lme-profile-broken-'), 'questions.json');
    writeFileSync(broken, JSON.stringify([fixture[0], { ...fixture[3], haystack_sessions: [null] }]));
    const base = ['--mode', 'enriched', '--reader', 'fake-reader', '--judge', 'fake-judge'];

    const gate = await harnessRun([...base, '--record-answers', 'off'], { data: broken });
    expect(gate.code, gate.stderr).toBe(0);
    expect(gate.file!.records).toHaveLength(2);
    const [good, bad] = gate.file!.records;
    expect(good).not.toHaveProperty('error');
    expect(good!.correct).toBe(true);
    expect(bad!.error).toBe('ingest');
    expect(bad!.correct).toBe(false);
    expect(gate.file!.summary.errors).toBe(1);
    expect(gate.stderr).toContain(`[error] ${fixture[3]!.question_id} ingest: `);
    const message = /\[error\] \S+ ingest: (.+)/.exec(gate.stderr)![1]!;
    expect(message.length).toBeGreaterThan(8);
    expect(gate.text).not.toContain(message);

    // With the answers recorded the record holds the message, as before.
    const open = await harnessRun([...base, '--record-answers', 'on'], { data: broken });
    expect(open.code, open.stderr).toBe(0);
    expect(open.file!.records[1]!.error).toBe(message);
    expect(open.file!.records[0]!.hypothesis).toBe('stub');
    expect(open.file!.summary.config['recordAnswers']).toBe('on');
  }, 300000);
});
