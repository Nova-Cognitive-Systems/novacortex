/**
 * K.26: the LongMemEval harness answers through the answer service of the core.
 *
 * run.mjs is started as a child process against the synthetic data set in
 * fixtures/lme-mini, as tests/benchmark/lme-protocol.test.ts does. The child
 * gets the address of one local endpoint that is defined in this file: it
 * embeds with the vector function of the embedding stub of K.18 and it is a
 * fake of the chat endpoint that records every request, counts tokens and can
 * script a second look.
 *
 *   --answer service         the answer comes from the answer service
 *   --answer-notes off       the plain call of the service
 *   --answer-context-chars   the context cap of the service
 *   --question-set, --sets   the questions are the union of named sets
 *   --record-answers off     a file without answer text
 *   --source-hash            the hash of the measured files
 *
 * The questions, answers, turns and replies are written for the test. No test
 * reaches a network.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stubVector } from './fixtures/lme-embedding-stub.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const runScript = join(repoRoot, 'scripts/benchmark/longmemeval/run.mjs');
const fixturePath = fileURLToPath(new URL('./fixtures/lme-mini/questions.json', import.meta.url));

const REFUSAL = 'I do not have that information in my memory.';
const DATA_MARKERS = ['zqxquestionmark', 'zqxanswermark', 'zqxturnmark'];
const REPLY_MARKER = 'zqxreplymark';

/** The question types of the data set. No request to the reader may name one. */
const QUESTION_TYPES = [
  'single-session-user',
  'single-session-assistant',
  'single-session-preference',
  'multi-session',
  'temporal-reasoning',
  'knowledge-update',
];

// The published protocol v1 and the judge system text, as tests/benchmark/lme-protocol.test.ts holds them.
const V1_SYSTEM = `You are a helpful assistant answering questions from retrieved excerpts of your past conversation history with the user. Follow this protocol strictly:
1. EVIDENCE FIRST: before answering, identify and quote (briefly) the exact excerpt sentence(s) that support your answer, including any dates in [brackets].
2. DATES: anchor all time arithmetic to the explicit dates in the excerpts and the current date given below. Compute durations/orderings from those dates only — show the subtraction.
3. COUNTING: for "how many/which all" questions, first enumerate every distinct matching item from the excerpts as a list (no duplicates, only items matching the question's scope), then count the list.
4. UPDATES: if excerpts give conflicting values for the same fact, the value from the LATER date is the current one — answer with the newest value.
5. NO OUTSIDE KNOWLEDGE: never fill gaps with typical/estimated real-world values. If the excerpts do not contain the needed fact, reply exactly: "I do not have that information in my memory."
6. Finish with a line "Answer: <concise final answer>".`;

const JUDGE_SYSTEM = 'You are an impartial grader. Reply with exactly "yes" or "no".';

interface Question {
  question_id: string;
  question_type: string;
  question: string;
  question_date: string;
  haystack_dates: string[];
  haystack_session_ids: string[];
  haystack_sessions: Array<Array<{ role: string; content: string; has_answer?: boolean }>>;
  [key: string]: unknown;
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Question[];
const POTTERY = fixture.find((question) => question.question_id === 'mini-single-1')!;
const REGATTA = fixture.find((question) => question.question_id === 'mini-temporal-1_abs')!;

// ---------------------------------------------------------------------------
// One local endpoint: embeddings of the K.18 stub and a fake chat
// ---------------------------------------------------------------------------
interface ChatBody {
  model?: string;
  max_tokens?: number;
  temperature?: number;
  messages?: Array<{ role: string; content: string }>;
}

interface ChatRequest {
  raw: string;
  body: ChatBody;
  system: string;
  user: string;
}

interface Endpoint {
  url: string;
  chats: ChatRequest[];
  embeddingCalls: number;
  stop(): Promise<void>;
}

const TOKENS_IN = 11;
const TOKENS_OUT = 7;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** A passage of the first entry of a context: every stored turn of the fixture holds the turn marker once. */
function quoteOfFirstEntry(user: string): string {
  const from = user.indexOf('[1]');
  const match = /zqxturnmark [^"\n]{12,40}/.exec(user.slice(Math.max(from, 0)));
  return (match ? match[0] : 'zqxturnmark').trim();
}

/**
 * The replies of the fake. The calls are told apart by their output limit:
 * 4 is the judge, 400 the second look, 2,000 the first call of the service,
 * 700 the reader of the harness and the plain call of the service.
 */
const SECOND_LOOK_TOKENS = 400;

function scripted(request: ChatRequest): string {
  const limit = request.body.max_tokens;
  if (limit === 4) return request.user.includes('second look answer') ? 'no' : 'yes';
  if (limit === SECOND_LOOK_TOKENS) {
    // The second look reads the whole context; the regatta question stays refused.
    if (request.user.includes('varnish the rowing boat')) return `NOTES: none\nANSWER: ${REFUSAL}\nMISSING: no entry names the boat`;
    return `ANSWER: ${REPLY_MARKER} second look answer`;
  }
  if (limit === 2000) {
    if (request.user.includes('pottery bowl')) {
      return `NOTES:\n- [1] "${quoteOfFirstEntry(request.user)}"\nANSWER: ${REFUSAL}`;
    }
    if (request.user.includes('varnish the rowing boat')) return `NOTES: none\nANSWER: ${REFUSAL}`;
    return `NOTES:\n- [1] "${quoteOfFirstEntry(request.user)}"\nANSWER: ${REPLY_MARKER} first call answer`;
  }
  return `Answer: ${REPLY_MARKER} harness answer`;
}

/** A reply with the finish reason and the output tokens the endpoint reports. A text alone ends with `stop` and `TOKENS_OUT`. */
interface StubReply {
  content: string;
  /** `null` is an endpoint that reports no finish reason. */
  finish?: string | null;
  out?: number;
}

type Reply = (request: ChatRequest) => string | StubReply;

async function startEndpoint(reply: Reply = scripted): Promise<Endpoint> {
  const endpoint: Endpoint = { url: '', chats: [], embeddingCalls: 0, stop: async () => {} };
  const server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://stub.invalid').pathname.replace(/\/+$/, '');
      const raw = await readBody(req);
      const send = (payload: unknown) => {
        const text = JSON.stringify(payload);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }).end(text);
      };
      if (path === '/embeddings') {
        endpoint.embeddingCalls += 1;
        const given = (JSON.parse(raw) as { input?: unknown }).input;
        const texts = (Array.isArray(given) ? given : [given]).map((text) => String(text ?? ''));
        send({ object: 'list', data: texts.map((text, index) => ({ object: 'embedding', index, embedding: stubVector(text) })) });
        return;
      }
      const body = JSON.parse(raw) as ChatBody;
      const request: ChatRequest = {
        raw,
        body,
        system: body.messages?.find((message) => message.role === 'system')?.content ?? '',
        user: body.messages?.find((message) => message.role === 'user')?.content ?? '',
      };
      endpoint.chats.push(request);
      const made = reply(request);
      const given: StubReply = typeof made === 'string' ? { content: made } : made;
      const finish = given.finish === undefined ? 'stop' : given.finish;
      const out = given.out ?? TOKENS_OUT;
      send({
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: given.content }, ...(finish === null ? {} : { finish_reason: finish }) }],
        usage: { prompt_tokens: TOKENS_IN, completion_tokens: out, total_tokens: TOKENS_IN + out },
      });
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  endpoint.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  endpoint.stop = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return endpoint;
}

// ---------------------------------------------------------------------------
// run.mjs as a child process
// ---------------------------------------------------------------------------
interface HarnessRecord {
  question_id: string;
  question_type: string;
  coverage?: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}

interface OutFile {
  summary: Record<string, any> & { config: Record<string, any> };
  records: HarnessRecord[];
}

interface Proc {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface Run {
  proc: Proc;
  text: string;
  file: OutFile | null;
  chats: ChatRequest[];
  embeddingCalls: number;
  stored: boolean;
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

function runHarness(args: string[], env: Record<string, string>): Promise<Proc> {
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

/** One run with its own endpoint and an embedded store under a fresh directory. */
async function harnessRun(flags: string[], data = fixturePath, reply: Reply = scripted): Promise<Run> {
  const endpoint = await startEndpoint(reply);
  try {
    const dir = tempDir('lme-answer-run-');
    const out = join(dir, 'out.json');
    const proc = await runHarness(
      ['--data', data, '--data-dir', join(dir, 'store'), '--mode', 'substrate', '--embedding', 'env', '--out', out, ...flags],
      { OPENAI_BASE_URL: endpoint.url, OPENAI_API_KEY: 'stub-key' },
    );
    const text = existsSync(out) ? readFileSync(out, 'utf8') : '';
    return {
      proc,
      text,
      file: (text ? JSON.parse(text) : null) as OutFile | null,
      chats: endpoint.chats.slice(),
      embeddingCalls: endpoint.embeddingCalls,
      stored: existsSync(join(dir, 'store')),
    };
  } finally {
    await endpoint.stop();
  }
}

function record(run: Run, id: string): HarnessRecord {
  const found = run.file!.records.find((row) => row.question_id === id);
  expect(found, `record of ${id}`).toBeDefined();
  return found!;
}

/** The calendar date of a question date of the data set, `2031/04/21 (Mon) 10:59`. */
function dayOf(questionDate: string): string {
  return questionDate.slice(0, 10).replace(/\//g, '-');
}

/** A request without the turn references of the fixture, which hold the id of their question. */
function withoutTurnRefs(text: string): string {
  return text.replace(/\(ref [^)]*\)/g, '');
}

function gitHead(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'unknown';
  }
}

/** A question-set file in the form of `subsets.mjs`, for the fixture. */
function questionSetFile(sets: Record<string, string[]>): string {
  const file = join(tempDir('lme-answer-sets-'), 'sets.json');
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, sets }, null, 2));
  return file;
}

const SETS = {
  left: ['mini-multi-1', 'mini-single-1', 'mini-temporal-1_abs'],
  right: ['mini-temporal-1_abs', 'mini-update-1'],
  unused: ['mini-multi-2', 'mini-single-1'],
};
const IN_SETS: Record<string, string[]> = {
  'mini-single-1': ['left', 'unused'],
  'mini-multi-1': ['left'],
  'mini-temporal-1_abs': ['left', 'right'],
  'mini-update-1': ['right'],
};

/** The fixture with one more session of three long turns in one question, so that its context is above 4,000 characters. */
function fixtureWithALongHistory(): string {
  const copy = JSON.parse(JSON.stringify(fixture)) as Question[];
  const question = copy.find((row) => row.question_id === 'mini-multi-1')!;
  const words = Array.from({ length: 220 }, (_, index) => `note${index}`).join(' ');
  question.haystack_dates.push('2031/04/23 (Wed) 08:15');
  question.haystack_session_ids.push('mini-multi-1-s7');
  question.haystack_sessions.push(
    ['first', 'second', 'third'].map((name, index) => ({
      role: index === 1 ? 'assistant' : 'user',
      content: `zqxturnmark How many instruments did I buy this year? The ${name} list of instruments I did buy this year: ${words}. (ref mini-multi-1-s7-t${index + 1})`,
    })),
  );
  const file = join(tempDir('lme-answer-data-'), 'questions.json');
  writeFileSync(file, JSON.stringify(copy));
  return file;
}

interface CoreProtocol {
  ANSWER_SYSTEM_TEXT: string;
  ANSWER_PLAIN_SYSTEM_TEXT: string;
  SECOND_LOOK_SYSTEM_TEXT: string;
  ANSWER_PROTOCOL_VERSION: string;
  ANSWER_PROTOCOL_HASH: string;
}

let core: CoreProtocol;

beforeAll(async () => {
  const loaded = (await import('@novacortex/core')) as unknown as Partial<CoreProtocol>;
  expect(typeof loaded.ANSWER_SYSTEM_TEXT, 'missing functionality: the core does not export ANSWER_SYSTEM_TEXT').toBe('string');
  expect(typeof loaded.ANSWER_PROTOCOL_HASH, 'missing functionality: the core does not export ANSWER_PROTOCOL_HASH').toBe('string');
  core = loaded as CoreProtocol;
});

// ---------------------------------------------------------------------------
// A run without the new flags
// ---------------------------------------------------------------------------
describe('run.mjs without --answer', () => {
  let run: Run;

  beforeAll(async () => {
    run = await harnessRun([]);
  }, 300000);

  it('ends with exit 0 and answers every question', () => {
    expect(run.proc.code, run.proc.stderr).toBe(0);
    expect(run.file!.summary.n).toBe(fixture.length);
    expect(run.file!.summary.errors).toBe(0);
  });

  it('sends the reader requests of main: protocol v1, one call per question, 700 output tokens', () => {
    const readers = run.chats.filter((request) => request.body.max_tokens !== 4);
    expect(readers).toHaveLength(fixture.length);
    for (const question of fixture) {
      const mine = readers.filter((request) => request.user.endsWith(`\n\nQuestion: ${question.question}`));
      expect(mine, question.question_id).toHaveLength(1);
      const request = mine[0]!;
      expect(request.system).toBe(V1_SYSTEM);
      expect(request.user.startsWith(`Current date: ${question.question_date}\n\nRetrieved history:\n[1] [`)).toBe(true);
      expect(request.raw).toBe(
        JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            { role: 'system', content: V1_SYSTEM },
            { role: 'user', content: request.user },
          ],
          temperature: 0,
          max_tokens: 700,
        }),
      );
    }
  });

  it('sends the judge requests of main', () => {
    const judges = run.chats.filter((request) => request.body.max_tokens === 4);
    expect(judges).toHaveLength(fixture.length);
    for (const request of judges) {
      expect(request.system).toBe(JUDGE_SYSTEM);
      expect(request.user).toContain(`Response: ${REPLY_MARKER} harness answer`);
      expect(request.raw).toBe(
        JSON.stringify({
          model: 'gpt-4o',
          messages: [
            { role: 'system', content: JUDGE_SYSTEM },
            { role: 'user', content: request.user },
          ],
          temperature: 0,
          max_tokens: 4,
        }),
      );
    }
  });

  it('writes the file of main: no field of the answer service, the answers as before', () => {
    const config = run.file!.summary.config;
    for (const key of ['answer', 'answerNotes', 'answerProtocol', 'answerContextChars', 'commit', 'sourceHash', 'questionSet', 'sets', 'recordAnswers']) {
      expect(config, key).not.toHaveProperty(key);
    }
    expect(config).toHaveProperty('surrealUrl');
    expect(config).toHaveProperty('surrealUser');
    expect(config['protocol']).toBe('v1');
    expect(run.file!.summary).not.toHaveProperty('answerService');
    expect(run.file!.summary).not.toHaveProperty('perSet');
    for (const row of run.file!.records) {
      expect(row['hypothesis']).toBe(`${REPLY_MARKER} harness answer`);
      expect(row['correct']).toBe(true);
      for (const key of ['abstained', 'grounded', 'notesValid', 'notesDropped', 'secondLook', 'calls', 'contextChars', 'entriesLeftOut', 'sets']) {
        expect(row, key).not.toHaveProperty(key);
      }
    }
    expect(run.file!.summary.tokens.reader).toEqual({ in: fixture.length * TOKENS_IN, out: fixture.length * TOKENS_OUT });
  });
});

// ---------------------------------------------------------------------------
// --answer service
// ---------------------------------------------------------------------------
describe('run.mjs --answer service with --question-set', () => {
  let run: Run;
  let setFile: string;
  const selected = Object.keys(IN_SETS);

  beforeAll(async () => {
    setFile = questionSetFile(SETS);
    run = await harnessRun(['--answer', 'service', '--question-set', setFile, '--sets', 'left,right']);
  }, 300000);

  it('ends with exit 0 and answers the union of the named sets, each question once', () => {
    expect(run.proc.code, run.proc.stderr).toBe(0);
    expect(run.file!.summary.n).toBe(selected.length);
    expect(run.file!.summary.errors).toBe(0);
    expect(run.file!.records.map((row) => row.question_id).sort()).toEqual([...selected].sort());
  });

  it('sends reader requests with the system text of the core protocol', () => {
    const first = run.chats.filter((request) => request.body.max_tokens === 2000);
    const second = run.chats.filter((request) => request.body.max_tokens === SECOND_LOOK_TOKENS);
    const judges = run.chats.filter((request) => request.body.max_tokens === 4);
    expect(first).toHaveLength(selected.length);
    // Every refusal of a first call gets a second look: the one with a note and the one without.
    expect(second).toHaveLength(2);
    expect(judges).toHaveLength(selected.length);
    expect(first.length + second.length + judges.length).toBe(run.chats.length);
    for (const request of first) {
      expect(request.system).toBe(core.ANSWER_SYSTEM_TEXT);
      expect(request.system).not.toBe(V1_SYSTEM);
      expect(request.body.model).toBe('gpt-4o-mini');
    }
    for (const request of second) expect(request.system).toBe(core.SECOND_LOOK_SYSTEM_TEXT);
    for (const question of [POTTERY, REGATTA]) {
      const mine = second.filter((request) => request.user.includes(question.question));
      expect(mine, question.question_id).toHaveLength(1);
      // The second look gets the context of the first call and not only the entries of its notes.
      const before = first.find((request) => request.user.includes(question.question))!;
      const context = before.user.slice(before.user.indexOf('[1]'), before.user.lastIndexOf(question.question));
      expect(context.trim().length).toBeGreaterThan(100);
      expect(mine[0]!.user).toContain(context.trim());
    }
    for (const id of selected) {
      const question = fixture.find((row) => row.question_id === id)!;
      const mine = first.filter((request) => request.user.includes(question.question));
      expect(mine, id).toHaveLength(1);
      // The question date reaches the service as the current date.
      expect(mine[0]!.user).toContain(dayOf(question.question_date));
    }
  });

  it('sends no request that holds a question id or a question type', () => {
    expect(run.chats.length).toBeGreaterThan(0);
    for (const request of run.chats) {
      const text = withoutTurnRefs(request.raw);
      for (const question of fixture) expect(text, question.question_id).not.toContain(question.question_id);
      for (const type of QUESTION_TYPES) expect(text, type).not.toContain(type);
    }
  });

  it('writes the fields of the answer service into every record', () => {
    for (const row of run.file!.records) {
      for (const key of ['abstained', 'grounded', 'secondLook']) expect(typeof row[key], `${row.question_id} ${key}`).toBe('boolean');
      for (const key of ['notesValid', 'notesDropped', 'calls', 'contextChars', 'entriesLeftOut']) {
        expect(typeof row[key], `${row.question_id} ${key}`).toBe('number');
      }
      expect(row['contextChars'] as number).toBeGreaterThan(0);
      expect(row['entriesLeftOut']).toBe(0);
      // The results of the service fill the fields a record had before.
      expect(row.coverage!['default']!['returned'] as number).toBeGreaterThan(0);
      expect(row['retrievalMode']).toBe('hybrid');
      expect(typeof row['retrievalHit']).toBe('boolean');
      expect(typeof row['searchMs']).toBe('number');
      expect(row['contextTokensApprox'] as number).toBeGreaterThan(0);
      expect(row).not.toHaveProperty('error');
    }

    const pottery = record(run, POTTERY.question_id);
    expect(pottery['secondLook']).toBe(true);
    expect(pottery['calls']).toBe(2);
    expect(pottery['abstained']).toBe(false);
    expect(pottery['grounded']).toBe(true);
    expect(pottery['notesValid']).toBe(1);
    expect(pottery['hypothesis']).toBe(`${REPLY_MARKER} second look answer`);
    expect(pottery['correct']).toBe(false);

    expect(pottery['secondLookIncomplete']).toBe(false);

    const regatta = record(run, REGATTA.question_id);
    expect(regatta['abstained']).toBe(true);
    expect(regatta['secondLookIncomplete']).toBe(false);
    // A refusal without a note is checked by a second call as well.
    expect(regatta['secondLook']).toBe(true);
    expect(regatta['grounded']).toBe(false);
    expect(regatta['calls']).toBe(2);
    expect(regatta['notesValid']).toBe(0);
    expect(regatta['hypothesis']).toContain(REFUSAL);
    expect(regatta['correct']).toBe(true);

    for (const id of ['mini-multi-1', 'mini-update-1']) {
      const row = record(run, id);
      expect(row['abstained'], id).toBe(false);
      expect(row['grounded'], id).toBe(true);
      expect(row['secondLook'], id).toBe(false);
      expect(row['calls'], id).toBe(1);
      expect(row['notesValid'], id).toBe(1);
      expect(row['notesDropped'], id).toBe(0);
      expect(row['hypothesis'], id).toBe(`${REPLY_MARKER} first call answer`);
      expect(row['correct'], id).toBe(true);
    }
  });

  it('names in every record the sets of the file that hold its question', () => {
    for (const id of selected) expect(record(run, id)['sets'], id).toEqual(IN_SETS[id]);
  });

  it('writes the totals, the accuracy per named set and the protocol into the summary', () => {
    const summary = run.file!.summary;
    const chars = run.file!.records.reduce((sum, row) => sum + (row['contextChars'] as number), 0);
    const wideChars = run.file!.records.reduce((sum, row) => sum + ((row['secondLookContextChars'] as number | undefined) ?? 0), 0);
    expect(wideChars).toBeGreaterThan(0);
    expect(summary.answerService).toEqual({
      abstained: 1,
      grounded: 3,
      notesValid: 3,
      notesDropped: 0,
      secondLook: 2,
      secondLookIncomplete: 0,
      calls: 6,
      contextChars: chars,
      entriesLeftOut: 0,
      secondLookContexts: 2,
      secondLookContextChars: wideChars,
      secondLookEntriesLeftOut: 0,
      contextsCut: 0,
    });
    expect(Object.keys(summary.perSet)).toEqual(['left', 'right']);
    expect(summary.perSet.left.n).toBe(3);
    expect(summary.perSet.left.correct).toBe(2);
    expect(summary.perSet.left.accuracy).toBeCloseTo(2 / 3, 10);
    expect(summary.perSet.right).toEqual({ n: 2, correct: 2, accuracy: 1 });
    expect(summary.accuracy).toBeCloseTo(3 / 4, 10);

    const config = summary.config;
    expect(config['answer']).toBe('service');
    expect(config['answerNotes']).toBe('on');
    expect(config['answerContextChars']).toBe(60000);
    expect(config['answerProtocol']).toEqual({ version: core.ANSWER_PROTOCOL_VERSION, hash: core.ANSWER_PROTOCOL_HASH });
    expect(config['answerProtocol'].hash).toMatch(/^[0-9a-f]{64}$/);
    expect(config['questionSet']).toBe('sets.json');
    expect(config['sets']).toEqual(['left', 'right']);
    // The reader protocol of the harness did not run.
    expect(config).not.toHaveProperty('protocol');
    expect(summary).not.toHaveProperty('protocol');
  });

  it('counts no repeated reader call when every reply holds a text', () => {
    expect(run.file!.summary.readerRetries).toBe(0);
  });

  it('writes the context of the second look into the records where it ran, and into no other record', () => {
    for (const id of [POTTERY.question_id, REGATTA.question_id]) {
      const row = record(run, id);
      expect(typeof row['secondLookContextChars'], id).toBe('number');
      expect(row['secondLookContextChars'] as number, id).toBeGreaterThanOrEqual(row['contextChars'] as number);
      expect(row['secondLookEntriesLeftOut'], id).toBe(0);
      const wide = row.coverage!['secondLook']!;
      const first = row.coverage!['default']!;
      expect(wide['returned'] as number, id).toBeGreaterThanOrEqual(first['returned'] as number);
      expect(wide['answerTurnsHit'] as number, id).toBeGreaterThanOrEqual(first['answerTurnsHit'] as number);
    }
    for (const id of ['mini-multi-1', 'mini-update-1']) {
      const row = record(run, id);
      expect(row, id).not.toHaveProperty('secondLookContextChars');
      expect(row, id).not.toHaveProperty('secondLookEntriesLeftOut');
      expect(row.coverage!, id).not.toHaveProperty('secondLook');
    }
    const covered = run.file!.summary.coverage['secondLook']!;
    expect(covered['n'] + covered['nAbstention']).toBe(2);
  });

  it('counts the tokens of the second look in the reader counter', () => {
    const readerCalls = selected.length + 2;
    expect(run.file!.summary.tokens.reader).toEqual({ in: readerCalls * TOKENS_IN, out: readerCalls * TOKENS_OUT });
    expect(run.file!.summary.tokens.judge).toEqual({ in: selected.length * TOKENS_IN, out: selected.length * TOKENS_OUT });
  });

  it('names the source hash and the commit of the checkout in the public configuration', async () => {
    const printed = await runHarness(['--source-hash'], {});
    expect(printed.code, printed.stderr).toBe(0);
    const config = run.file!.summary.config;
    expect(config['sourceHash']).toBe(printed.stdout.trim());
    expect(config['commit']).toBe(gitHead());
    expect(config['commit']).toMatch(/^(?:[0-9a-f]{40}|unknown)$/);
  });
});

describe('run.mjs --answer service --record-answers off', () => {
  let run: Run;

  beforeAll(async () => {
    run = await harnessRun(['--answer', 'service', '--record-answers', 'off']);
  }, 300000);

  it('ends with exit 0 and judges every question', () => {
    expect(run.proc.code, run.proc.stderr).toBe(0);
    expect(run.file!.summary.n).toBe(fixture.length);
    expect(run.file!.summary.errors).toBe(0);
    for (const row of run.file!.records) expect(typeof row['correct'], row.question_id).toBe('boolean');
  });

  it('writes no answer text and no text of the data set', () => {
    expect(run.chats.some((request) => request.user.includes(REPLY_MARKER))).toBe(true);
    for (const marker of [REPLY_MARKER, REFUSAL, ...DATA_MARKERS]) {
      expect(run.text, marker).not.toContain(marker);
      expect(run.proc.stdout, marker).not.toContain(marker);
    }
    for (const row of run.file!.records) {
      expect(row, row.question_id).not.toHaveProperty('hypothesis');
      expect(typeof row['calls'], row.question_id).toBe('number');
    }
    expect(run.file!.summary.config['recordAnswers']).toBe('off');
  });

  it('leaves out what the harness read from the environment', () => {
    const config = run.file!.summary.config;
    for (const key of ['surrealUrl', 'surrealUser', 'surrealPass', 'llmModel']) expect(config, key).not.toHaveProperty(key);
    expect(run.file!.summary.models).not.toHaveProperty('llm');
    expect(run.file!.summary.models.reader).toBe('gpt-4o-mini');
    expect(config['answerProtocol']).toEqual({ version: core.ANSWER_PROTOCOL_VERSION, hash: core.ANSWER_PROTOCOL_HASH });
  });
});

describe('run.mjs --answer service --answer-notes off', () => {
  let run: Run;

  beforeAll(async () => {
    run = await harnessRun(['--answer', 'service', '--answer-notes', 'off', '--question-set', questionSetFile({ solo: ['mini-update-1'] }), '--sets', 'solo']);
  }, 300000);

  it('makes the plain call of the service: one call, 700 output tokens, no notes', () => {
    expect(run.proc.code, run.proc.stderr).toBe(0);
    expect(run.file!.records).toHaveLength(1);
    const readers = run.chats.filter((request) => request.body.max_tokens !== 4);
    expect(readers).toHaveLength(1);
    expect(readers[0]!.body.max_tokens).toBe(700);
    expect(readers[0]!.system).toBe(core.ANSWER_PLAIN_SYSTEM_TEXT);
    const row = run.file!.records[0]!;
    expect(row['calls']).toBe(1);
    expect(row['notesValid']).toBe(0);
    expect(row['secondLook']).toBe(false);
    expect(row['hypothesis']).toContain(`${REPLY_MARKER} harness answer`);
    expect(run.file!.summary.config['answerNotes']).toBe('off');
  });
});

// ---------------------------------------------------------------------------
// A reader that gives an empty reply
// ---------------------------------------------------------------------------
describe('run.mjs --answer service with a reader that gives an empty reply', () => {
  let run: Run;
  const ONCE = fixture.find((question) => question.question_id === 'mini-update-1')!;
  const ALWAYS = fixture.find((question) => question.question_id === 'mini-multi-1')!;
  const firstCalls = (question: Question) =>
    run.chats.filter((request) => request.body.max_tokens === 2000 && request.user.includes(question.question));

  beforeAll(async () => {
    let seen = 0;
    // The first call of one question gets an empty reply once, the first call of another one every time.
    const reply = (request: ChatRequest): string => {
      if (request.body.max_tokens === 2000 && request.user.includes(ALWAYS.question)) return '';
      if (request.body.max_tokens === 2000 && request.user.includes(ONCE.question)) {
        seen += 1;
        if (seen === 1) return '';
      }
      return scripted(request);
    };
    const setFile = questionSetFile({ trio: [ONCE.question_id, ALWAYS.question_id, REGATTA.question_id] });
    run = await harnessRun(['--answer', 'service', '--record-answers', 'off', '--question-set', setFile, '--sets', 'trio'], fixturePath, reply);
  }, 300000);

  it('sends the call once more after an empty reply, and the question is answered', () => {
    expect(run.proc.code, run.proc.stderr).toBe(0);
    const calls = firstCalls(ONCE);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.raw).toBe(calls[0]!.raw);
    const row = record(run, ONCE.question_id);
    expect(row).not.toHaveProperty('error');
    expect(row['calls']).toBe(1);
    expect(row['abstained']).toBe(false);
    expect(row['grounded']).toBe(true);
    expect(row['correct']).toBe(true);
  });

  it('ends a question with the error code of the reader when the repeated call gets an empty reply too', () => {
    expect(firstCalls(ALWAYS)).toHaveLength(2);
    const row = record(run, ALWAYS.question_id);
    expect(row['error']).toBe('reader');
    expect(row['correct']).toBe(false);
    expect(run.file!.summary.errors).toBe(1);
    expect(run.file!.summary.n).toBe(3);
  });

  it('counts the repeated calls in the summary and their tokens in the reader counter', () => {
    expect(firstCalls(REGATTA)).toHaveLength(1);
    expect(run.file!.summary.readerRetries).toBe(2);
    const readers = run.chats.filter((request) => request.body.max_tokens !== 4);
    // Two first calls each for the two questions with an empty reply, and the first call and the second look of the refusal.
    expect(readers).toHaveLength(6);
    expect(run.file!.summary.tokens.reader).toEqual({ in: readers.length * TOKENS_IN, out: readers.length * TOKENS_OUT });
  });
});

// ---------------------------------------------------------------------------
// A second look whose reply is cut off (K26-F-2)
// ---------------------------------------------------------------------------
describe('run.mjs --answer service with a second look whose reply is not complete', () => {
  let run: Run;
  const byId = (id: string) => fixture.find((question) => question.question_id === id)!;
  const CUT = byId('mini-single-1');
  const NO_LINE = byId('mini-multi-1');
  const AT_LIMIT = byId('mini-update-1');
  const WHOLE = byId('mini-multi-2');
  const PARTIAL = `${REPLY_MARKER} second look ans`;

  beforeAll(async () => {
    const reply = (request: ChatRequest): string | StubReply => {
      const limit = request.body.max_tokens;
      if (limit === 4) return 'yes';
      const note = `NOTES:\n- [1] "${quoteOfFirstEntry(request.user)}"`;
      // Every first call refuses with a valid note.
      if (limit === 2000) return `${note}\nANSWER: ${REFUSAL}`;
      if (limit !== SECOND_LOOK_TOKENS) return scripted(request);
      // The endpoint ends the reply at the output limit, in the middle of the answer.
      if (request.user.includes(CUT.question)) return { content: `${note}\nANSWER: ${PARTIAL}`, finish: 'length', out: SECOND_LOOK_TOKENS };
      // The reply ends before its answer line.
      if (request.user.includes(NO_LINE.question)) return { content: note, finish: 'stop' };
      // The endpoint reports no finish reason, and the reply has as many output tokens as the limit allows.
      if (request.user.includes(AT_LIMIT.question)) return { content: `${note}\nANSWER: ${PARTIAL}`, finish: null, out: SECOND_LOOK_TOKENS };
      return `${note}\nANSWER: ${REPLY_MARKER} second look answer`;
    };
    const ids = [CUT, NO_LINE, AT_LIMIT, WHOLE].map((question) => question.question_id);
    run = await harnessRun(['--answer', 'service', '--question-set', questionSetFile({ four: ids }), '--sets', 'four'], fixturePath, reply);
  }, 300000);

  it('keeps the refusal of the first call for a reply that is cut off or has no answer line', () => {
    expect(run.proc.code, run.proc.stderr).toBe(0);
    expect(run.file!.records).toHaveLength(4);
    for (const question of [CUT, NO_LINE, AT_LIMIT]) {
      const row = record(run, question.question_id);
      const id = question.question_id;
      expect(row, id).not.toHaveProperty('error');
      expect(row['calls'], id).toBe(2);
      expect(row['secondLook'], id).toBe(true);
      expect(row['secondLookIncomplete'], id).toBe(true);
      expect(row['abstained'], id).toBe(true);
      expect(row['grounded'], id).toBe(true);
      // The answer that is judged is the refusal, and no part of the second reply.
      expect(row['hypothesis'], id).toBe(REFUSAL);
      expect(row['hypothesis'], id).not.toContain(REPLY_MARKER);
    }
  });

  it('takes the answer of a second look that is complete, and counts the incomplete ones in the summary', () => {
    const row = record(run, WHOLE.question_id);
    expect(row['secondLook']).toBe(true);
    expect(row['secondLookIncomplete']).toBe(false);
    expect(row['abstained']).toBe(false);
    expect(row['hypothesis']).toBe(`${REPLY_MARKER} second look answer`);
    expect(run.file!.summary.answerService.secondLook).toBe(4);
    expect(run.file!.summary.answerService.secondLookIncomplete).toBe(3);
    expect(run.file!.summary.answerService.abstained).toBe(3);
    // No text of a reply that was not taken is in the file.
    expect(run.text).not.toContain('second look ans"');
  });
});

// ---------------------------------------------------------------------------
// The context cap and the free check
// ---------------------------------------------------------------------------
describe('run.mjs --answer service --retrieval-only --answer-context-chars 4000', () => {
  let run: Run;

  beforeAll(async () => {
    run = await harnessRun(['--answer', 'service', '--retrieval-only', '--answer-context-chars', '4000'], fixtureWithALongHistory());
  }, 300000);

  it('sends no request to the chat endpoint', () => {
    expect(run.proc.code, run.proc.stderr).toBe(0);
    expect(run.chats).toHaveLength(0);
    expect(run.embeddingCalls).toBeGreaterThan(0);
    expect(run.file!.summary.retrievalOnly).toBe(true);
    expect(run.file!.summary.errors).toBe(0);
  });

  it('writes contextChars and entriesLeftOut for every question, and no field of an answer', () => {
    expect(run.file!.records).toHaveLength(fixture.length);
    for (const row of run.file!.records) {
      expect(typeof row['contextChars'], row.question_id).toBe('number');
      expect(typeof row['entriesLeftOut'], row.question_id).toBe('number');
      expect(row['contextChars'] as number, row.question_id).toBeGreaterThan(0);
      expect(row['contextChars'] as number, row.question_id).toBeLessThanOrEqual(4000);
      expect(row.coverage!['default']!['returned'] as number).toBeGreaterThan(0);
      for (const key of ['hypothesis', 'correct', 'abstained', 'grounded', 'calls', 'secondLook', 'notesValid']) {
        expect(row, `${row.question_id} ${key}`).not.toHaveProperty(key);
      }
    }
  });

  it('writes for every question what a second look would read: its size, its entries left out and its coverage', () => {
    for (const row of run.file!.records) {
      expect(typeof row['secondLookContextChars'], row.question_id).toBe('number');
      expect(typeof row['secondLookEntriesLeftOut'], row.question_id).toBe('number');
      expect(row['secondLookContextChars'] as number, row.question_id).toBeGreaterThanOrEqual(row['contextChars'] as number);
      expect(row['secondLookContextChars'] as number, row.question_id).toBeLessThanOrEqual(4000);
      const wide = row.coverage!['secondLook']!;
      const first = row.coverage!['default']!;
      expect(wide['returned'] as number, row.question_id).toBeGreaterThanOrEqual(first['returned'] as number);
      expect(wide['answerTurnsHit'] as number, row.question_id).toBeGreaterThanOrEqual(first['answerTurnsHit'] as number);
      expect(wide['answerTurns'], row.question_id).toBe(first['answerTurns']);
    }
    const totals = run.file!.summary.answerService;
    expect(totals.secondLookContexts).toBe(fixture.length);
    expect(totals.secondLookContextChars).toBe(
      run.file!.records.reduce((sum, row) => sum + (row['secondLookContextChars'] as number), 0),
    );
    expect(totals.secondLookEntriesLeftOut).toBe(
      run.file!.records.reduce((sum, row) => sum + (row['secondLookEntriesLeftOut'] as number), 0),
    );
    const covered = run.file!.summary.coverage['secondLook']!;
    expect(covered['n'] + covered['nAbstention']).toBe(fixture.length);
    expect(covered['n']).toBe(run.file!.summary.coverage['default']!['n']);
  });

  it('counts a context as cut when the first call or the second look leaves an entry out', () => {
    const cut = run.file!.records.filter(
      (row) => (row['entriesLeftOut'] as number) > 0 || (row['secondLookEntriesLeftOut'] as number) > 0,
    );
    expect(run.file!.summary.answerService.contextsCut).toBe(cut.length);
    const long = record(run, 'mini-multi-1');
    expect(long['secondLookEntriesLeftOut'] as number).toBeGreaterThanOrEqual(long['entriesLeftOut'] as number);
  });

  it('the cap reaches the service: the record of the long history counts entries left out, and the summary counts the cut contexts', () => {
    const long = record(run, 'mini-multi-1');
    expect(long['entriesLeftOut'] as number).toBeGreaterThan(0);
    const cut = run.file!.records.filter(
      (row) => (row['entriesLeftOut'] as number) > 0 || (row['secondLookEntriesLeftOut'] as number) > 0,
    );
    expect(run.file!.summary.answerService.contextsCut).toBe(cut.length);
    expect(run.file!.summary.answerService.contextsCut).toBeGreaterThanOrEqual(1);
    expect(run.file!.summary.answerService.entriesLeftOut).toBe(
      run.file!.records.reduce((sum, row) => sum + (row['entriesLeftOut'] as number), 0),
    );
    expect(record(run, 'mini-update-1')['entriesLeftOut']).toBe(0);
    expect(run.file!.summary.config['answerContextChars']).toBe(4000);
    expect(run.file!.summary.config['answer']).toBe('service');
  });
});

// ---------------------------------------------------------------------------
// Flag combinations that end a run before it starts
// ---------------------------------------------------------------------------
describe('run.mjs refuses flag combinations before any request and before any ingest', () => {
  it('ends with exit 20', async () => {
    const setFile = questionSetFile(SETS);
    const foreign = questionSetFile({ left: ['mini-single-1', 'an-id-of-no-data-file'] });
    // A variant with the name under which the service writes the coverage of the second look.
    const taken = join(mkdtempSync(join(tmpdir(), 'lme-variants-')), 'variants.json');
    writeFileSync(taken, JSON.stringify({ default: {}, secondLook: { limit: 5 } }));
    const cases: Array<[string, string[]]> = [
      ['--answer service with --protocol', ['--answer', 'service', '--protocol', 'v2']],
      ['--answer service with --context-order chronological', ['--answer', 'service', '--event-time', 'on', '--context-order', 'chronological']],
      ['--question-set with --subset', ['--question-set', setFile, '--sets', 'left', '--subset', '2']],
      ['--question-set with --categories', ['--question-set', setFile, '--sets', 'left', '--categories', 'multi-session']],
      ['--answer-context-chars without --answer service', ['--answer-context-chars', '4000']],
      ['--answer-context-chars with --answer harness', ['--answer', 'harness', '--answer-context-chars', '4000']],
      ['--answer-context-chars without a number', ['--answer', 'service', '--answer-context-chars', 'many']],
      ['--answer service with a variant named secondLook', ['--answer', 'service', '--variants', taken]],
      ['an unknown --answer', ['--answer', 'oracle']],
      ['an unknown --answer-notes', ['--answer', 'service', '--answer-notes', 'maybe']],
      ['an unknown --record-answers', ['--record-answers', 'maybe']],
      ['--question-set without --sets', ['--question-set', setFile]],
      ['--sets without --question-set', ['--sets', 'left']],
      ['a set that the file does not have', ['--question-set', setFile, '--sets', 'left,nowhere']],
      ['an id that the data file does not hold', ['--question-set', foreign, '--sets', 'left']],
      ['a question-set file that cannot be read', ['--question-set', join(tmpdir(), 'no-such-question-set.json'), '--sets', 'left']],
    ];
    for (const [label, flags] of cases) {
      const run = await harnessRun(['--retrieval-only', ...flags]);
      expect(run.proc.code, `${label}: ${run.proc.stderr}`).toBe(20);
      expect(run.proc.stderr, label).toContain('harness error');
      expect(run.chats, label).toHaveLength(0);
      expect(run.embeddingCalls, label).toBe(0);
      expect(run.file, label).toBeNull();
      expect(run.stored, label).toBe(false);
      for (const marker of DATA_MARKERS) expect(run.proc.stderr, label).not.toContain(marker);
    }
  }, 300000);
});

// ---------------------------------------------------------------------------
// The source hash
// ---------------------------------------------------------------------------
interface HarnessModule {
  sourceHash?: (root?: string) => string;
}

describe('run.mjs --source-hash', () => {
  it('prints 64 hexadecimal characters, the same on a second call, without a data set and without a key', async () => {
    const first = await runHarness(['--source-hash'], {});
    const second = await runHarness(['--source-hash'], {});
    expect(first.code, first.stderr).toBe(0);
    expect(second.code, second.stderr).toBe(0);
    expect(first.stdout.trim()).toMatch(/^[0-9a-f]{64}$/);
    expect(first.stdout.trim().length).toBe(64);
    expect(second.stdout).toBe(first.stdout);
  }, 60000);

  it('is the hash of the exported function for the checkout', async () => {
    const harness = (await import('../../scripts/benchmark/longmemeval/run.mjs')) as unknown as HarnessModule;
    expect(typeof harness.sourceHash, 'missing functionality: run.mjs does not export sourceHash').toBe('function');
    const printed = await runHarness(['--source-hash'], {});
    expect(harness.sourceHash!()).toBe(printed.stdout.trim());
    expect(harness.sourceHash!(repoRoot)).toBe(printed.stdout.trim());
  }, 60000);

  describe('on a temporary copy of a small file tree', () => {
    const MEASURED = [
      'packages/core/src/index.ts',
      'packages/core/src/services/answer/protocol.ts',
      'scripts/benchmark/longmemeval/run.mjs',
      'scripts/benchmark/longmemeval/context.mjs',
      'scripts/benchmark/longmemeval/subsets/lane-gates.json',
    ];
    const OUTSIDE = [
      'README.md',
      'packages/core/package.json',
      'packages/core/dist/index.js',
      'packages/shell/src/main.ts',
      'scripts/benchmark/longmemeval/README.md',
      'scripts/benchmark/longmemeval/results-substrate-lane.json',
      'scripts/benchmark/longmemeval/gates/K.26.json',
      'scripts/benchmark/longmemeval/subsets/other.json',
      // An `.mjs` file below the harness directory is not measured: only its direct children are.
      'scripts/benchmark/longmemeval/tools/helper.mjs',
      'scripts/benchmark/other/run.mjs',
    ];
    let root: string;
    let sourceHash: (root?: string) => string;

    function write(relative: string, content: string): void {
      const file = join(root, relative);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }

    /** The definition of the hash, written out: path, a zero byte, the length in bytes, a zero byte, the bytes. */
    function expectedHash(paths: string[]): string {
      const hash = createHash('sha256');
      for (const relative of [...paths].sort()) {
        const bytes = readFileSync(join(root, relative));
        hash.update(relative, 'utf8');
        hash.update('\0', 'utf8');
        hash.update(String(bytes.length), 'utf8');
        hash.update('\0', 'utf8');
        hash.update(bytes);
      }
      return hash.digest('hex');
    }

    beforeAll(async () => {
      const harness = (await import('../../scripts/benchmark/longmemeval/run.mjs')) as unknown as HarnessModule;
      expect(typeof harness.sourceHash, 'missing functionality: run.mjs does not export sourceHash').toBe('function');
      sourceHash = harness.sourceHash!;
      root = tempDir('lme-answer-tree-');
      for (const relative of [...MEASURED, ...OUTSIDE]) write(relative, `content of ${relative}\n`);
    });

    it('is the SHA-256 over the paths and the bytes of the measured files, in the order of the paths', () => {
      expect(sourceHash(root)).toBe(expectedHash(MEASURED));
      expect(sourceHash(root)).toMatch(/^[0-9a-f]{64}$/);
      expect(sourceHash(root)).toBe(sourceHash(root));
    });

    it('gives another hash when one measured file has one more byte', () => {
      const seen = new Set<string>([sourceHash(root)]);
      for (const relative of MEASURED) {
        appendFileSync(join(root, relative), 'x');
        const next = sourceHash(root);
        expect(seen.has(next), relative).toBe(false);
        expect(next).toBe(expectedHash(MEASURED));
        seen.add(next);
      }
      expect(seen.size).toBe(MEASURED.length + 1);
    });

    it('gives the same hash when a file outside the measured set changes', () => {
      const before = sourceHash(root);
      for (const relative of OUTSIDE) {
        appendFileSync(join(root, relative), 'changed\n');
        expect(sourceHash(root), relative).toBe(before);
      }
      write('scripts/benchmark/longmemeval/notes.txt', 'a new file that is not measured\n');
      write('scripts/benchmark/longmemeval/deeper/again/tool.mjs', 'a new file that is not measured\n');
      expect(sourceHash(root)).toBe(before);
    });

    it('gives another hash when a measured file gets another path or a new measured file appears', () => {
      const before = sourceHash(root);
      renameSync(join(root, 'scripts/benchmark/longmemeval/context.mjs'), join(root, 'scripts/benchmark/longmemeval/contexts.mjs'));
      const renamed = sourceHash(root);
      expect(renamed).not.toBe(before);
      write('packages/core/src/services/answer/notes.ts', 'a new measured file\n');
      expect(sourceHash(root)).not.toBe(renamed);
      expect(sourceHash(root)).not.toBe(before);
    });
  });
});
