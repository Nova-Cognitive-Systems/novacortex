/**
 * K.18: retrieval coverage of the LongMemEval harness.
 *
 * The first part tests the pure functions of
 * scripts/benchmark/longmemeval/coverage.mjs and its command line. The second
 * part starts scripts/benchmark/longmemeval/run.mjs as a child process against
 * the synthetic data set in fixtures/lme-mini and the local embeddings stub.
 * No test reaches a network.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  compareCoverage,
  chunkTurnContent,
  questionCoverage,
  storedTurnTexts,
  summarizeCoverage,
} from '../../scripts/benchmark/longmemeval/coverage.mjs';
import { startEmbeddingStub, type EmbeddingStub } from './fixtures/lme-embedding-stub.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const runScript = join(repoRoot, 'scripts/benchmark/longmemeval/run.mjs');
const coverageScript = join(repoRoot, 'scripts/benchmark/longmemeval/coverage.mjs');
const fixturePath = fileURLToPath(new URL('./fixtures/lme-mini/questions.json', import.meta.url));

const QUESTION_MARK = 'zqxquestionmark';
const ANSWER_MARK = 'zqxanswermark';
const TURN_MARK = 'zqxturnmark';
const MARKERS = [QUESTION_MARK, ANSWER_MARK, TURN_MARK];
const TURN_CAP = 8000;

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
  evidenceSessions: number;
  sessionsHit: number;
  anySession: boolean;
  allSessions: boolean;
  answerTurns: number | null;
  answerTurnsHit: number | null;
  allAnswerTurns: boolean | null;
  ranked: number;
  returned: number;
  contextTokensApprox: number;
  searchMs?: number;
}

interface HarnessRecord {
  question_id: string;
  question_type: string;
  abstention?: boolean;
  error?: string;
  coverage: Record<string, Coverage>;
  [key: string]: unknown;
}

interface Hit {
  memory: { content: string; metadata: { tags: string[]; source: { type: string; sessionId?: string } } };
  score?: number;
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

/** The strings the harness stores for one turn. Built here, not imported, so the format is pinned. */
function stored(question: Question, session: number, turn: number): string[] {
  const row = question.haystack_sessions[session]![turn]!;
  const chunks = chunkTurnContent(row.content);
  if (chunks.length === 1) return [`[${question.haystack_dates[session]}] ${row.role}: ${chunks[0]}`];
  return chunks.map((chunk, index) => `[${question.haystack_dates[session]}] ${row.role} (${index + 1}/${chunks.length}): ${chunk}`);
}

function hit(question: Question, session: number, turn: number, score?: number): Hit {
  const sessionId = question.haystack_session_ids[session]!;
  return {
    memory: {
      content: stored(question, session, turn)[0]!,
      metadata: { tags: [sessionId], source: { type: 'conversation', sessionId } },
    },
    ...(score === undefined ? {} : { score }),
  };
}

function unitQuestion(): Question {
  return {
    question_id: 'unit-1',
    question_type: 'multi-session',
    question: 'a question of the unit test',
    answer: 'an answer of the unit test',
    question_date: '2031/02/01 (Sat) 09:00',
    haystack_session_ids: ['s1', 's2', 's3', 's4'],
    haystack_dates: [
      '2031/01/01 (Wed) 10:00',
      '2031/01/02 (Thu) 10:00',
      '2031/01/03 (Fri) 10:00',
      '2031/01/04 (Sat) 10:00',
    ],
    haystack_sessions: [
      [
        { role: 'user', content: 'alpha one', has_answer: true },
        { role: 'assistant', content: 'alpha two', has_answer: false },
      ],
      [
        { role: 'user', content: 'beta one', has_answer: true },
        { role: 'assistant', content: 'beta two', has_answer: true },
      ],
      [{ role: 'user', content: 'gamma one', has_answer: true }],
      [{ role: 'user', content: 'delta one' }],
    ],
    answer_session_ids: ['s1', 's2', 's3'],
  };
}

function contextTokens(question: Question, hits: Hit[]): number {
  const context = hits.map((row, index) => `[${index + 1}] ${row.memory.content}`).join('\n');
  return Math.round((context.length + question.question.length) / 4);
}

describe('questionCoverage', () => {
  it('counts evidence sessions and answer turns for two of three sessions', () => {
    const question = unitQuestion();
    const hits = [hit(question, 0, 0, 0.9), hit(question, 1, 0, 0.8), hit(question, 3, 0, 0.7)];
    const coverage = questionCoverage(question, hits) as Coverage;
    expect(coverage.evidenceSessions).toBe(3);
    expect(coverage.sessionsHit).toBe(2);
    expect(coverage.anySession).toBe(true);
    expect(coverage.allSessions).toBe(false);
    expect(coverage.answerTurns).toBe(4);
    expect(coverage.answerTurnsHit).toBe(2);
    expect(coverage.allAnswerTurns).toBe(false);
    expect(coverage.ranked).toBe(3);
    expect(coverage.returned).toBe(3);
    expect(coverage.contextTokensApprox).toBe(contextTokens(question, hits));
  });

  it('reports full coverage when every answer turn is returned', () => {
    const question = unitQuestion();
    const hits = [hit(question, 0, 0, 0.9), hit(question, 1, 0, 0.8), hit(question, 1, 1, 0.7), hit(question, 2, 0, 0.6)];
    const coverage = questionCoverage(question, hits) as Coverage;
    expect(coverage.sessionsHit).toBe(3);
    expect(coverage.allSessions).toBe(true);
    expect(coverage.answerTurnsHit).toBe(4);
    expect(coverage.allAnswerTurns).toBe(true);
  });

  it('counts a neighbour turn, a result without a score, as covered', () => {
    const question = unitQuestion();
    const hits = [hit(question, 0, 1, 0.8), hit(question, 0, 0)];
    const coverage = questionCoverage(question, hits) as Coverage;
    expect(coverage.sessionsHit).toBe(1);
    expect(coverage.answerTurnsHit).toBe(1);
    expect(coverage.ranked).toBe(1);
    expect(coverage.returned).toBe(2);
  });

  it('reads the session from source.sessionId and gives null answer-turn fields for distilled content', () => {
    const question = unitQuestion();
    const distilled: Hit = {
      memory: {
        content: 'a distilled fact that is no turn of the history',
        metadata: { tags: [], source: { type: 'conversation', sessionId: 's2' } },
      },
      score: 0.5,
    };
    const coverage = questionCoverage(question, [distilled]) as Coverage;
    expect(coverage.evidenceSessions).toBe(3);
    expect(coverage.sessionsHit).toBe(1);
    expect(coverage.anySession).toBe(true);
    expect(coverage.allSessions).toBe(false);
    expect(coverage.answerTurns).toBeNull();
    expect(coverage.answerTurnsHit).toBeNull();
    expect(coverage.allAnswerTurns).toBeNull();
  });

  it('gives null answer-turn fields when the caller says the store is not verbatim', () => {
    const question = unitQuestion();
    const coverage = questionCoverage(question, [hit(question, 0, 0, 0.9)], { verbatim: false }) as Coverage;
    expect(coverage.sessionsHit).toBe(1);
    expect(coverage.answerTurns).toBeNull();
    expect(coverage.answerTurnsHit).toBeNull();
    expect(coverage.allAnswerTurns).toBeNull();
  });

  it('counts an empty result list as a miss, not as unknown', () => {
    const question = unitQuestion();
    const coverage = questionCoverage(question, []) as Coverage;
    expect(coverage.sessionsHit).toBe(0);
    expect(coverage.anySession).toBe(false);
    expect(coverage.allSessions).toBe(false);
    expect(coverage.answerTurns).toBe(4);
    expect(coverage.answerTurnsHit).toBe(0);
    expect(coverage.allAnswerTurns).toBe(false);
    expect(coverage.ranked).toBe(0);
    expect(coverage.returned).toBe(0);
  });

  it('counts a long turn as hit only when the gold chunk is returned', () => {
    const question = unitQuestion();
    const long = `start ${'lorem ipsum '.repeat(800)}gold-span-end`;
    expect(long.length).toBeGreaterThan(TURN_CAP);
    question.answer = 'gold-span-end';
    question.haystack_sessions[2] = [{ role: 'user', content: long, has_answer: true }];
    const chunks = storedTurnTexts(question.haystack_dates[2], question.haystack_sessions[2]![0]!);
    expect(chunks.length).toBeGreaterThan(1);
    const goldChunk = chunks.find((text) => text.includes('gold-span-end'));
    const otherChunk = chunks.find((text) => text !== goldChunk);
    expect(goldChunk).toBeDefined();
    expect(otherChunk).toBeDefined();

    const later: Hit = {
      memory: {
        content: otherChunk!,
        metadata: { tags: ['s3'], source: { type: 'conversation', sessionId: 's3' } },
      },
      score: 0.9,
    };
    expect((questionCoverage(question, [later]) as Coverage).answerTurnsHit).toBe(0);

    const gold: Hit = {
      memory: {
        content: goldChunk!,
        metadata: { tags: ['s3'], source: { type: 'conversation', sessionId: 's3' } },
      },
      score: 0.9,
    };
    const coverage = questionCoverage(question, [gold]) as Coverage;
    expect(coverage.sessionsHit).toBe(1);
    expect(coverage.answerTurnsHit).toBe(1);

    const cut: Hit = {
      memory: {
        content: `[${question.haystack_dates[2]}] user: ${long.slice(0, TURN_CAP)}`,
        metadata: { tags: ['s3'], source: { type: 'conversation', sessionId: 's3' } },
      },
      score: 0.9,
    };
    expect((questionCoverage(question, [cut], { verbatim: true }) as Coverage).answerTurnsHit).toBe(0);
  });

  it('has no answer-turn share for a question without a marked turn', () => {
    const question = unitQuestion();
    for (const session of question.haystack_sessions) for (const turn of session) delete turn.has_answer;
    const coverage = questionCoverage(question, [hit(question, 0, 0, 0.9)]) as Coverage;
    expect(coverage.sessionsHit).toBe(1);
    expect(coverage.answerTurns).toBe(0);
    expect(coverage.answerTurnsHit).toBe(0);
    expect(coverage.allAnswerTurns).toBeNull();
  });
});

function cov(partial: Partial<Coverage> = {}): Coverage {
  return {
    evidenceSessions: 1,
    sessionsHit: 1,
    anySession: true,
    allSessions: true,
    answerTurns: 1,
    answerTurnsHit: 1,
    allAnswerTurns: true,
    ranked: 10,
    returned: 12,
    contextTokensApprox: 100,
    searchMs: 10,
    ...partial,
  };
}

function rec(id: string, type: string, coverage: Coverage, variant = 'default'): HarnessRecord {
  return { question_id: id, question_type: type, abstention: id.endsWith('_abs'), coverage: { [variant]: coverage } };
}

const missed = (partial: Partial<Coverage> = {}): Coverage =>
  cov({ evidenceSessions: 2, sessionsHit: 1, allSessions: false, answerTurns: 2, answerTurnsHit: 1, allAnswerTurns: false, ...partial });

describe('summarizeCoverage', () => {
  const records: HarnessRecord[] = [
    rec('a1', 'A', cov({ contextTokensApprox: 100, searchMs: 10 })),
    rec('a2', 'A', missed({ contextTokensApprox: 300, searchMs: 30 })),
    rec('b1', 'B', cov({ answerTurns: 0, answerTurnsHit: 0, allAnswerTurns: null, contextTokensApprox: 200, searchMs: 20 })),
    rec('b2_abs', 'B', cov({ sessionsHit: 0, anySession: false, allSessions: false, contextTokensApprox: 1000, searchMs: 90 })),
    { question_id: 'c1', question_type: 'C', error: 'search failed', coverage: {} },
  ];

  it('leaves abstention questions out of the shares and counts them', () => {
    const summary = summarizeCoverage(records);
    expect(summary.n).toBe(3);
    expect(summary.nAbstention).toBe(1);
    expect(summary.overall.n).toBe(3);
    expect(summary.overall.anySession).toBe(1);
    expect(summary.overall.allSessions).toBeCloseTo(2 / 3, 10);
    expect(summary.overall.contextTokensApprox).toBe(200);
    expect(summary.overall.searchLatencyMs).toEqual({ p50: 20, p95: 30 });
    expect(Object.keys(summary.perType).sort()).toEqual(['A', 'B']);
  });

  it('leaves questions without a marked turn out of the answer-turn shares', () => {
    const summary = summarizeCoverage(records);
    expect(summary.overall.nAnswerTurns).toBe(2);
    expect(summary.overall.allAnswerTurns).toBe(0.5);
    expect(summary.overall.answerTurnRecall).toBe(0.75);
    expect(summary.perType.A).toEqual({
      n: 2,
      anySession: 1,
      allSessions: 0.5,
      nAnswerTurns: 2,
      allAnswerTurns: 0.5,
      answerTurnRecall: 0.75,
      contextTokensApprox: 200,
      contextTokensP95: 300,
      searchLatencyMs: { p50: 30, p95: 30 },
    });
    expect(summary.perType.B).toEqual({
      n: 1,
      anySession: 1,
      allSessions: 1,
      nAnswerTurns: 0,
      allAnswerTurns: 0,
      answerTurnRecall: 0,
      contextTokensApprox: 200,
      contextTokensP95: 200,
      searchLatencyMs: { p50: 20, p95: 20 },
    });
  });

  it('summarizes the named variant only', () => {
    const mixed = [
      { ...rec('a1', 'A', cov()), coverage: { default: cov(), wide: missed() } },
      rec('a2', 'A', cov()),
    ];
    expect(summarizeCoverage(mixed, 'wide').n).toBe(1);
    expect(summarizeCoverage(mixed, 'wide').overall.allSessions).toBe(0);
    expect(summarizeCoverage(mixed, 'default').n).toBe(2);
    expect(summarizeCoverage(mixed).overall.allSessions).toBe(1);
  });

  it('gives zero counts for an empty input and does not divide by zero', () => {
    const summary = summarizeCoverage([]);
    expect(summary).toEqual({
      n: 0,
      nAbstention: 0,
      overall: {
        n: 0,
        anySession: 0,
        allSessions: 0,
        nAnswerTurns: 0,
        allAnswerTurns: 0,
        answerTurnRecall: 0,
        contextTokensApprox: 0,
        contextTokensP95: 0,
        searchLatencyMs: { p50: 0, p95: 0 },
      },
      perType: {},
    });
  });
});

function resultFile(records: HarnessRecord[], variant = 'default') {
  return { summary: { coverage: { [variant]: summarizeCoverage(records, variant) } }, records };
}

function many(type: string, count: number, misses = 0, tokens = 100): HarnessRecord[] {
  return Array.from({ length: count }, (_, index) =>
    rec(`${type}-${index}`, type, index < misses ? missed({ contextTokensApprox: tokens }) : cov({ contextTokensApprox: tokens })),
  );
}

describe('compareCoverage', () => {
  const baseline = resultFile([...many('A', 4), ...many('B', 4)]);

  it('returns 0 for two equal files', () => {
    const outcome = compareCoverage(baseline, baseline);
    expect(outcome.code).toBe(0);
    expect(outcome.paired).toBe(8);
    expect(outcome.differing).toBe(0);
  });

  it('returns 10 when a share of one question type drops by more than 2 points', () => {
    const result = resultFile([...many('A', 4, 1), ...many('B', 4)]);
    const outcome = compareCoverage(result, baseline);
    expect(outcome.code).toBe(10);
    expect(outcome.differing).toBe(1);
  });

  it('accepts a drop of exactly 2 points and rejects 3 points', () => {
    const wide = resultFile(many('A', 100));
    expect(compareCoverage(resultFile(many('A', 100, 2)), wide).code).toBe(0);
    expect(compareCoverage(resultFile(many('A', 100, 3)), wide).code).toBe(10);
  });

  it('returns 10 for more than 5 percent more context tokens', () => {
    const wide = resultFile(many('A', 10, 0, 100));
    expect(compareCoverage(resultFile(many('A', 10, 0, 105)), wide).code).toBe(0);
    expect(compareCoverage(resultFile(many('A', 10, 0, 106)), wide).code).toBe(10);
  });

  it('returns 11 when a min-gain is not reached and 0 when it is', () => {
    const low = resultFile([...many('A', 4, 2), ...many('B', 4)]);
    const better = resultFile([...many('A', 4, 1), ...many('B', 4)]);
    expect(compareCoverage(low, low, { minGain: ['A:allSessions:5'] }).code).toBe(11);
    expect(compareCoverage(better, low, { minGain: ['A:allSessions:30'] }).code).toBe(11);
    expect(compareCoverage(better, low, { minGain: ['A:allSessions:25'] }).code).toBe(0);
    expect(compareCoverage(better, low, { minGain: ['A:allAnswerTurns:25', 'overall:answerTurnRecall:5'] }).code).toBe(0);
  });

  it('allows more context tokens only with a min-gain that is reached', () => {
    const low = resultFile(many('A', 4, 2, 100));
    const betterAndLarger = resultFile(many('A', 4, 1, 200));
    expect(compareCoverage(betterAndLarger, low).code).toBe(10);
    expect(compareCoverage(betterAndLarger, low, { minGain: ['A:allSessions:25'] }).code).toBe(0);
    expect(compareCoverage(betterAndLarger, low, { minGain: ['A:allSessions:30'] }).code).toBe(10);
  });

  it('returns 20 for a file without a summary, without records or with a malformed min-gain', () => {
    expect(compareCoverage({ records: baseline.records }, baseline).code).toBe(20);
    expect(compareCoverage(baseline, { summary: baseline.summary }).code).toBe(20);
    expect(compareCoverage(null, baseline).code).toBe(20);
    expect(compareCoverage(baseline, baseline, { minGain: ['A:allSessions'] }).code).toBe(20);
    expect(compareCoverage(baseline, baseline, { minGain: ['A:unknownMetric:5'] }).code).toBe(20);
    expect(compareCoverage(baseline, baseline, { minGain: ['Z:allSessions:5'] }).code).toBe(20);
    expect(compareCoverage(baseline, baseline, { variant: 'absent' }).code).toBe(20);
  });

  it('uses only the questions both files have', () => {
    const smaller = resultFile([
      ...many('A', 3),
      rec('extra-1', 'A', missed()),
      rec('extra-2', 'A', missed()),
      ...many('B', 4),
    ]);
    const outcome = compareCoverage(smaller, baseline);
    expect(outcome.code).toBe(0);
    expect(outcome.paired).toBe(7);
  });

  it('compares the named variant', () => {
    const records = many('A', 4).map((row, index) => ({
      ...row,
      coverage: { default: cov(), wide: index === 0 ? missed() : cov() },
    }));
    const base = { summary: { coverage: {} }, records: many('A', 4).map((row) => ({ ...row, coverage: { default: cov(), wide: cov() } })) };
    const result = { summary: { coverage: {} }, records };
    expect(compareCoverage(result, base, { variant: 'default' }).code).toBe(0);
    expect(compareCoverage(result, base, { variant: 'wide' }).code).toBe(10);
  });
});

describe('coverage.mjs command line', () => {
  function runCompare(result: unknown, baseline: unknown, extra: string[] = []) {
    const dir = tempDir('lme-cov-cli-');
    const args = [coverageScript];
    if (result !== undefined) {
      writeFileSync(join(dir, 'result.json'), typeof result === 'string' ? result : JSON.stringify(result));
      args.push('--result', join(dir, 'result.json'));
    }
    if (baseline !== undefined) {
      writeFileSync(join(dir, 'baseline.json'), typeof baseline === 'string' ? baseline : JSON.stringify(baseline));
      args.push('--baseline', join(dir, 'baseline.json'));
    }
    const proc = spawnSync(process.execPath, [...args, ...extra], { encoding: 'utf8' });
    return { status: proc.status, stdout: proc.stdout ?? '', stderr: proc.stderr ?? '' };
  }

  const baseline = resultFile([...many('A', 4), ...many('B', 4)]);
  const worse = resultFile([...many('A', 4, 1), ...many('B', 4)]);

  it('exits 0 when the baseline holds', () => {
    const proc = runCompare(baseline, baseline);
    expect(proc.status, proc.stderr).toBe(0);
    expect(proc.stdout).toContain('coverage: exit 0');
  });

  it('exits 10 on a regression', () => {
    expect(runCompare(worse, baseline).status).toBe(10);
  });

  it('exits 11 when a min-gain is not reached, and 0 when it is', () => {
    expect(runCompare(baseline, baseline, ['--min-gain', 'A:allSessions:5']).status).toBe(11);
    expect(runCompare(baseline, worse, ['--min-gain', 'A:allSessions:25', '--min-gain', 'A:allAnswerTurns:25']).status).toBe(0);
    expect(runCompare(baseline, worse, ['--min-gain', 'A:allSessions:25', '--min-gain', 'B:allSessions:1']).status).toBe(11);
  });

  it('exits 20 on a harness error', () => {
    expect(runCompare(baseline, undefined).status).toBe(20);
    expect(runCompare('{ not json', baseline).status).toBe(20);
    expect(runCompare({ records: [] }, baseline).status).toBe(20);
    expect(runCompare(baseline, baseline, ['--min-gain', 'nonsense']).status).toBe(20);
    expect(runCompare(baseline, baseline, ['--variant', 'absent']).status).toBe(20);
  });
});

interface HarnessRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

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

interface OutFile {
  summary: {
    retrievalOnly?: boolean;
    n: number;
    errors: number;
    coverage: Record<string, { n: number; nAbstention: number; overall: Record<string, unknown>; perType: Record<string, unknown> }>;
    [key: string]: unknown;
  };
  records: HarnessRecord[];
}

function stubEnv(stub: EmbeddingStub): Record<string, string> {
  return { OPENAI_BASE_URL: stub.url, OPENAI_API_KEY: 'stub-key' };
}

/** One retrieval-only run over the fixture with an embedded store under a fresh directory. */
async function retrievalRun(stub: EmbeddingStub, extra: string[] = []) {
  const dir = tempDir('lme-cov-run-');
  const out = join(dir, 'out.json');
  const proc = await runHarness(
    ['--data', fixturePath, '--data-dir', join(dir, 'store'), '--mode', 'substrate', '--embedding', 'env', '--retrieval-only', '--out', out, ...extra],
    stubEnv(stub),
  );
  const text = existsSync(out) ? readFileSync(out, 'utf8') : '';
  return { proc, out, text, file: (text ? JSON.parse(text) : null) as OutFile | null };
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

function byId(file: OutFile, id: string): HarnessRecord {
  const row = file.records.find((record) => record.question_id === id);
  if (!row) throw new Error(`no record for ${id}`);
  return row;
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Question[];
const fixtureTurns = fixture.reduce(
  (sum, question) =>
    sum +
    question.haystack_sessions
      .flat()
      .filter((turn) => turn.content.trim().length > 0)
      .reduce((count, turn) => count + chunkTurnContent(turn.content).length, 0),
  0,
);

describe('fixture lme-mini', () => {
  it('has the shape of the data set and the cases the harness tests need', () => {
    expect(fixture.length).toBeGreaterThanOrEqual(4);
    const evidenceCounts = fixture.map((question) => question.answer_session_ids.length);
    expect(evidenceCounts).toContain(1);
    expect(evidenceCounts).toContain(3);
    expect(fixture.some((question) => question.question_id.endsWith('_abs'))).toBe(true);
    const unmarked = fixture.filter(
      (question) =>
        !question.question_id.endsWith('_abs') &&
        !question.haystack_sessions.flat().some((turn) => turn.has_answer === true),
    );
    expect(unmarked.length).toBeGreaterThanOrEqual(1);
    for (const question of fixture) {
      expect(question.haystack_sessions.length).toBe(question.haystack_session_ids.length);
      expect(question.haystack_sessions.length).toBe(question.haystack_dates.length);
      for (const id of question.answer_session_ids) expect(question.haystack_session_ids).toContain(id);
      expect(typeof question.question_date).toBe('string');
    }
  });

  it('carries a marker in every question, answer and turn text, and no turn text twice', () => {
    const turns: string[] = [];
    for (const question of fixture) {
      expect(question.question).toContain(QUESTION_MARK);
      expect(question.answer).toContain(ANSWER_MARK);
      expect(question.question_id).not.toContain('zqx');
      question.haystack_sessions.forEach((session, index) => {
        expect(question.haystack_session_ids[index]).not.toContain('zqx');
        session.forEach((turn, position) => {
          expect(turn.content).toContain(TURN_MARK);
          turns.push(...stored(question, index, position));
        });
      });
    }
    expect(new Set(turns).size).toBe(turns.length);
    expect(turns.length).toBe(fixtureTurns);
  });
});

describe('run.mjs --retrieval-only', () => {
  it('ends with exit 0, calls no reader or judge, and writes coverage without any text', async () => {
    const stub = await startEmbeddingStub();
    try {
      const { proc, text, file } = await retrievalRun(stub);
      expect(proc.code, proc.stderr).toBe(0);
      expect(stub.counts['/chat/completions']).toBeUndefined();
      expect(stub.counts['/embeddings']).toBeGreaterThan(0);
      expect(file).not.toBeNull();

      const summary = file!.summary;
      expect(summary.retrievalOnly).toBe(true);
      expect(summary).not.toHaveProperty('accuracy');
      expect(summary).not.toHaveProperty('perCategory');
      expect(summary.n).toBe(fixture.length);
      expect(summary.errors).toBe(0);
      expect(Object.keys(summary.coverage)).toEqual(['default']);
      expect(summary.coverage['default']!.n).toBe(fixture.length - 1);
      expect(summary.coverage['default']!.nAbstention).toBe(1);
      expect(Object.keys(summary.coverage['default']!.perType).sort()).toEqual([
        'knowledge-update',
        'multi-session',
        'single-session-user',
        'temporal-reasoning',
      ]);

      expect(file!.records).toHaveLength(fixture.length);
      for (const record of file!.records) {
        expect(record).not.toHaveProperty('hypothesis');
        expect(record).not.toHaveProperty('correct');
        expect(record).not.toHaveProperty('error');
        expect(Object.keys(record.coverage)).toEqual(['default']);
        const coverage = record.coverage['default']!;
        expect(typeof coverage.evidenceSessions).toBe('number');
        expect(typeof coverage.sessionsHit).toBe('number');
        expect(typeof coverage.anySession).toBe('boolean');
        expect(typeof coverage.allSessions).toBe('boolean');
        expect(typeof coverage.answerTurns).toBe('number');
        expect(typeof coverage.answerTurnsHit).toBe('number');
        expect(typeof coverage.contextTokensApprox).toBe('number');
        expect(typeof coverage.searchMs).toBe('number');
        expect(coverage.ranked).toBeGreaterThan(3);
        expect(coverage.returned).toBeGreaterThanOrEqual(coverage.ranked);
      }

      // Eight turns and a limit of 10: every turn is returned. The 2,736-character
      // turn stays one memory under the 8,000-character store cap.
      const single = byId(file!, 'mini-single-1').coverage['default']!;
      expect(single.evidenceSessions).toBe(1);
      expect(single.sessionsHit).toBe(1);
      expect(single.allSessions).toBe(true);
      expect(single.answerTurns).toBe(2);
      expect(single.answerTurnsHit).toBe(2);
      expect(single.allAnswerTurns).toBe(true);
      expect(single.ranked).toBe(8);
      expect(single.returned).toBe(8);

      const multi = byId(file!, 'mini-multi-1').coverage['default']!;
      expect(multi.evidenceSessions).toBe(3);
      expect(multi.answerTurns).toBe(4);
      expect(multi.ranked).toBe(10);

      const unmarked = byId(file!, 'mini-update-1').coverage['default']!;
      expect(unmarked.evidenceSessions).toBe(1);
      expect(unmarked.answerTurns).toBe(0);
      expect(unmarked.allAnswerTurns).toBeNull();

      for (const marker of MARKERS) {
        expect(text, marker).not.toContain(marker);
        expect(proc.stdout, marker).not.toContain(marker);
        expect(proc.stderr, marker).not.toContain(marker);
      }
    } finally {
      await stub.stop();
    }
  }, 120000);

  it('gives the same coverage fields in two runs', async () => {
    const stub = await startEmbeddingStub();
    try {
      const first = await retrievalRun(stub);
      const second = await retrievalRun(stub);
      expect(first.proc.code, first.proc.stderr).toBe(0);
      expect(second.proc.code, second.proc.stderr).toBe(0);
      expect(stable(first.file!.records)).toEqual(stable(second.file!.records));
      expect(stable(first.file!.records)).toHaveLength(fixture.length);
    } finally {
      await stub.stop();
    }
  }, 120000);

  it('with --embed-cache the second run embeds the questions only', async () => {
    const stub = await startEmbeddingStub();
    try {
      const cache = tempDir('lme-cov-cache-');
      const first = await retrievalRun(stub, ['--embed-cache', cache]);
      expect(first.proc.code, first.proc.stderr).toBe(0);
      const firstInputs = stub.inputs.slice();
      expect(firstInputs.filter((text) => text.startsWith('[2031/'))).toHaveLength(fixtureTurns);
      expect(readdirSync(cache).length).toBeGreaterThan(0);

      const second = await retrievalRun(stub, ['--embed-cache', cache]);
      expect(second.proc.code, second.proc.stderr).toBe(0);
      const secondInputs = stub.inputs.slice(firstInputs.length);
      expect(secondInputs.filter((text) => text.startsWith('[2031/'))).toHaveLength(0);
      expect(secondInputs.filter((text) => text.includes(QUESTION_MARK))).toHaveLength(fixture.length);
      expect(stable(second.file!.records)).toEqual(stable(first.file!.records));
    } finally {
      await stub.stop();
    }
  }, 120000);

  it('with --variants every record has coverage for each name and the turns are embedded once', async () => {
    const stub = await startEmbeddingStub();
    try {
      const dir = tempDir('lme-cov-variants-');
      const variants = join(dir, 'variants.json');
      writeFileSync(variants, JSON.stringify({ default: {}, narrow: { limit: 3, expandTurns: 0 } }));
      const { proc, file } = await retrievalRun(stub, ['--variants', variants]);
      expect(proc.code, proc.stderr).toBe(0);
      expect(Object.keys(file!.summary.coverage).sort()).toEqual(['default', 'narrow']);
      for (const record of file!.records) {
        expect(Object.keys(record.coverage).sort()).toEqual(['default', 'narrow']);
        expect(record.coverage['default']!.ranked).toBeGreaterThan(3);
        expect(record.coverage['narrow']!.ranked).toBe(3);
        expect(record.coverage['narrow']!.returned).toBeGreaterThanOrEqual(3);
        expect(record.coverage['narrow']!.contextTokensApprox).toBeLessThan(record.coverage['default']!.contextTokensApprox);
      }
      const turnInputs = stub.inputs.filter((text) => text.startsWith('[2031/'));
      expect(turnInputs).toHaveLength(fixtureTurns);
      expect(new Set(turnInputs).size).toBe(fixtureTurns);
    } finally {
      await stub.stop();
    }
  }, 120000);

  it('--search-opts changes the number of ranked results and cannot set the namespace', async () => {
    const stub = await startEmbeddingStub();
    try {
      const { proc, file } = await retrievalRun(stub, ['--search-opts', '{"limit":3,"namespace":"another_namespace"}']);
      expect(proc.code, proc.stderr).toBe(0);
      expect(file!.summary.errors).toBe(0);
      for (const record of file!.records) {
        const coverage = record.coverage['default']!;
        expect(coverage.ranked).toBe(3);
        expect(coverage.returned).toBeGreaterThanOrEqual(3);
      }
      expect(file!.records.some((record) => record.coverage['default']!.sessionsHit > 0)).toBe(true);
    } finally {
      await stub.stop();
    }
  }, 120000);
});

describe('run.mjs flags outside a retrieval-only run', () => {
  it('a run with reader and judge keeps its fields and gains coverage, also with --search-opts', async () => {
    const stub = await startEmbeddingStub();
    try {
      const dir = tempDir('lme-cov-full-');
      const out = join(dir, 'out.json');
      const proc = await runHarness(
        ['--data', fixturePath, '--data-dir', join(dir, 'store'), '--mode', 'substrate', '--out', out, '--search-opts', '{"limit":3}'],
        stubEnv(stub),
      );
      expect(proc.code, proc.stderr).toBe(0);
      expect(stub.counts['/chat/completions']).toBe(fixture.length * 2);
      const file = JSON.parse(readFileSync(out, 'utf8')) as OutFile;
      expect(file.summary).not.toHaveProperty('retrievalOnly');
      expect(file.summary).toHaveProperty('accuracy');
      expect(file.summary).toHaveProperty('perCategory');
      expect(file.summary).toHaveProperty('retrievalRecallAtK');
      expect(file.summary).toHaveProperty('avgContextTokens');
      expect(file.summary).toHaveProperty('tokens');
      expect(file.summary).toHaveProperty('models');
      expect(Object.keys(file.summary.coverage)).toEqual(['default']);
      for (const record of file.records) {
        expect(record['hypothesis']).toBe('stub');
        expect(record['correct']).toBe(false);
        expect(typeof record['retrievalHit']).toBe('boolean');
        expect(record.coverage['default']!.ranked).toBe(3);
      }
    } finally {
      await stub.stop();
    }
  }, 120000);

  it('ends with exit 20 for a malformed --search-opts, an unreadable --variants file and an unknown flag value', async () => {
    const stub = await startEmbeddingStub();
    try {
      const dir = tempDir('lme-cov-bad-');
      const base = ['--data', fixturePath, '--data-dir', join(dir, 'store'), '--retrieval-only', '--out', join(dir, 'out.json')];
      const malformed = await runHarness([...base, '--search-opts', '{limit:3'], stubEnv(stub));
      expect(malformed.code, malformed.stderr).toBe(20);
      expect(malformed.stderr).toContain('harness error');

      const notAnObject = await runHarness([...base, '--search-opts', '[1,2]'], stubEnv(stub));
      expect(notAnObject.code, notAnObject.stderr).toBe(20);

      const unreadable = await runHarness([...base, '--variants', join(dir, 'missing.json')], stubEnv(stub));
      expect(unreadable.code, unreadable.stderr).toBe(20);

      const badVariants = join(dir, 'bad-variants.json');
      writeFileSync(badVariants, '{"default": 5}');
      const malformedVariants = await runHarness([...base, '--variants', badVariants], stubEnv(stub));
      expect(malformedVariants.code, malformedVariants.stderr).toBe(20);

      const unknownEmbedding = await runHarness([...base, '--embedding', 'remote'], stubEnv(stub));
      expect(unknownEmbedding.code, unknownEmbedding.stderr).toBe(20);

      const goodVariants = join(dir, 'variants.json');
      writeFileSync(goodVariants, JSON.stringify({ default: {} }));
      const withoutRetrievalOnly = await runHarness(
        ['--data', fixturePath, '--data-dir', join(dir, 'store'), '--out', join(dir, 'out.json'), '--variants', goodVariants],
        stubEnv(stub),
      );
      expect(withoutRetrievalOnly.code, withoutRetrievalOnly.stderr).toBe(20);

      expect(stub.counts['/embeddings']).toBeUndefined();
      expect(existsSync(join(dir, 'out.json'))).toBe(false);
    } finally {
      await stub.stop();
    }
  }, 120000);

  it('ends with the usage text and exit 1 without OPENAI_API_KEY, unless the run needs no key', async () => {
    const dir = tempDir('lme-cov-usage-');
    const base = ['--data', fixturePath, '--data-dir', join(dir, 'store'), '--out', join(dir, 'out.json')];
    const full = await runHarness(base, {});
    expect(full.code).toBe(1);
    expect(full.stderr).toContain('Usage:');

    const retrievalWithEnvEmbeddings = await runHarness([...base, '--retrieval-only', '--embedding', 'env'], {});
    expect(retrievalWithEnvEmbeddings.code).toBe(1);
    expect(retrievalWithEnvEmbeddings.stderr).toContain('Usage:');

    const noData = await runHarness(['--retrieval-only', '--embedding', 'local'], {});
    expect(noData.code).toBe(1);
    expect(noData.stderr).toContain('Usage:');
    expect(existsSync(join(dir, 'out.json'))).toBe(false);
  }, 120000);
});
