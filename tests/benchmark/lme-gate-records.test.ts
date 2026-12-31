/**
 * K.26: the guard for what a committed gate record holds.
 *
 * A gate record is the result file of a run of
 * `scripts/benchmark/longmemeval/run.mjs` with `--record-answers off`. It is
 * committed to a public repository, so it holds ids, flags and numbers and no
 * text: no answer, no text of the data set, no value that the harness read
 * from the environment and no message of an error.
 *
 * The test checks a record that it produces itself on the synthetic data set
 * in fixtures/lme-mini, and every `.json` file under
 * `scripts/benchmark/longmemeval/gates/`. It is green when that directory is
 * absent or empty.
 *
 * The rules name no field of a later ticket: a counter or a flag that a later
 * ticket adds to a record passes, a text does not.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stubVector } from './fixtures/lme-embedding-stub.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const runScript = join(repoRoot, 'scripts/benchmark/longmemeval/run.mjs');
const fixturePath = fileURLToPath(new URL('./fixtures/lme-mini/questions.json', import.meta.url));
const gatesDir = join(repoRoot, 'scripts/benchmark/longmemeval/gates');
const setFilePath = join(repoRoot, 'scripts/benchmark/longmemeval/subsets/lane-gates.json');

// The patterns of tests/benchmark/lme-results.test.ts, repeated as literals.
const ABSOLUTE_PATH_RE = /(?:^|[\s"'(`=])(?:\/(?:workspace|home|Users|tmp|var|etc|root|opt|srv)\/|C:\\)/;
const SECRET_RE = /(?:sk-[a-zA-Z0-9_-]{20,}|ghp_[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|openrouter-key|Bearer\s+[A-Za-z0-9._-]{20,})/;

const ERROR_CODES = ['ingest', 'search', 'reader', 'judge', 'other'];
/** The keys of a record whose value may be a string. */
const STRING_KEYS = ['question_id', 'question_type', 'retrievalMode', 'error'];

interface GateFile {
  summary: Record<string, any> & { config: Record<string, any> };
  records: Array<Record<string, unknown>>;
}

// ---------------------------------------------------------------------------
// The rules for every checked file
// ---------------------------------------------------------------------------
function eachString(value: unknown, at: string, visit: (text: string, at: string) => void): void {
  if (typeof value === 'string') {
    visit(value, at);
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => eachString(item, `${at}[${index}]`, visit));
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      visit(key, `${at}.${key} (key)`);
      eachString(item, `${at}.${key}`, visit);
    }
  }
}

/** A value of a record that is no text: a boolean, a number, null, or a list or an object of these. */
function expectNoText(value: unknown, at: string): void {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => expectNoText(item, `${at}[${index}]`));
    return;
  }
  expect(typeof value, `${at} is neither a boolean, a number, null, a list nor an object`).toBe('object');
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) expectNoText(item, `${at}.${key}`);
}

function checkGateFile(file: GateFile, name: string): void {
  expect(Array.isArray(file.records), `${name}: records`).toBe(true);
  expect(file.records.length, `${name}: records`).toBeGreaterThan(0);
  expect(typeof file.summary, `${name}: summary`).toBe('object');
  expect(typeof file.summary.config, `${name}: summary.config`).toBe('object');

  // No string holds an address, an absolute path or a token pattern.
  eachString(file, name, (text, at) => {
    expect(text.includes('://'), `an address at ${at}`).toBe(false);
    expect(ABSOLUTE_PATH_RE.test(text), `an absolute path at ${at}`).toBe(false);
    expect(SECRET_RE.test(text), `a token pattern at ${at}`).toBe(false);
  });

  // The public configuration.
  const config = file.summary.config;
  for (const key of ['surrealUrl', 'surrealUser', 'surrealPass']) {
    expect(config, `${name}: config.${key}`).not.toHaveProperty(key);
    expect(file.summary, `${name}: summary.${key}`).not.toHaveProperty(key);
  }
  expect(String(config['commit']), `${name}: config.commit`).toMatch(/^(?:[0-9a-f]{40}|unknown)$/);
  expect(String(config['sourceHash']), `${name}: config.sourceHash`).toMatch(/^[0-9a-f]{64}$/);
  expect(String(config['answerProtocol']?.hash), `${name}: config.answerProtocol.hash`).toMatch(/^[0-9a-f]{64}$/);
  expect(String(config['answerProtocol']?.version ?? '').length, `${name}: config.answerProtocol.version`).toBeGreaterThan(0);
  expect(config['answer'], `${name}: config.answer`).toBe('service');
  expect(config['recordAnswers'], `${name}: config.recordAnswers`).toBe('off');

  // The records: ids, flags and numbers.
  for (const [index, row] of file.records.entries()) {
    const at = `${name}: records[${index}]`;
    expect(typeof row['question_id'], `${at}.question_id`).toBe('string');
    expect(row, `${at}.hypothesis`).not.toHaveProperty('hypothesis');
    for (const [key, value] of Object.entries(row)) {
      if (key === 'sets') {
        expect(Array.isArray(value), `${at}.sets`).toBe(true);
        for (const set of value as unknown[]) expect(typeof set, `${at}.sets`).toBe('string');
      } else if (typeof value === 'string') {
        expect(STRING_KEYS, `${at}.${key} is a text`).toContain(key);
      } else {
        expectNoText(value, `${at}.${key}`);
      }
    }
    if ('error' in row) expect(ERROR_CODES, `${at}.error`).toContain(row['error']);
  }
}

// ---------------------------------------------------------------------------
// The produced record
// ---------------------------------------------------------------------------
const REFUSAL = 'I do not have that information in my memory.';
const REPLY_MARKER = 'zqxreplymark';
const DATA_MARKERS = ['zqxquestionmark', 'zqxanswermark', 'zqxturnmark'];
const ENV_MARKERS = {
  SURREALDB_URL: 'ws://zqxenvhost.invalid:8000/rpc',
  SURREALDB_USER: 'zqxenvuser',
  SURREALDB_PASS: 'zqxenvpass',
  LLM_MODEL: 'zqxenvmodel',
};
const FAILING_HOST = 'zqxfailhost.invalid';
const FAILING_MESSAGE = `zqxfailmessage: the upstream ${FAILING_HOST} did not take the request`;
/** The question of the fixture for which the fake chat endpoint fails. */
const FAILING_QUESTION = 'Which city do I live in now?';
const FAILING_ID = 'mini-update-1';

interface ChatBody {
  max_tokens?: number;
  messages?: Array<{ role: string; content: string }>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

interface Endpoint {
  url: string;
  chats: number;
  failed: number;
  stop(): Promise<void>;
}

/** Embeddings of the K.18 stub and a fake chat that fails for one question with HTTP 400. */
async function startEndpoint(): Promise<Endpoint> {
  const endpoint: Endpoint = { url: '', chats: 0, failed: 0, stop: async () => {} };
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
      endpoint.chats += 1;
      const body = JSON.parse(raw) as ChatBody;
      const user = body.messages?.find((message) => message.role === 'user')?.content ?? '';
      if (body.max_tokens !== 4 && user.includes(FAILING_QUESTION)) {
        endpoint.failed += 1;
        send(400, { error: { message: FAILING_MESSAGE, type: 'invalid_request_error' } });
        return;
      }
      let content = 'yes';
      if (body.max_tokens !== 4) {
        const quote = /zqxturnmark [^"\n]{12,40}/.exec(user.slice(Math.max(user.indexOf('[1]'), 0)));
        content = user.includes('varnish the rowing boat')
          ? `NOTES: none\nANSWER: ${REFUSAL}`
          : `NOTES:\n- [1] "${(quote ? quote[0] : 'zqxturnmark').trim()}"\nANSWER: ${REPLY_MARKER} an answer with a text`;
      }
      send(200, {
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 },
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

interface Produced {
  code: number | null;
  stdout: string;
  stderr: string;
  text: string;
  file: GateFile | null;
  chats: number;
  failed: number;
}

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

async function produceRecord(): Promise<Produced> {
  const endpoint = await startEndpoint();
  try {
    const dir = mkdtempSync(join(tmpdir(), 'lme-gate-record-'));
    tempDirs.push(dir);
    const out = join(dir, 'gate.json');
    const args = [
      '--data', fixturePath, '--data-dir', join(dir, 'store'), '--mode', 'substrate', '--embedding', 'env',
      '--answer', 'service', '--record-answers', 'off', '--out', out,
    ];
    const proc = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [runScript, ...args], {
        env: {
          PATH: process.env['PATH'] ?? '',
          HOME: process.env['HOME'] ?? '',
          OPENAI_BASE_URL: endpoint.url,
          OPENAI_API_KEY: 'stub-key',
          ...ENV_MARKERS,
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
    return { ...proc, text, file: (text ? JSON.parse(text) : null) as GateFile | null, chats: endpoint.chats, failed: endpoint.failed };
  } finally {
    await endpoint.stop();
  }
}

describe('a gate record that run.mjs writes with --answer service --record-answers off', () => {
  let produced: Produced;

  beforeAll(async () => {
    produced = await produceRecord();
  }, 300000);

  it('is written by a run that ends with exit 0 and has one failed question', () => {
    expect(produced.code, produced.stderr).toBe(0);
    expect(produced.file).not.toBeNull();
    expect(produced.file!.records).toHaveLength(6);
    expect(produced.failed).toBeGreaterThanOrEqual(1);
    expect(produced.file!.summary.errors).toBe(1);
  });

  it('holds none of the values that the child process had in its environment', () => {
    for (const marker of ['zqxenvhost', 'zqxenvuser', 'zqxenvpass', 'zqxenvmodel']) {
      expect(produced.text, marker).not.toContain(marker);
    }
    expect(produced.file!.summary.config).not.toHaveProperty('llmModel');
    expect(produced.file!.summary.models).not.toHaveProperty('llm');
  });

  it('holds the code of the failed call, and neither its message nor the host that the message names', () => {
    const failed = produced.file!.records.find((row) => row['question_id'] === FAILING_ID)!;
    expect(failed['error']).toBe('reader');
    expect(produced.text).not.toContain(FAILING_HOST);
    expect(produced.text).not.toContain('zqxfailmessage');
    expect(produced.text).not.toContain('did not take the request');
    const others = produced.file!.records.filter((row) => row['question_id'] !== FAILING_ID);
    expect(others).toHaveLength(5);
    for (const row of others) {
      expect(row, String(row['question_id'])).not.toHaveProperty('error');
      expect(typeof row['correct'], String(row['question_id'])).toBe('boolean');
    }
  });

  it('sends the message of the failed call to the standard error stream', () => {
    expect(produced.stderr).toContain('zqxfailmessage');
    expect(produced.stdout).not.toContain('zqxfailmessage');
  });

  it('holds no answer text and no text of the data set', () => {
    for (const marker of [REPLY_MARKER, REFUSAL, ...DATA_MARKERS]) expect(produced.text, marker).not.toContain(marker);
  });

  it('keeps the rules of a committed gate record', () => {
    checkGateFile(produced.file!, 'produced record');
  });

  it('the rules refuse a text, an address and an error message in a record', () => {
    const file = produced.file!;
    const withA = (change: (copy: GateFile) => void): GateFile => {
      const copy = JSON.parse(JSON.stringify(file)) as GateFile;
      change(copy);
      return copy;
    };
    const cases: Array<[string, GateFile]> = [
      ['an answer text', withA((copy) => void (copy.records[0]!['hypothesis'] = 'a text'))],
      ['a text under a new key', withA((copy) => void (copy.records[0]!['note'] = 'a text'))],
      ['a text inside a list', withA((copy) => void (copy.records[0]!['labels'] = [1, 'a text']))],
      ['a text inside an object', withA((copy) => void (copy.records[0]!['detail'] = { count: 1, why: 'a text' }))],
      ['an error message', withA((copy) => void (copy.records[0]!['error'] = 'HTTP 400 from the endpoint'))],
      ['an address in the configuration', withA((copy) => void (copy.summary.config['surrealUrl'] = 'ws://127.0.0.1:8000/rpc'))],
      ['an address in the summary', withA((copy) => void (copy.summary['endpoint'] = 'https://example.invalid/v1'))],
      ['an absolute path', withA((copy) => void (copy.summary.config['data'] = '/home/someone/data.json'))],
      ['a user of the store', withA((copy) => void (copy.summary.config['surrealUser'] = 'root'))],
      ['no source hash', withA((copy) => void delete copy.summary.config['sourceHash'])],
      ['no commit', withA((copy) => void delete copy.summary.config['commit'])],
      ['no protocol hash', withA((copy) => void delete copy.summary.config['answerProtocol'])],
    ];
    for (const [label, changed] of cases) {
      expect(() => checkGateFile(changed, label), label).toThrow();
    }
    // A counter or a flag that a later ticket adds passes.
    const later = withA((copy) => {
      copy.records[0]!['profileEntries'] = 2;
      copy.records[0]!['subSearches'] = { made: 3, used: [1, 2], cut: false, last: null };
    });
    expect(() => checkGateFile(later, 'a later ticket')).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// The committed gate records
// ---------------------------------------------------------------------------
describe('the gate records under scripts/benchmark/longmemeval/gates', () => {
  const names = existsSync(gatesDir) ? readdirSync(gatesDir).filter((name) => name.endsWith('.json')).sort() : [];

  it('each keep the rules of a gate record', () => {
    for (const name of names) {
      const file = JSON.parse(readFileSync(join(gatesDir, name), 'utf8')) as GateFile;
      checkGateFile(file, name);
    }
    expect(names.every((name) => /^[A-Za-z0-9._-]+\.json$/.test(name))).toBe(true);
  });

  it('each name only questions and sets of lane-gates.json', () => {
    if (names.length === 0) return;
    const setFile = JSON.parse(readFileSync(setFilePath, 'utf8')) as { sets: Record<string, string[]> };
    const setNames = Object.keys(setFile.sets);
    const ids = new Set(Object.values(setFile.sets).flat());
    for (const name of names) {
      const file = JSON.parse(readFileSync(join(gatesDir, name), 'utf8')) as GateFile;
      for (const row of file.records) {
        expect(ids.has(String(row['question_id'])), `${name}: ${String(row['question_id'])}`).toBe(true);
        const sets = row['sets'];
        expect(Array.isArray(sets), `${name}: sets of ${String(row['question_id'])}`).toBe(true);
        for (const set of sets as string[]) expect(setNames, `${name}: ${set}`).toContain(set);
      }
    }
  });
});
