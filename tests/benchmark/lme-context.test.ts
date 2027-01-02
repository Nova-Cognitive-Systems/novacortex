/**
 * K.22: event time and chronological answer context of the LongMemEval harness.
 *
 * The first part tests the functions of
 * scripts/benchmark/longmemeval/context.mjs: the parser for the session dates
 * of the data set and the two context builders, with synthetic results and
 * with the results of a search on the embedded store. The second part starts
 * scripts/benchmark/longmemeval/run.mjs as a child process against the
 * synthetic data set in fixtures/lme-mini and the local embeddings stub of
 * K.18. Two of these runs keep their turns, and the test reads from the store
 * what source time a turn got. No test reaches a network.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryService, MemoryType, embeddedSurrealUrl } from '@novacortex/core';
import {
  buildContext,
  chronologicalContext,
  parseSessionDate,
  rankContext,
} from '../../scripts/benchmark/longmemeval/context.mjs';
import { chunkTurnContent } from '../../scripts/benchmark/longmemeval/coverage.mjs';
import { startEmbeddingStub } from './fixtures/lme-embedding-stub.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const runScript = join(repoRoot, 'scripts/benchmark/longmemeval/run.mjs');
const contextModule = join(repoRoot, 'scripts/benchmark/longmemeval/context.mjs');
const fixturePath = fileURLToPath(new URL('./fixtures/lme-mini/questions.json', import.meta.url));

const MARKERS = ['zqxquestionmark', 'zqxanswermark', 'zqxturnmark'];

function storedMemoryCount(question: { haystack_sessions: { content: string }[][] }): number {
  return question.haystack_sessions.flat().reduce((sum, turn) => sum + chunkTurnContent(turn.content).length, 0);
}

// ---------------------------------------------------------------------------
// Synthetic results, in the shape a search returns them
// ---------------------------------------------------------------------------
interface Result {
  memory: {
    id: { id: string; namespace: string };
    content: string;
    createdAt?: Date;
    metadata: {
      tags: string[];
      source: { type: string; sessionId?: string; timestamp?: Date };
    };
  };
  score?: number;
}

/** The time the synthetic turns were stored: long after the sessions took place. */
const INGEST = Date.UTC(2032, 2, 1, 8, 0, 0);

const SESSIONS: Record<string, { date: string; time: number }> = {
  alpha: { date: '2031/01/05 (Sun) 09:30', time: Date.UTC(2031, 0, 5, 9, 30) },
  beta: { date: '2031/01/02 (Thu) 18:05', time: Date.UTC(2031, 0, 2, 18, 5) },
  gamma: { date: '2031/01/03 (Fri) 00:00', time: Date.UTC(2031, 0, 3, 0, 0) },
};

/**
 * One stored turn of a dated session. `stored` is the position at which the
 * turn was written: a later turn has a later creation time.
 */
function turn(session: keyof typeof SESSIONS, stored: number, text: string, score?: number): Result {
  const { date, time } = SESSIONS[session]!;
  return {
    memory: {
      id: { id: `${session}-${stored}`, namespace: 'unit' },
      content: `[${date}] ${text}`,
      createdAt: new Date(INGEST + stored),
      metadata: {
        tags: [`s-${session}`],
        source: { type: 'conversation', sessionId: `s-${session}`, timestamp: new Date(time) },
      },
    },
    ...(score === undefined ? {} : { score }),
  };
}

/** Ranked page first, neighbour turns (no score) after it, as a search returns them. */
function mixedResults(): Result[] {
  const alphaTwo = turn('alpha', 11, 'assistant: alpha two', 0.9);
  return [
    alphaTwo,
    turn('gamma', 30, 'user: gamma one', 0.8),
    turn('beta', 20, 'user: beta one', 0.7),
    alphaTwo,
    turn('alpha', 10, 'user: alpha one'),
    turn('alpha', 12, 'user: alpha three'),
    turn('beta', 21, 'assistant: beta two'),
  ];
}

const RANK_LITERAL = [
  '[1] [2031/01/05 (Sun) 09:30] assistant: alpha two',
  '[2] [2031/01/03 (Fri) 00:00] user: gamma one',
  '[3] [2031/01/02 (Thu) 18:05] user: beta one',
  '[4] [2031/01/05 (Sun) 09:30] assistant: alpha two',
  '[5] [2031/01/05 (Sun) 09:30] user: alpha one',
  '[6] [2031/01/05 (Sun) 09:30] user: alpha three',
  '[7] [2031/01/02 (Thu) 18:05] assistant: beta two',
].join('\n');

const CHRONOLOGICAL_LITERAL = [
  '=== Session 1: 2031/01/02 (Thu) 18:05 ===',
  '[1] [2031/01/02 (Thu) 18:05] user: beta one',
  '[2] [2031/01/02 (Thu) 18:05] assistant: beta two',
  '=== Session 2: 2031/01/03 (Fri) 00:00 ===',
  '[3] [2031/01/03 (Fri) 00:00] user: gamma one',
  '=== Session 3: 2031/01/05 (Sun) 09:30 ===',
  '[4] [2031/01/05 (Sun) 09:30] user: alpha one',
  '[5] [2031/01/05 (Sun) 09:30] assistant: alpha two',
  '[6] [2031/01/05 (Sun) 09:30] user: alpha three',
].join('\n');

/** The turn texts of a context: every numbered block without its number. */
function turnTexts(context: string): string[] {
  return context
    .split('\n')
    .filter((line) => /^\[\d+\] /.test(line))
    .map((line) => line.replace(/^\[\d+\] /, ''));
}

function headers(context: string): string[] {
  return context.split('\n').filter((line) => line.startsWith('==='));
}

describe('parseSessionDate', () => {
  it('reads a date with a weekday as UTC', () => {
    const parsed = parseSessionDate('2023/05/20 (Sat) 02:21');
    expect(parsed).toBeInstanceOf(Date);
    expect(parsed!.getTime()).toBe(Date.UTC(2023, 4, 20, 2, 21, 0, 0));
    expect(parsed!.toISOString()).toBe('2023-05-20T02:21:00.000Z');
  });

  it('reads a date without a weekday', () => {
    expect(parseSessionDate('2023/05/20 02:21')!.getTime()).toBe(Date.UTC(2023, 4, 20, 2, 21));
    expect(parseSessionDate('2031/12/31 23:59')!.toISOString()).toBe('2031-12-31T23:59:00.000Z');
  });

  it('reads midnight as the start of the day', () => {
    expect(parseSessionDate('2023/05/21 (Sun) 00:00')!.getTime()).toBe(Date.UTC(2023, 4, 21, 0, 0));
    expect(parseSessionDate('2024/02/29 (Thu) 00:00')!.toISOString()).toBe('2024-02-29T00:00:00.000Z');
  });

  it('returns nothing for an empty string, for free text and for a value that is not a string', () => {
    expect(parseSessionDate('')).toBeNull();
    expect(parseSessionDate('   ')).toBeNull();
    expect(parseSessionDate('sometime last spring')).toBeNull();
    expect(parseSessionDate('20 May 2023, 02:21')).toBeNull();
    expect(parseSessionDate('2023/05/20')).toBeNull();
    expect(parseSessionDate(undefined)).toBeNull();
    expect(parseSessionDate(null)).toBeNull();
    expect(parseSessionDate(20230520)).toBeNull();
  });

  it('returns nothing for a day or a time that does not exist', () => {
    expect(parseSessionDate('2023/02/30 (Thu) 10:00')).toBeNull();
    expect(parseSessionDate('2023/13/01 (Sun) 10:00')).toBeNull();
    expect(parseSessionDate('2023/00/10 (Sun) 10:00')).toBeNull();
    expect(parseSessionDate('2023/05/20 (Sat) 24:00')).toBeNull();
    expect(parseSessionDate('2023/05/20 (Sat) 10:60')).toBeNull();
  });

  it('gives the same instant in another time zone of the process', () => {
    const before = process.env['TZ'];
    try {
      process.env['TZ'] = 'Pacific/Auckland';
      expect(parseSessionDate('2023/05/20 (Sat) 02:21')!.getTime()).toBe(Date.UTC(2023, 4, 20, 2, 21));
      process.env['TZ'] = 'America/Los_Angeles';
      expect(parseSessionDate('2023/05/20 (Sat) 02:21')!.getTime()).toBe(Date.UTC(2023, 4, 20, 2, 21));
    } finally {
      if (before === undefined) delete process.env['TZ'];
      else process.env['TZ'] = before;
    }
  });
});

describe('context order rank', () => {
  it('returns the string the harness built before, for a fixed list of results', () => {
    expect(rankContext(mixedResults())).toBe(RANK_LITERAL);
    expect(buildContext(mixedResults(), 'rank')).toBe(RANK_LITERAL);
  });

  it('returns an empty string for no result', () => {
    expect(rankContext([])).toBe('');
  });
});

describe('context order chronological', () => {
  it('orders three sessions by date, keeps the turns of a session together in stored order, and drops a repeated memory', () => {
    expect(chronologicalContext(mixedResults())).toBe(CHRONOLOGICAL_LITERAL);
    expect(buildContext(mixedResults(), 'chronological')).toBe(CHRONOLOGICAL_LITERAL);
  });

  it('has one header per session, with a running number and the session date', () => {
    const context = chronologicalContext(mixedResults());
    expect(headers(context)).toEqual([
      '=== Session 1: 2031/01/02 (Thu) 18:05 ===',
      '=== Session 2: 2031/01/03 (Fri) 00:00 ===',
      '=== Session 3: 2031/01/05 (Sun) 09:30 ===',
    ]);
  });

  it('puts two turns of one session that are far apart in the rank next to each other', () => {
    const lines = chronologicalContext(mixedResults()).split('\n');
    const one = lines.findIndex((line) => line.endsWith('user: beta one'));
    const two = lines.findIndex((line) => line.endsWith('assistant: beta two'));
    expect(one).toBeGreaterThan(-1);
    expect(two).toBe(one + 1);
  });

  it('contains the same set of turn texts as the rank order', () => {
    const rank = new Set(turnTexts(rankContext(mixedResults())));
    const chronological = turnTexts(chronologicalContext(mixedResults()));
    expect(new Set(chronological)).toEqual(rank);
    expect(chronological).toHaveLength(rank.size);
    expect(rank.size).toBe(6);
  });

  it('places a result without a session and sessions without a source time after the dated sessions, in rank order', () => {
    const loose: Result = {
      memory: {
        id: { id: 'loose-1', namespace: 'unit' },
        content: 'a note that belongs to no session',
        createdAt: new Date(INGEST + 40),
        metadata: { tags: [], source: { type: 'api', timestamp: new Date(INGEST + 40) } },
      },
      score: 0.95,
    };
    // Stored without an event time: the store wrote the time of the create.
    const undated = (stored: number, text: string, score?: number): Result => ({
      memory: {
        id: { id: `undated-${stored}`, namespace: 'unit' },
        content: text,
        createdAt: new Date(INGEST + stored),
        metadata: {
          tags: ['s-undated'],
          source: { type: 'conversation', sessionId: 's-undated', timestamp: new Date(INGEST + stored) },
        },
      },
      ...(score === undefined ? {} : { score }),
    });
    const timeless: Result = {
      memory: {
        id: { id: 'timeless-1', namespace: 'unit' },
        content: 'user: a turn of a session without any source time',
        metadata: { tags: ['s-timeless'], source: { type: 'conversation', sessionId: 's-timeless' } },
      },
      score: 0.6,
    };
    const results = [
      loose,
      undated(51, 'assistant: undated two', 0.85),
      turn('gamma', 30, 'user: gamma one', 0.8),
      timeless,
      turn('beta', 20, 'user: beta one', 0.5),
      undated(50, 'user: undated one'),
    ];
    expect(chronologicalContext(results)).toBe(
      [
        '=== Session 1: 2031/01/02 (Thu) 18:05 ===',
        '[1] [2031/01/02 (Thu) 18:05] user: beta one',
        '=== Session 2: 2031/01/03 (Fri) 00:00 ===',
        '[2] [2031/01/03 (Fri) 00:00] user: gamma one',
        '=== No session ===',
        '[3] a note that belongs to no session',
        '=== Session 3: no date ===',
        '[4] user: undated one',
        '[5] assistant: undated two',
        '=== Session 4: no date ===',
        '[6] user: a turn of a session without any source time',
      ].join('\n'),
    );
    expect(new Set(turnTexts(chronologicalContext(results)))).toEqual(new Set(turnTexts(rankContext(results))));
  });

  it('keeps the rank order of two sessions with the same date', () => {
    const twin = (id: string, text: string, score: number): Result => ({
      memory: {
        id: { id, namespace: 'unit' },
        content: text,
        createdAt: new Date(INGEST + 60),
        metadata: {
          tags: [`s-${id}`],
          source: { type: 'conversation', sessionId: `s-${id}`, timestamp: new Date(SESSIONS['gamma']!.time) },
        },
      },
      score,
    });
    const context = chronologicalContext([twin('second', 'user: ranked first', 0.9), twin('first', 'user: ranked second', 0.8)]);
    expect(turnTexts(context)).toEqual(['user: ranked first', 'user: ranked second']);
    expect(headers(context)).toEqual([
      '=== Session 1: 2031/01/03 (Fri) 00:00 ===',
      '=== Session 2: 2031/01/03 (Fri) 00:00 ===',
    ]);
  });

  it('dates a session that took place after its turns were stored', () => {
    const later = (stored: number, text: string, score?: number): Result => ({
      memory: {
        id: { id: `later-${stored}`, namespace: 'unit' },
        content: text,
        createdAt: new Date(INGEST + stored),
        metadata: {
          tags: ['s-later'],
          source: { type: 'conversation', sessionId: 's-later', timestamp: new Date(Date.UTC(2040, 5, 15, 12, 0)) },
        },
      },
      ...(score === undefined ? {} : { score }),
    });
    const context = chronologicalContext([later(71, 'assistant: later two', 0.9), turn('alpha', 10, 'user: alpha one', 0.8), later(70, 'user: later one')]);
    expect(context).toBe(
      [
        '=== Session 1: 2031/01/05 (Sun) 09:30 ===',
        '[1] [2031/01/05 (Sun) 09:30] user: alpha one',
        '=== Session 2: 2040/06/15 (Fri) 12:00 ===',
        '[2] user: later one',
        '[3] assistant: later two',
      ].join('\n'),
    );
  });

  it('returns an empty string for no result', () => {
    expect(chronologicalContext([])).toBe('');
  });

  it('does not change the list it is given', () => {
    const results = mixedResults();
    const before = results.map((row) => row.memory.id.id);
    chronologicalContext(results);
    rankContext(results);
    expect(results.map((row) => row.memory.id.id)).toEqual(before);
  });
});

describe('context.mjs interface', () => {
  it('builds a context from the results only', () => {
    expect(rankContext).toHaveLength(1);
    expect(chronologicalContext).toHaveLength(1);
    expect(buildContext).toHaveLength(2);
    expect(parseSessionDate).toHaveLength(1);
    // The module knows nothing about what is asked or what the right sessions are.
    const source = readFileSync(contextModule, 'utf8');
    expect(source).not.toMatch(/question|answer|evidence|haystack/i);
  });

  it('refuses an order it does not know', () => {
    expect(() => buildContext(mixedResults(), 'newest')).toThrow();
  });
});

// ---------------------------------------------------------------------------
// The builders on what a search on the embedded store returns
// ---------------------------------------------------------------------------
describe('chronological context of a search on the embedded store', () => {
  it('dates sessions stored with an event time, before and after the time of the ingest, and not a session stored without one', async () => {
    const DIM = 8;
    const stub = await startEmbeddingStub({ dimension: DIM });
    const dataDir = mkdtempSync(join(tmpdir(), 'lme-ctx-store-'));
    const svc = new MemoryService({
      surrealdb: { url: embeddedSurrealUrl(dataDir), user: 'root', pass: 'root', namespace: 'benchmark', database: 'longmemeval' },
      vectorStore: { kind: 'surreal', dimension: DIM },
      embedding: { apiKey: 'stub-key', baseUrl: stub.url },
    });
    await svc.connect();
    try {
      // Stored in this order, as the harness stores a session: the content
      // carries the date as text, the source time is the parsed date, and a
      // session whose date does not parse gets no source time.
      const sessions: Array<{ id: string; date: string; turns: string[] }> = [
        { id: 'store-undated', date: 'sometime last spring', turns: ['user: the kettle whistles', 'assistant: the kettle is noted'] },
        { id: 'store-future', date: '2099/01/02 (Fri) 03:04', turns: ['user: the kettle is descaled'] },
        { id: 'store-past', date: '2019/03/04 (Mon) 07:08', turns: ['user: the kettle is bought', 'assistant: the kettle is registered'] },
      ];
      const namespace = `lme_ctx_${Date.now()}`;
      for (const session of sessions) {
        const timestamp = parseSessionDate(session.date);
        for (const text of session.turns) {
          await svc.createMemory({
            content: `[${session.date}] ${text}`,
            memoryType: MemoryType.EPISODIC,
            namespace,
            tags: [session.id],
            source: { type: 'conversation', sessionId: session.id, ...(timestamp ? { timestamp } : {}) },
          });
          // The store orders the turns of a session by the time of the create.
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      }
      const found = await svc.searchByText('what happened to the kettle', { namespace, limit: 10, expandTurns: 2 });
      expect(found.results).toHaveLength(5);
      expect(chronologicalContext(found.results)).toBe(
        [
          '=== Session 1: 2019/03/04 (Mon) 07:08 ===',
          '[1] [2019/03/04 (Mon) 07:08] user: the kettle is bought',
          '[2] [2019/03/04 (Mon) 07:08] assistant: the kettle is registered',
          '=== Session 2: 2099/01/02 (Fri) 03:04 ===',
          '[3] [2099/01/02 (Fri) 03:04] user: the kettle is descaled',
          '=== Session 3: no date ===',
          '[4] [sometime last spring] user: the kettle whistles',
          '[5] [sometime last spring] assistant: the kettle is noted',
        ].join('\n'),
      );
      expect(new Set(turnTexts(chronologicalContext(found.results)))).toEqual(new Set(turnTexts(rankContext(found.results))));
      expect(Object.keys(stub.counts)).toEqual(['/embeddings']);
    } finally {
      await svc.disconnect();
      await stub.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// run.mjs as a child process
// ---------------------------------------------------------------------------
interface Turn {
  role: string;
  content: string;
  has_answer?: boolean;
}

interface Question {
  question_id: string;
  question_type: string;
  question: string;
  answer: string;
  question_date: string;
  haystack_sessions: Turn[][];
  haystack_session_ids: string[];
  haystack_dates: string[];
  answer_session_ids: string[];
}

interface Coverage {
  returned: number;
  ranked: number;
  contextTokensApprox: number;
  searchMs?: number;
  [key: string]: unknown;
}

interface HarnessRecord {
  question_id: string;
  question_type: string;
  error?: string;
  contextTokensApprox?: number;
  coverage: Record<string, Coverage>;
  [key: string]: unknown;
}

interface OutFile {
  summary: {
    config: Record<string, unknown>;
    n: number;
    errors: number;
    retrievalOnly?: boolean;
    avgContextTokens: number;
    eventTime?: string;
    contextOrder?: string;
    eventTimeMissing?: number;
    eventTimeChecked?: number;
    eventTimeMatched?: number;
    coverage: Record<string, unknown>;
    [key: string]: unknown;
  };
  records: HarnessRecord[];
}

interface HarnessRun {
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
  /** The data directory of the embedded store of this run. */
  store: string;
}

/**
 * One retrieval-only run with its own stub and an embedded store under a fresh
 * directory. The child gets the address of the stub and a stub key, nothing else.
 */
async function retrievalRun(extra: string[], data = fixturePath, mode = 'substrate'): Promise<Run> {
  const stub = await startEmbeddingStub();
  try {
    const dir = tempDir('lme-ctx-run-');
    const out = join(dir, 'out.json');
    const proc = await runHarness(
      ['--data', data, '--data-dir', join(dir, 'store'), '--mode', mode, '--embedding', 'env', '--retrieval-only', '--out', out, ...extra],
      { OPENAI_BASE_URL: stub.url, OPENAI_API_KEY: 'stub-key' },
    );
    const text = existsSync(out) ? readFileSync(out, 'utf8') : '';
    return {
      proc,
      text,
      file: (text ? JSON.parse(text) : null) as OutFile | null,
      counts: { ...stub.counts },
      inputs: stub.inputs.slice(),
      store: join(dir, 'store'),
    };
  } finally {
    await stub.stop();
  }
}

interface StoredTurn {
  sessionId: string | undefined;
  /** Milliseconds of `metadata.source.timestamp`. */
  sourceTime: number;
  /** Milliseconds of `createdAt`. */
  created: number;
}

/**
 * What a run with `--keep true` left in its store, per question: the session
 * id, the source time and the creation time of every turn. The child has
 * ended, so the store is opened here. No text is read and nothing is embedded.
 */
async function storedTurns(store: string): Promise<Map<string, StoredTurn[]>> {
  const stub = await startEmbeddingStub();
  const svc = new MemoryService({
    surrealdb: { url: embeddedSurrealUrl(store), user: 'root', pass: 'root', namespace: 'benchmark', database: 'longmemeval' },
    vectorStore: { kind: 'surreal' },
    embedding: { apiKey: 'stub-key', baseUrl: stub.url },
  });
  await svc.connect();
  try {
    const turns = new Map<string, StoredTurn[]>();
    for (const question of fixture) {
      // The namespace the harness gives a question.
      const namespace = `lme_${question.question_id}`.replace(/[^a-zA-Z0-9_]/g, '_');
      const memories = await svc.listMemoriesById({ namespace, limit: 1000 });
      turns.set(
        question.question_id,
        memories.map((memory) => ({
          sessionId: memory.metadata.source.sessionId,
          sourceTime: new Date(memory.metadata.source.timestamp).getTime(),
          created: new Date(memory.createdAt).getTime(),
        })),
      );
    }
    expect(stub.counts).toEqual({});
    return turns;
  } finally {
    await svc.disconnect();
    await stub.stop();
  }
}

/** The coverage fields that must not change between two runs: everything but the latency. */
function stable(records: HarnessRecord[]) {
  return records.map((row) => ({
    id: row.question_id,
    type: row.question_type,
    coverage: Object.fromEntries(
      Object.entries(row.coverage).map(([name, fields]) => {
        const { searchMs: _searchMs, ...rest } = fields;
        return [name, rest];
      }),
    ),
  }));
}

function returnedTotal(file: OutFile): number {
  return file.records.reduce((sum, row) => sum + row.coverage['default']!.returned, 0);
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Question[];

/** The fixture of K.18 with one session date that does not parse. The fixture file is not changed. */
const UNDATED_QUESTION = 'mini-single-1';
const UNDATED_SESSION = 1;
function fixtureWithAnUnparsableDate(): string {
  const copy = JSON.parse(JSON.stringify(fixture)) as Question[];
  const question = copy.find((row) => row.question_id === UNDATED_QUESTION)!;
  question.haystack_dates[UNDATED_SESSION] = 'sometime last spring';
  const file = join(tempDir('lme-ctx-data-'), 'questions.json');
  writeFileSync(file, JSON.stringify(copy));
  return file;
}

describe('run.mjs --event-time and --context-order', () => {
  let off: Run;
  let onRank: Run;
  let onChronological: Run;
  let undated: Run;
  let keptOff: Run;
  let keptOn: Run;

  beforeAll(async () => {
    off = await retrievalRun([]);
    onRank = await retrievalRun(['--event-time', 'on']);
    onChronological = await retrievalRun(['--event-time', 'on', '--context-order', 'chronological']);
    undated = await retrievalRun(
      ['--event-time', 'on', '--context-order', 'chronological'],
      fixtureWithAnUnparsableDate(),
      'enriched',
    );
    // Two runs that leave their turns in the store, to read what was stored.
    keptOff = await retrievalRun(['--keep', 'true']);
    keptOn = await retrievalRun(['--keep', 'true', '--event-time', 'on']);
  }, 480000);

  it('every run ends with exit 0 and without a failed question', () => {
    for (const run of [off, onRank, onChronological, undated]) {
      expect(run.proc.code, run.proc.stderr).toBe(0);
      expect(run.file).not.toBeNull();
      expect(run.file!.summary.retrievalOnly).toBe(true);
      expect(run.file!.summary.n).toBe(fixture.length);
      expect(run.file!.summary.errors).toBe(0);
      for (const record of run.file!.records) expect(record).not.toHaveProperty('error');
    }
  });

  it('with --event-time on every returned memory of a dated session carries the session date as its source time', () => {
    for (const run of [onRank, onChronological]) {
      const summary = run.file!.summary;
      expect(summary.eventTimeChecked).toBeGreaterThan(0);
      expect(summary.eventTimeMatched).toBe(summary.eventTimeChecked);
      // Every session of the fixture has a date, so every returned memory is checked.
      expect(summary.eventTimeChecked).toBe(returnedTotal(run.file!));
      expect(summary.eventTimeMissing).toBe(0);
    }
  });

  it('without the flags the event-time fields are absent and both defaults are recorded', () => {
    const summary = off.file!.summary;
    expect(summary).not.toHaveProperty('eventTimeChecked');
    expect(summary).not.toHaveProperty('eventTimeMatched');
    expect(summary).not.toHaveProperty('eventTimeMissing');
    for (const record of off.file!.records) {
      expect(record).not.toHaveProperty('eventTimeChecked');
      expect(record).not.toHaveProperty('eventTimeMatched');
      expect(record).not.toHaveProperty('eventTimeMissing');
    }
    expect(summary.eventTime).toBe('off');
    expect(summary.contextOrder).toBe('rank');
    expect(summary.config['eventTime']).toBe('off');
    expect(summary.config['contextOrder']).toBe('rank');
  });

  it('without --event-time every stored turn has its creation time as its source time, as on main', async () => {
    expect(keptOff.proc.code, keptOff.proc.stderr).toBe(0);
    expect(keptOff.file!.summary.errors).toBe(0);
    const stored = await storedTurns(keptOff.store);
    let turns = 0;
    for (const question of fixture) {
      const rows = stored.get(question.question_id)!;
      // Every turn of the question is in the store.
      expect(rows).toHaveLength(storedMemoryCount(question));
      // The harness sends no source time, so the store writes the time of the create into both fields.
      for (const row of rows) expect(row.sourceTime).toBe(row.created);
      turns += rows.length;
    }
    expect(turns).toBeGreaterThan(fixture.length);
  });

  it('with --event-time on every stored turn has the date of its session as its source time', async () => {
    expect(keptOn.proc.code, keptOn.proc.stderr).toBe(0);
    expect(keptOn.file!.summary.errors).toBe(0);
    const stored = await storedTurns(keptOn.store);
    for (const question of fixture) {
      const dates = new Map(
        question.haystack_session_ids.map((id, index) => [id, parseSessionDate(question.haystack_dates[index]!)!.getTime()]),
      );
      const rows = stored.get(question.question_id)!;
      expect(rows).toHaveLength(storedMemoryCount(question));
      for (const row of rows) {
        expect(row.sourceTime).toBe(dates.get(row.sessionId!));
        expect(row.sourceTime).not.toBe(row.created);
      }
    }
  });

  it('records the values of both flags in the summary and in the public configuration', () => {
    expect(onRank.file!.summary.eventTime).toBe('on');
    expect(onRank.file!.summary.contextOrder).toBe('rank');
    expect(onRank.file!.summary.config['eventTime']).toBe('on');
    expect(onRank.file!.summary.config['contextOrder']).toBe('rank');
    expect(onChronological.file!.summary.eventTime).toBe('on');
    expect(onChronological.file!.summary.contextOrder).toBe('chronological');
    expect(onChronological.file!.summary.config['eventTime']).toBe('on');
    expect(onChronological.file!.summary.config['contextOrder']).toBe('chronological');
  });

  it('the event time changes no coverage field and no embedding request', () => {
    expect(stable(onRank.file!.records)).toEqual(stable(off.file!.records));
    expect(stable(off.file!.records)).toHaveLength(fixture.length);
    // Content, tags and session id are the same, so the same texts are embedded in the same order.
    expect(onRank.inputs).toEqual(off.inputs);
    expect(onRank.inputs.length).toBeGreaterThan(fixture.length);
  });

  it('the coverage fields are equal for both context orders', () => {
    expect(stable(onChronological.file!.records)).toEqual(stable(onRank.file!.records));
    expect(onChronological.inputs).toEqual(onRank.inputs);
  });

  it('contextTokensApprox is computed from the context that was built', () => {
    for (const run of [off, onRank]) {
      for (const record of run.file!.records) {
        expect(record.contextTokensApprox).toBe(record.coverage['default']!.contextTokensApprox);
      }
    }
    expect(onRank.file!.summary.avgContextTokens).toBe(off.file!.summary.avgContextTokens);
    // The chronological context has the same turns and one header line per session.
    for (const record of onChronological.file!.records) {
      expect(record.contextTokensApprox).toBeGreaterThan(record.coverage['default']!.contextTokensApprox);
    }
    expect(onChronological.file!.summary.avgContextTokens).toBeGreaterThan(onRank.file!.summary.avgContextTokens);
  });

  it('a session with an unparsable date is stored and counted in eventTimeMissing, also in enriched mode', () => {
    const summary = undated.file!.summary;
    expect(summary.config['mode']).toBe('enriched');
    expect(summary.eventTimeMissing).toBe(1);
    expect(summary.eventTimeMatched).toBe(summary.eventTimeChecked);
    // The question has fewer turns than the limit, so the search returns all of
    // them: the turns of the session without a date are returned and not checked.
    const question = fixture.find((row) => row.question_id === UNDATED_QUESTION)!;
    const turnsOfQuestion = storedMemoryCount(question);
    const turnsOfSession = question.haystack_sessions[UNDATED_SESSION]!.reduce(
      (sum, turn) => sum + chunkTurnContent(turn.content).length,
      0,
    );
    const record = undated.file!.records.find((row) => row.question_id === UNDATED_QUESTION)!;
    expect(record.coverage['default']!.returned).toBe(turnsOfQuestion);
    expect(turnsOfSession).toBeGreaterThan(0);
    expect(summary.eventTimeChecked).toBe(returnedTotal(undated.file!) - turnsOfSession);
  });

  it('in every run the stub saw requests to /embeddings only', () => {
    for (const run of [off, onRank, onChronological, undated]) {
      expect(Object.keys(run.counts)).toEqual(['/embeddings']);
      expect(run.counts['/embeddings']).toBeGreaterThan(0);
    }
  });

  it('writes no text of the data set into the output', () => {
    for (const run of [onRank, onChronological, undated]) {
      for (const marker of MARKERS) {
        expect(run.text, marker).not.toContain(marker);
        expect(run.proc.stdout, marker).not.toContain(marker);
        expect(run.proc.stderr, marker).not.toContain(marker);
      }
      expect(run.text).not.toContain('sometime last spring');
    }
  });
});

describe('run.mjs refuses flag values before any ingest', () => {
  it('ends with exit 20 for chronological without event time, event time in intelligence mode, and unknown values', async () => {
    const cases: Array<[string, string[]]> = [
      ['chronological without --event-time', ['--context-order', 'chronological']],
      ['chronological with --event-time off', ['--context-order', 'chronological', '--event-time', 'off']],
      ['--event-time on in intelligence mode', ['--event-time', 'on', '--mode', 'intelligence']],
      ['unknown --event-time', ['--event-time', 'maybe']],
      ['unknown --context-order', ['--event-time', 'on', '--context-order', 'newest']],
      ['--event-time without a value', ['--event-time']],
      ['--context-order without a value', ['--event-time', 'on', '--context-order']],
    ];
    for (const [label, flags] of cases) {
      const stub = await startEmbeddingStub();
      try {
        const dir = tempDir('lme-ctx-bad-');
        const out = join(dir, 'out.json');
        const proc = await runHarness(
          ['--data', fixturePath, '--data-dir', join(dir, 'store'), '--retrieval-only', '--out', out, ...flags],
          { OPENAI_BASE_URL: stub.url, OPENAI_API_KEY: 'stub-key' },
        );
        expect(proc.code, `${label}: ${proc.stderr}`).toBe(20);
        expect(proc.stderr, label).toContain('harness error');
        expect(Object.keys(stub.counts), label).toEqual([]);
        expect(existsSync(out), label).toBe(false);
        expect(existsSync(join(dir, 'store')), label).toBe(false);
      } finally {
        await stub.stop();
      }
    }
  }, 120000);
});
