/**
 * K.27: the LongMemEval harness answers through the answer service of the
 * core, with and without a decomposition of the question.
 *
 * run.mjs is started as a child process against the synthetic data set in
 * fixtures/lme-mini. The child gets the address of one local endpoint that is
 * defined in this file: it embeds with the vector function of the embedding
 * stub of K.18 and it is a fake of the chat endpoint that records every
 * request and counts tokens. The calls are told apart by their output limit:
 * 4 is the judge, 700 the reader of the harness, 2,000 the answer call of the
 * service and 200 its plan call.
 *
 *   --answer service              the answer comes from the answer service
 *   --answer-decompose <value>    off, auto or always; needs --answer service
 *   --answer-context-chars <n>    the context cap of the service
 *   --question-set, --sets        the questions are the union of named sets
 *   --record-answers off          a file without answer text (a gate record)
 *   --source-hash                 the hash of the measured files
 *
 * The questions, answers, turns and replies are written for the test. No test
 * reaches a network.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stubVector } from './fixtures/lme-embedding-stub.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const harnessDir = join(repoRoot, 'scripts/benchmark/longmemeval');
const runScript = join(harnessDir, 'run.mjs');
const laneGatesPath = join(harnessDir, 'subsets/lane-gates.json');
const fixturePath = fileURLToPath(new URL('./fixtures/lme-mini/questions.json', import.meta.url));

const REFUSAL = 'I do not have that information in my memory.';
const DATA_MARKERS = ['zqxquestionmark', 'zqxanswermark', 'zqxturnmark'];
const REPLY_MARKER = 'zqxreplymark';
const SUB_QUERY_MARKER = 'zqxsubquerymark';
const FAILURE_MARKER = 'zqxfailuremark';

const JUDGE_TOKENS = 4;
const HARNESS_READER_TOKENS = 700;
const ANSWER_TOKENS = 2000;
const PLAN_TOKENS = 200;

/** The question types of the data set. No request to the reader may name one. */
const QUESTION_TYPES = [
  'single-session-user',
  'single-session-assistant',
  'single-session-preference',
  'multi-session',
  'temporal-reasoning',
  'knowledge-update',
];

// The published protocol v1, as tests/benchmark/lme-protocol.test.ts holds it.
const V1_SYSTEM = `You are a helpful assistant answering questions from retrieved excerpts of your past conversation history with the user. Follow this protocol strictly:
1. EVIDENCE FIRST: before answering, identify and quote (briefly) the exact excerpt sentence(s) that support your answer, including any dates in [brackets].
2. DATES: anchor all time arithmetic to the explicit dates in the excerpts and the current date given below. Compute durations/orderings from those dates only — show the subtraction.
3. COUNTING: for "how many/which all" questions, first enumerate every distinct matching item from the excerpts as a list (no duplicates, only items matching the question's scope), then count the list.
4. UPDATES: if excerpts give conflicting values for the same fact, the value from the LATER date is the current one — answer with the newest value.
5. NO OUTSIDE KNOWLEDGE: never fill gaps with typical/estimated real-world values. If the excerpts do not contain the needed fact, reply exactly: "I do not have that information in my memory."
6. Finish with a line "Answer: <concise final answer>".`;

interface Question {
  question_id: string;
  question_type: string;
  question: string;
  question_date: string;
  [key: string]: unknown;
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Question[];
const byId = (id: string): Question => fixture.find((question) => question.question_id === id)!;
const POTTERY = byId('mini-single-1');
const INSTRUMENTS = byId('mini-multi-1');
const REGATTA = byId('mini-temporal-1_abs');
const CITY = byId('mini-update-1');
const LANGUAGES = byId('mini-multi-2');

// ---------------------------------------------------------------------------
// One local endpoint: embeddings of the K.18 stub and a fake chat
// ---------------------------------------------------------------------------
interface ChatBody {
  model?: string;
  max_tokens?: number;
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

const SUB_QUERIES = [`${SUB_QUERY_MARKER} the first part of what is asked`, `${SUB_QUERY_MARKER} the second part of what is asked`];

/** Reader names that make the fake endpoint answer an answer call with an empty reply first, or with a reply cut at the output limit. */
const READER_EMPTY_ONCE = 'reader-empty-once';
const READER_CUT = 'reader-cut';

/** The finish reason of a reply: `length` for the answer calls of the reader that is cut. */
function finishReason(request: ChatRequest): string {
  return request.body.model === READER_CUT && request.body.max_tokens === ANSWER_TOKENS ? 'length' : 'stop';
}

/** A reply text, or an HTTP status for a call that fails. `earlier` counts the answer calls of this reader before this one. */
function scripted(request: ChatRequest, earlier = 0): string | number {
  const limit = request.body.max_tokens;
  if (limit === ANSWER_TOKENS && request.body.model === READER_EMPTY_ONCE && earlier === 0) return '';
  if (limit === JUDGE_TOKENS) return 'yes';
  if (limit === PLAN_TOKENS) {
    if (request.user.includes('pottery bowl')) return 'I would look for the glaze.';
    if (request.user.includes('Which city')) return JSON.stringify({ needed: false, queries: [] });
    return JSON.stringify({ needed: true, queries: SUB_QUERIES });
  }
  if (limit === ANSWER_TOKENS) {
    if (request.user.includes('Which city')) return 400;
    if (request.user.includes('varnish the rowing boat')) return `NOTES: none\nANSWER: ${REFUSAL}`;
    if (request.user.includes('How many instruments')) {
      return `NOTES:\n- [1] "${quoteOfFirstEntry(request.user)}" => one item\nCOMPUTE: 1 item\nANSWER: ${REPLY_MARKER} counted answer`;
    }
    return `NOTES:\n- [1] "${quoteOfFirstEntry(request.user)}"\nANSWER: ${REPLY_MARKER} service answer`;
  }
  return `Answer: ${REPLY_MARKER} harness answer`;
}

async function startEndpoint(): Promise<Endpoint> {
  const endpoint: Endpoint = { url: '', chats: [], stop: async () => {} };
  const server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://stub.invalid').pathname.replace(/\/+$/, '');
      const raw = await readBody(req);
      const send = (status: number, payload: unknown) => {
        const text = JSON.stringify(payload);
        res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }).end(text);
      };
      if (path === '/embeddings') {
        const given = (JSON.parse(raw) as { input?: unknown }).input;
        const texts = (Array.isArray(given) ? given : [given]).map((text) => String(text ?? ''));
        send(200, { object: 'list', data: texts.map((text, index) => ({ object: 'embedding', index, embedding: stubVector(text) })) });
        return;
      }
      const body = JSON.parse(raw) as ChatBody;
      const request: ChatRequest = {
        raw,
        body,
        system: body.messages?.find((message) => message.role === 'system')?.content ?? '',
        user: body.messages?.find((message) => message.role === 'user')?.content ?? '',
      };
      const earlier = endpoint.chats.filter((chat) => chat.body.max_tokens === ANSWER_TOKENS && chat.body.model === body.model).length;
      endpoint.chats.push(request);
      const reply = scripted(request, earlier);
      if (typeof reply === 'number') {
        send(reply, { error: { message: `${FAILURE_MARKER} the fake refuses this call` } });
        return;
      }
      send(200, {
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: finishReason(request) }],
        usage: { prompt_tokens: TOKENS_IN, completion_tokens: TOKENS_OUT, total_tokens: TOKENS_IN + TOKENS_OUT },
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

function runHarness(args: string[], env: Record<string, string> = {}): Promise<Proc> {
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
async function harnessRun(flags: string[]): Promise<Run> {
  const endpoint = await startEndpoint();
  try {
    const dir = tempDir('lme-decompose-run-');
    const out = join(dir, 'out.json');
    const proc = await runHarness(
      ['--data', fixturePath, '--data-dir', join(dir, 'store'), '--mode', 'substrate', '--embedding', 'env', '--out', out, ...flags],
      { OPENAI_BASE_URL: endpoint.url, OPENAI_API_KEY: 'stub-key' },
    );
    const text = existsSync(out) ? readFileSync(out, 'utf8') : '';
    return {
      proc,
      text,
      file: (text ? JSON.parse(text) : null) as OutFile | null,
      chats: endpoint.chats.slice(),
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

const withLimit = (run: Run, limit: number): ChatRequest[] => run.chats.filter((chat) => chat.body.max_tokens === limit);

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
  const file = join(tempDir('lme-decompose-sets-'), 'sets.json');
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, sets }, null, 2));
  return file;
}

const SETS = {
  left: ['mini-multi-1', 'mini-single-1', 'mini-temporal-1_abs'],
  right: ['mini-temporal-1_abs', 'mini-update-1'],
  unused: ['mini-multi-2', 'mini-single-1'],
};

/**
 * The source hash as the README defines it: every file under
 * packages/core/src, the .mjs files that are direct children of the harness
 * directory, and subsets/lane-gates.json; sorted by their path relative to the
 * repository; per file the path, a zero byte, the length in bytes, a zero
 * byte and the bytes.
 */
function expectedSourceHash(): string {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  walk(join(repoRoot, 'packages/core/src'));
  for (const entry of readdirSync(harnessDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.mjs')) files.push(join(harnessDir, entry.name));
  }
  if (existsSync(laneGatesPath)) files.push(laneGatesPath);
  const rows = files
    .map((file) => ({ file, name: relative(repoRoot, file).split(sep).join('/') }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const hash = createHash('sha256');
  for (const row of rows) {
    const bytes = readFileSync(row.file);
    hash.update(row.name, 'utf8');
    hash.update('\0', 'utf8');
    hash.update(String(bytes.length), 'utf8');
    hash.update('\0', 'utf8');
    hash.update(bytes);
  }
  return hash.digest('hex');
}

interface CoreProtocol {
  ANSWER_SYSTEM_TEXT: string;
  ANSWER_PROTOCOL_VERSION: string;
  ANSWER_PROTOCOL_HASH: string;
  QUERY_PLAN_SYSTEM_TEXT: string;
  QUERY_PLAN_HASH: string;
}

let core: CoreProtocol;
let printedHash = '';

// The first thing a run of this ticket can do without a data set. A harness
// without the ticket prints its usage here, and every test of the file fails
// at this place.
beforeAll(async () => {
  const proc = await runHarness(['--source-hash']);
  printedHash = proc.stdout.trim();
  expect(proc.code, 'missing functionality: run.mjs has no flag --source-hash').toBe(0);
  expect(printedHash, 'missing functionality: run.mjs --source-hash prints no hash').toMatch(/^[0-9a-f]{64}$/);
  const loaded = (await import('@novacortex/core')) as unknown as Partial<CoreProtocol>;
  expect(typeof loaded.ANSWER_SYSTEM_TEXT, 'missing functionality: the core does not export ANSWER_SYSTEM_TEXT').toBe('string');
  expect(typeof loaded.QUERY_PLAN_SYSTEM_TEXT, 'missing functionality: the core does not export QUERY_PLAN_SYSTEM_TEXT').toBe('string');
  core = loaded as CoreProtocol;
}, 120000);

// ---------------------------------------------------------------------------
describe('run.mjs without the new flags', () => {
  let run: Run;

  beforeAll(async () => {
    run = await harnessRun([]);
  }, 300000);

  it('ends with exit 0 and answers every question', () => {
    expect(run.proc.code).toBe(0);
    expect(run.file!.records).toHaveLength(fixture.length);
    expect(run.file!.records.every((row) => row['error'] === undefined)).toBe(true);
  });

  it('sends the requests of before: protocol v1, one reader call of 700 output tokens and one judge call per question', () => {
    const readers = withLimit(run, HARNESS_READER_TOKENS);
    const judges = withLimit(run, JUDGE_TOKENS);
    expect(readers).toHaveLength(fixture.length);
    expect(judges).toHaveLength(fixture.length);
    expect(run.chats).toHaveLength(2 * fixture.length);
    expect(withLimit(run, PLAN_TOKENS)).toHaveLength(0);
    expect(withLimit(run, ANSWER_TOKENS)).toHaveLength(0);
    for (const request of readers) {
      expect(request.system).toBe(V1_SYSTEM);
      expect(request.user.startsWith('Current date: ')).toBe(true);
      expect(request.user).toContain('\n\nRetrieved history:\n[1] ');
    }
    for (const question of fixture) {
      const own = readers.filter((request) => request.user.endsWith(`\n\nQuestion: ${question.question}`));
      expect(own, `reader call of ${question.question_id}`).toHaveLength(1);
      expect(own[0]!.user.startsWith(`Current date: ${question.question_date}\n\nRetrieved history:\n`)).toBe(true);
    }
  });

  it('writes the file of before: no field of the answer service and no field of a gate record', () => {
    const { summary, records } = run.file!;
    for (const key of ['answer', 'answerDecompose', 'answerProtocol', 'answerContextChars', 'commit', 'sourceHash', 'questionSet', 'sets', 'recordAnswers']) {
      expect(summary.config[key], `config.${key}`).toBeUndefined();
    }
    expect(summary['answerService']).toBeUndefined();
    expect(summary['perSet']).toBeUndefined();
    expect(summary.config['protocol']).toBe('v1');
    expect(summary['protocol']).toBe('v1');
    for (const row of records) {
      for (const key of ['planCalled', 'decomposed', 'subQueries', 'computed', 'notesValid', 'abstained', 'calls', 'contextChars', 'sets']) {
        expect(row[key], `${row.question_id}.${key}`).toBeUndefined();
      }
      expect(row['hypothesis']).toBe(`${REPLY_MARKER} harness answer`);
      expect(row['correct']).toBe(true);
    }
    expect(summary['tokens']).toEqual({
      reader: { in: TOKENS_IN * fixture.length, out: TOKENS_OUT * fixture.length },
      judge: { in: TOKENS_IN * fixture.length, out: TOKENS_OUT * fixture.length },
    });
  });
});

// ---------------------------------------------------------------------------
describe('run.mjs --answer service --answer-decompose always, as a gate record over named sets', () => {
  let run: Run;

  beforeAll(async () => {
    run = await harnessRun([
      '--answer', 'service',
      '--answer-decompose', 'always',
      '--question-set', questionSetFile(SETS),
      '--sets', 'left,right',
      '--record-answers', 'off',
    ]);
  }, 300000);

  it('ends with exit 0 and runs the union of the named sets, each question once', () => {
    expect(run.proc.code).toBe(0);
    expect(run.file!.records.map((row) => row.question_id).sort()).toEqual(
      ['mini-multi-1', 'mini-single-1', 'mini-temporal-1_abs', 'mini-update-1'],
    );
    expect(record(run, 'mini-single-1')['sets']).toEqual(['left', 'unused']);
    expect(record(run, 'mini-temporal-1_abs')['sets']).toEqual(['left', 'right']);
    expect(record(run, 'mini-update-1')['sets']).toEqual(['right']);
  });

  it('makes one plan call per question: the plan text of the core, the question as the user text, 200 output tokens', () => {
    const plans = withLimit(run, PLAN_TOKENS);
    expect(plans).toHaveLength(4);
    for (const question of [POTTERY, INSTRUMENTS, REGATTA, CITY]) {
      const own = plans.filter((request) => request.user === question.question);
      expect(own, `plan call of ${question.question_id}`).toHaveLength(1);
      expect(own[0]!.system).toBe(core.QUERY_PLAN_SYSTEM_TEXT);
    }
  });

  it('sends no plan request that holds a question id, a question type, a date or a stored turn', () => {
    for (const request of withLimit(run, PLAN_TOKENS)) {
      for (const question of fixture) expect(request.raw).not.toContain(question.question_id);
      for (const type of QUESTION_TYPES) expect(request.raw).not.toContain(type);
      expect(request.raw).not.toContain('zqxturnmark');
      expect(request.raw).not.toContain('zqxanswermark');
      expect(request.raw).not.toContain('2031');
      expect(request.raw).not.toContain('mini-');
    }
  });

  it('sends answer requests with the system text of the core and neither an id nor a type of a question', () => {
    const answers = withLimit(run, ANSWER_TOKENS);
    expect(answers).toHaveLength(4);
    expect(withLimit(run, HARNESS_READER_TOKENS)).toHaveLength(0);
    for (const request of answers) {
      expect(request.system).toBe(core.ANSWER_SYSTEM_TEXT);
      const text = withoutTurnRefs(request.raw);
      for (const question of fixture) expect(text).not.toContain(question.question_id);
      for (const type of QUESTION_TYPES) expect(text).not.toContain(type);
      expect(request.user).not.toContain(SUB_QUERY_MARKER);
    }
    const instruments = answers.find((request) => request.user.endsWith(`Question: ${INSTRUMENTS.question}`))!;
    expect(instruments.user.startsWith(`Current date: ${INSTRUMENTS.question_date.slice(0, 10).replace(/\//g, '-')}\n\nEntries:\n[1] `)).toBe(true);
  });

  it('writes the new fields into every answered record: a number for the sub-queries and no query text', () => {
    expect(record(run, 'mini-multi-1')).toMatchObject({
      planCalled: true,
      decomposed: true,
      subQueries: 2,
      computed: true,
      notesValid: 1,
      notesDropped: 0,
      abstained: false,
      calls: 2,
      correct: true,
    });
    expect(record(run, 'mini-single-1')).toMatchObject({
      planCalled: true,
      decomposed: false,
      subQueries: 0,
      computed: false,
      notesValid: 1,
      abstained: false,
      calls: 2,
    });
    expect(record(run, 'mini-temporal-1_abs')).toMatchObject({
      planCalled: true,
      decomposed: true,
      subQueries: 2,
      computed: false,
      notesValid: 0,
      abstained: true,
      calls: 2,
    });
    for (const row of run.file!.records.filter((entry) => entry['error'] === undefined)) {
      expect(typeof row['contextChars']).toBe('number');
      expect(row['contextChars'] as number).toBeGreaterThan(0);
      expect(row['entriesLeftOut']).toBe(0);
    }
    expect(run.text).not.toContain(SUB_QUERY_MARKER);
  });

  it('writes the code of a failed reader call, and its message to the standard error stream only', () => {
    const failed = record(run, 'mini-update-1');
    expect(failed['error']).toBe('reader');
    expect(failed['correct']).toBe(false);
    expect(failed['planCalled']).toBeUndefined();
    expect(run.text).not.toContain(FAILURE_MARKER);
    expect(run.proc.stderr).toContain(FAILURE_MARKER);
  });

  it('writes the totals and the accuracy per named set into the summary', () => {
    const { summary } = run.file!;
    expect(summary['answerService']).toMatchObject({
      planCalls: 3,
      decomposed: 2,
      subQueries: 4,
      computed: 1,
      notesValid: 2,
      notesDropped: 0,
      abstained: 1,
      calls: 6,
      entriesLeftOut: 0,
      contextsCut: 0,
    });
    expect(summary['perSet']).toEqual({
      left: { n: 3, correct: 3, accuracy: 1 },
      right: { n: 2, correct: 1, accuracy: 0.5 },
    });
    expect(summary['errors']).toBe(1);
  });

  it('counts the tokens of the plan calls in the reader counter', () => {
    // Four plan calls and three answer calls with a reply; the failed call has no usage.
    expect(run.file!.summary['tokens']).toEqual({
      reader: { in: TOKENS_IN * 7, out: TOKENS_OUT * 7 },
      judge: { in: TOKENS_IN * 3, out: TOKENS_OUT * 3 },
    });
  });

  it('names the flags, the protocol, the commit and the source hash in the public configuration', () => {
    const { config } = run.file!.summary;
    expect(config['answer']).toBe('service');
    expect(config['answerDecompose']).toBe('always');
    expect(config['recordAnswers']).toBe('off');
    expect(config['sets']).toEqual(['left', 'right']);
    expect(config['answerProtocol']).toEqual({
      version: core.ANSWER_PROTOCOL_VERSION,
      hash: core.ANSWER_PROTOCOL_HASH,
      planHash: core.QUERY_PLAN_HASH,
    });
    expect(config['commit']).toBe(gitHead());
    expect(config['sourceHash']).toBe(printedHash);
    expect(config['protocol']).toBeUndefined();
  });

  it('is a gate record: no answer text, no text of the data set, no value read from the environment', () => {
    for (const marker of [...DATA_MARKERS, REPLY_MARKER]) expect(run.text).not.toContain(marker);
    expect(run.text).not.toContain(REFUSAL);
    expect(run.text).not.toContain('stub-key');
    expect(run.text).not.toContain('127.0.0.1');
    const { config } = run.file!.summary;
    expect(config['surrealUrl']).toBeUndefined();
    expect(config['surrealUser']).toBeUndefined();
    expect(config['llmModel']).toBeUndefined();
    for (const row of run.file!.records) expect(row['hypothesis']).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
describe('run.mjs --answer service --answer-decompose auto', () => {
  let run: Run;

  beforeAll(async () => {
    run = await harnessRun(['--answer', 'service', '--answer-decompose', 'auto', '--categories', 'multi-session']);
  }, 300000);

  it('makes the plan call only for the question with a cue', () => {
    expect(run.proc.code).toBe(0);
    const plans = withLimit(run, PLAN_TOKENS);
    expect(plans.map((request) => request.user)).toEqual([INSTRUMENTS.question]);
    expect(record(run, 'mini-multi-1')).toMatchObject({ planCalled: true, decomposed: true, subQueries: 2, calls: 2, computed: true });
    expect(record(run, 'mini-multi-2')).toMatchObject({ planCalled: false, decomposed: false, subQueries: 0, calls: 1, computed: false });
    expect(run.file!.summary['answerService']).toMatchObject({ planCalls: 1, decomposed: 1, subQueries: 2, calls: 3 });
    expect(run.file!.summary.config['answerDecompose']).toBe('auto');
  });

  it('keeps the answer text in a file that is no gate record', () => {
    expect(record(run, 'mini-multi-1')['hypothesis']).toBe(`${REPLY_MARKER} counted answer`);
    expect(record(run, 'mini-multi-2')['hypothesis']).toBe(`${REPLY_MARKER} service answer`);
    expect(run.text).not.toContain(SUB_QUERY_MARKER);
    expect(withLimit(run, ANSWER_TOKENS).find((request) => request.user.endsWith(`Question: ${LANGUAGES.question}`))).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
describe('run.mjs with the reader of the harness over a named set, as a gate record', () => {
  let run: Run;

  beforeAll(async () => {
    run = await harnessRun(['--protocol', 'v2', '--question-set', questionSetFile(SETS), '--sets', 'left', '--record-answers', 'off']);
  }, 300000);

  it('answers the questions of the set with the reader of the harness and calls neither the plan nor the answer service', () => {
    expect(run.proc.code).toBe(0);
    expect(run.file!.records.map((row) => row.question_id).sort()).toEqual([...SETS.left].sort());
    expect(withLimit(run, HARNESS_READER_TOKENS)).toHaveLength(3);
    expect(withLimit(run, JUDGE_TOKENS)).toHaveLength(3);
    expect(withLimit(run, PLAN_TOKENS)).toHaveLength(0);
    expect(withLimit(run, ANSWER_TOKENS)).toHaveLength(0);
    for (const row of run.file!.records) {
      expect(row['planCalled']).toBeUndefined();
      expect(row['notesValid']).toBeUndefined();
      expect(typeof row['correct']).toBe('boolean');
    }
    expect(run.file!.summary['answerService']).toBeUndefined();
    expect(run.file!.summary['perSet']).toEqual({ left: { n: 3, correct: 3, accuracy: 1 } });
  });

  it('is a gate record that names the reader protocol, the commit and the source hash', () => {
    const { config } = run.file!.summary;
    expect(config['protocol']).toBe('v2');
    expect(config['answer']).toBeUndefined();
    expect(config['answerProtocol']).toBeUndefined();
    expect(config['recordAnswers']).toBe('off');
    expect(config['sets']).toEqual(['left']);
    expect(config['commit']).toBe(gitHead());
    expect(config['sourceHash']).toBe(printedHash);
    expect(config['surrealUrl']).toBeUndefined();
    for (const marker of [...DATA_MARKERS, REPLY_MARKER]) expect(run.text).not.toContain(marker);
    expect(run.text).not.toContain('stub-key');
    expect(run.text).not.toContain('127.0.0.1');
    for (const row of run.file!.records) expect(row['hypothesis']).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
describe('run.mjs --answer service with an endpoint that gives an empty reply or a cut reply', () => {
  const one = (reader: string): string[] => [
    '--answer', 'service',
    '--reader', reader,
    '--question-set', questionSetFile({ only: ['mini-multi-2'] }),
    '--sets', 'only',
  ];

  it('sends a call without a reply once more, counts it in readerRetries, and the service sees one call', async () => {
    const run = await harnessRun(one(READER_EMPTY_ONCE));
    expect(run.proc.code).toBe(0);
    // Two requests of the harness for one call of the service. The product port sends a call once.
    expect(withLimit(run, ANSWER_TOKENS)).toHaveLength(2);
    expect(record(run, 'mini-multi-2')).toMatchObject({ calls: 1, notesValid: 1, correct: true });
    expect(record(run, 'mini-multi-2')['error']).toBeUndefined();
    expect(run.file!.summary['readerRetries']).toBe(1);
    expect(run.file!.summary['errors']).toBe(0);
    // Both requests are in the reader counter.
    expect(run.file!.summary['tokens'].reader).toEqual({ in: 2 * TOKENS_IN, out: 2 * TOKENS_OUT });
  }, 300000);

  it('takes a reply that ended at the output limit as an error of the reader, not as an answer', async () => {
    const run = await harnessRun([...one(READER_CUT), '--record-answers', 'off']);
    expect(run.proc.code).toBe(0);
    expect(withLimit(run, ANSWER_TOKENS)).toHaveLength(1);
    expect(withLimit(run, JUDGE_TOKENS)).toHaveLength(0);
    const row = record(run, 'mini-multi-2');
    expect(row).toMatchObject({ error: 'reader', correct: false });
    expect(row['notesValid']).toBeUndefined();
    expect(run.file!.summary['errors']).toBe(1);
    expect(run.file!.summary['readerRetries']).toBe(0);
    expect(run.proc.stderr).toContain('no complete reply');
    expect(run.text).not.toContain(REPLY_MARKER);
  }, 300000);
});

// ---------------------------------------------------------------------------
describe('run.mjs --answer service --retrieval-only --answer-context-chars 2000', () => {
  let run: Run;

  beforeAll(async () => {
    run = await harnessRun(['--answer', 'service', '--retrieval-only', '--answer-context-chars', '2000', '--categories', 'multi-session']);
  }, 300000);

  it('sends no request to the chat endpoint and writes the size of every context', () => {
    expect(run.proc.code).toBe(0);
    expect(run.chats).toHaveLength(0);
    const rows = run.file!.records;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row['error']).toBeUndefined();
      expect(row['contextChars'] as number).toBeGreaterThan(0);
      expect(row['contextChars'] as number).toBeLessThanOrEqual(2000);
      expect(typeof row['entriesLeftOut']).toBe('number');
      for (const key of ['hypothesis', 'correct', 'planCalled', 'calls', 'notesValid']) expect(row[key]).toBeUndefined();
    }
    const cut = rows.filter((row) => (row['entriesLeftOut'] as number) > 0).length;
    expect(run.file!.summary['answerService']).toMatchObject({ contextsCut: cut });
    expect(run.file!.summary.config['answerContextChars']).toBe(2000);
  });
});

// ---------------------------------------------------------------------------
describe('run.mjs refuses flag combinations before any request and before any ingest', () => {
  it('ends with exit 20', async () => {
    const combinations: string[][] = [
      ['--answer-decompose', 'auto'],
      ['--answer-decompose', 'always', '--answer', 'harness'],
      ['--answer-decompose', 'off'],
      ['--answer', 'service', '--answer-decompose', 'auto', '--retrieval-only'],
      ['--answer', 'service', '--answer-decompose', 'always', '--retrieval-only'],
      ['--answer', 'service', '--answer-decompose', 'sometimes'],
      ['--answer', 'service', '--answer-decompose'],
      ['--answer', 'remote'],
      ['--answer', 'service', '--protocol', 'v2'],
      ['--answer-context-chars', '4000'],
      ['--answer', 'service', '--answer-context-chars', 'many'],
      ['--sets', 'left'],
      ['--question-set', questionSetFile(SETS)],
      ['--question-set', questionSetFile(SETS), '--sets', 'left,absent'],
      ['--question-set', questionSetFile(SETS), '--sets', 'left', '--categories', 'multi-session'],
      ['--record-answers', 'maybe'],
    ];
    for (const flags of combinations) {
      const run = await harnessRun(flags);
      expect(run.proc.code, `flags ${flags.join(' ')}`).toBe(20);
      expect(run.chats, `flags ${flags.join(' ')}`).toHaveLength(0);
      expect(run.stored, `flags ${flags.join(' ')}`).toBe(false);
      expect(run.file).toBeNull();
    }
  }, 300000);
});

// ---------------------------------------------------------------------------
describe('run.mjs --source-hash', () => {
  it('prints the hash of the measured files, the same on a second call, without a data set and without a key', async () => {
    const again = await runHarness(['--source-hash']);
    expect(again.code).toBe(0);
    expect(again.stdout.trim()).toBe(printedHash);
    expect(printedHash).toBe(expectedSourceHash());
  });
});

// ---------------------------------------------------------------------------
describe('the question sets and the gate records of the ticket', () => {
  it('lane-gates.json has the sets of the gate: 28 questions of multi-session-errors, 60 of control, 88 in their union', () => {
    expect(existsSync(laneGatesPath), 'missing functionality: subsets/lane-gates.json is not in the checkout').toBe(true);
    const file = JSON.parse(readFileSync(laneGatesPath, 'utf8')) as { sets: Record<string, string[]> };
    const errors = file.sets['multi-session-errors']!;
    const control = file.sets['control']!;
    expect(errors).toHaveLength(28);
    expect(control).toHaveLength(60);
    expect(new Set([...errors, ...control]).size).toBe(88);
    expect(new Set(errors).size).toBe(28);
    expect(new Set(control).size).toBe(60);
  });

  it('every record of the ticket under gates/ is a gate record of a pass over these sets', () => {
    const gatesDir = join(harnessDir, 'gates');
    const names = existsSync(gatesDir) ? readdirSync(gatesDir).filter((name) => /^K\.27.*\.json$/.test(name)) : [];
    const sets = existsSync(laneGatesPath)
      ? (JSON.parse(readFileSync(laneGatesPath, 'utf8')) as { sets: Record<string, string[]> }).sets
      : {};
    const known = new Set([...(sets['multi-session-errors'] ?? []), ...(sets['control'] ?? [])]);
    for (const name of names) {
      const text = readFileSync(join(gatesDir, name), 'utf8');
      const file = JSON.parse(text) as OutFile;
      const { config } = file.summary;
      expect(config['recordAnswers'], name).toBe('off');
      expect(config['sourceHash'], name).toMatch(/^[0-9a-f]{64}$/);
      expect(config['commit'], name).toMatch(/^[0-9a-f]{40}$/);
      expect(config['surrealUrl'], name).toBeUndefined();
      for (const row of file.records) {
        expect(known.has(row.question_id), `${name}: ${row.question_id}`).toBe(true);
        expect(row['hypothesis'], name).toBeUndefined();
        if (row['error'] !== undefined) expect(['ingest', 'search', 'reader', 'judge', 'other']).toContain(row['error']);
        expect(typeof (row['subQueries'] ?? 0), name).toBe('number');
      }
      expect(text, name).not.toMatch(/https?:\/\//);
    }
    expect(names.length).toBeLessThanOrEqual(4);
  });
});
