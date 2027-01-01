/**
 * K.27: counting and aggregation in the answer path of the core.
 *
 * A `MemoryService` on the embedded store in a temporary data directory, with
 * the embeddings `fetch` replaced, and a scripted `AnswerModel` that records
 * every request. The answer service searches one namespace, builds a numbered
 * context and asks the model for an enumeration, a `COMPUTE:` line and an
 * answer. With `decompose` it first asks the model for sub-queries, from the
 * question alone, and searches with the question and the sub-queries.
 *
 * Every memory, question and reply in this file is written for the test.
 * Nothing is sent to a network.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as coreModule from '../../packages/core/src/index.js';
import { MemoryService, MemoryType, embeddedSurrealUrl, type SearchResult } from '../../packages/core/src/index.js';

const DIM = 8;
const REFUSAL = 'I do not have that information in my memory.';
const origFetch = globalThis.fetch;

/** A vector whose similarity to the query falls as `rank` grows. */
function near(rank: number): number[] {
  const vector = new Array<number>(DIM).fill(0);
  vector[0] = Math.cos(rank * 0.1);
  vector[1] = Math.sin(rank * 0.1);
  return vector;
}

/** Every query gets the same vector; the memories are stored with their own. */
function mockEmbeddings(): void {
  globalThis.fetch = (async (url: unknown, init?: unknown) => {
    if (String(url).includes('/embeddings')) {
      const body = JSON.parse(String((init as RequestInit).body)) as { input: string[] };
      return {
        ok: true,
        json: async () => ({ data: body.input.map((_text, index) => ({ embedding: near(0), index })) }),
      } as unknown as Response;
    }
    return origFetch(url as any, init as any);
  }) as typeof fetch;
}

// ---------------------------------------------------------------------------
// The interface under test, as this file uses it
// ---------------------------------------------------------------------------
interface ModelReply {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

interface ModelRequest {
  system: string;
  user: string;
  maxOutputTokens: number;
}

interface Note {
  label: string;
  memoryId?: string;
  date?: string;
  quote: string;
  furtherLabels?: string[];
  value?: string;
}

interface AnswerOptions {
  namespace: string;
  search?: Record<string, unknown>;
  now?: Date | string;
  maxContextChars?: number;
  includeResults?: boolean;
  decompose?: 'off' | 'auto' | 'always';
}

interface AnswerResult {
  answer: string;
  abstained: boolean;
  notes: Note[];
  notesDropped: number;
  computation?: string;
  mode: 'hybrid' | 'semantic' | 'text';
  decomposition: { planCalled: boolean; needed: boolean; queries: string[] };
  context: { entries: number; characters: number; entriesLeftOut: number };
  usage: { calls: number; inputTokens: number; outputTokens: number };
  protocol: { version: string; hash: string };
  results?: SearchResult[];
}

interface SearchPort {
  searchByText(query: string, options: Record<string, unknown>): Promise<{ results: SearchResult[]; mode: string }>;
  searchByQueries(queries: string[], options: Record<string, unknown>): Promise<{ results: SearchResult[]; mode: string }>;
}

interface AnswerServiceLike {
  isEnabled(): boolean;
  answer(question: string, options: AnswerOptions): Promise<AnswerResult>;
}

interface Core {
  AnswerService: new (
    memory: SearchPort,
    model: { completeText(system: string, user: string, maxOutputTokens: number): Promise<ModelReply | null> } | null,
  ) => AnswerServiceLike;
  ANSWER_SYSTEM_TEXT: string;
  ANSWER_PROTOCOL_PARTS: Readonly<Record<string, string>>;
  ANSWER_PROTOCOL_VERSION: string;
  ANSWER_PROTOCOL_HASH: string;
  QUERY_PLAN_SYSTEM_TEXT: string;
  QUERY_PLAN_HASH: string;
  QUERY_PLAN_MAX_OUTPUT_TOKENS: number;
  DECOMPOSE_CUES: readonly string[];
  hasDecomposeCue(question: string): boolean;
  parseQueryPlan(reply: string | null, question: string): { needed: boolean; queries: string[] };
  parseReply(reply: string): {
    notes: Array<{ labels: string[]; quote: string; value?: string }>;
    dropped: number;
    computation?: string;
    answer: string;
  };
}

const core = coreModule as unknown as Partial<Core>;

/** The exports of the ticket, or a failed test that says which one is missing. */
function api(): Core {
  for (const name of [
    'AnswerService',
    'ANSWER_SYSTEM_TEXT',
    'ANSWER_PROTOCOL_PARTS',
    'QUERY_PLAN_SYSTEM_TEXT',
    'DECOMPOSE_CUES',
    'hasDecomposeCue',
    'parseQueryPlan',
    'parseReply',
  ] as const) {
    expect(core[name], `missing functionality: the core does not export ${name}`).toBeDefined();
  }
  return core as Core;
}

// ---------------------------------------------------------------------------
// Store and fake model
// ---------------------------------------------------------------------------
const dataDir = mkdtempSync(join(tmpdir(), 'nc-answer-aggregation-'));
const run = Date.now();
const NS = `answer_aggregation_${run}`;
const OTHER_NS = `answer_aggregation_other_${run}`;

const CELLO = 'user: I bought a cello at the spring fair and carried it home on the tram.';
const CLARINET = 'user: On Saturday I picked up a used clarinet from the music school.';
const CELLO_AGAIN = 'user: The cello I bought at the spring fair needed new strings, so I changed them today.';
const MANDOLIN = 'user: Yesterday I bought a mandolin from a friend who is moving abroad.';
const DRUMS = 'user: The drum kit I ordered has arrived, it is set up in the garage now.';
const HARP_PROPOSAL = 'assistant: You could also buy a harp next year, once the garage is cleared.';
const OTHER_SECRET = 'user: I bought a zither and a theremin for the quasarvault collection.';

const DATES: Record<string, string> = {
  [CELLO]: '2031-03-02',
  [CLARINET]: '2031-03-19',
  [CELLO_AGAIN]: '2031-04-05',
  [MANDOLIN]: '2031-04-11',
  [DRUMS]: '2031-04-20',
  [HARP_PROPOSAL]: '2031-04-21',
};

const COUNT_QUESTION = 'How many instruments did I buy this year?';
const PLAIN_QUESTION = 'Which instrument needed new strings?';

let memory: MemoryService;
const idOf: Record<string, string> = {};

class FakeModel {
  readonly requests: ModelRequest[] = [];

  constructor(private readonly reply: (request: ModelRequest, index: number) => ModelReply | null) {}

  async completeText(system: string, user: string, maxOutputTokens: number): Promise<ModelReply | null> {
    const request = { system, user, maxOutputTokens };
    this.requests.push(request);
    return this.reply(request, this.requests.length - 1);
  }
}

interface Spy {
  port: SearchPort;
  text: string[];
  queries: string[][];
  options: Array<Record<string, unknown>>;
}

/** The two searches of the memory service, with every call recorded. */
function spy(): Spy {
  const seen: Spy = {
    text: [],
    queries: [],
    options: [],
    port: {
      searchByText: (query, options) => {
        seen.text.push(query);
        seen.options.push(options);
        return memory.searchByText(query, options);
      },
      searchByQueries: (queries, options) => {
        seen.queries.push([...queries]);
        seen.options.push(options);
        const method = (memory as unknown as { searchByQueries?: SearchPort['searchByQueries'] }).searchByQueries;
        expect(typeof method, 'missing functionality: MemoryService has no method searchByQueries').toBe('function');
        return method!.call(memory, queries, options);
      },
    },
  };
  return seen;
}

/** The entries of a user text of the answer call: content to label. */
function labelsOf(user: string): Map<string, string> {
  const labels = new Map<string, string>();
  const block = /^\[(\d+)\] (\d{4}-\d{2}-\d{2})\n(.+)$/gm;
  for (const match of user.matchAll(block)) labels.set(match[3]!, match[1]!);
  return labels;
}

const isPlan = (request: ModelRequest): boolean => request.system === api().QUERY_PLAN_SYSTEM_TEXT;
const plan = (needed: boolean, queries: string[], tokens = { in: 60, out: 25 }): ModelReply => ({
  text: JSON.stringify({ needed, queries }),
  inputTokens: tokens.in,
  outputTokens: tokens.out,
});

/** The enumeration a model is asked for: four occurrences, one of them stated by two entries. */
function enumeration(request: ModelRequest): ModelReply {
  const label = labelsOf(request.user);
  const text = [
    'NOTES:',
    `- [${label.get(CELLO)}, ${label.get(CELLO_AGAIN)}] "I bought a cello at the spring fair" => cello`,
    `- [${label.get(CLARINET)}] "I picked up a used clarinet" => clarinet`,
    `- [${label.get(MANDOLIN)}] "I bought a mandolin from a friend" => mandolin`,
    `- [${label.get(DRUMS)}] "The drum kit I ordered has arrived" => drum kit`,
    'COMPUTE: 1 + 1 + 1 + 1 = 4',
    'ANSWER: You bought 4 instruments this year.',
  ].join('\n');
  return { text, inputTokens: 900, outputTokens: 120 };
}

const plainReply = (request: ModelRequest): ModelReply => ({
  text: `NOTES:\n- [${labelsOf(request.user).get(CELLO_AGAIN)}] "needed new strings"\nANSWER: The cello.`,
  inputTokens: 800,
  outputTokens: 30,
});

function service(model: FakeModel | null, search = spy()): { answers: AnswerServiceLike; search: Spy } {
  const { AnswerService } = api();
  return { answers: new AnswerService(search.port, model), search };
}

beforeAll(async () => {
  mockEmbeddings();
  memory = new MemoryService({
    surrealdb: { url: embeddedSurrealUrl(dataDir), user: 'root', pass: 'root', namespace: 'memory', database: 'stack' },
    vectorStore: { kind: 'surreal', dimension: DIM },
    embedding: { apiKey: 'test-key', baseUrl: 'http://embed.test/v1' },
  } as ConstructorParameters<typeof MemoryService>[0]);
  await memory.connect();
  const turns = [CELLO, CLARINET, CELLO_AGAIN, MANDOLIN, DRUMS, HARP_PROPOSAL];
  for (let index = 0; index < turns.length; index += 1) {
    const content = turns[index]!;
    const created = await memory.createMemory({
      content,
      memoryType: MemoryType.EPISODIC,
      namespace: NS,
      embedding: near(index + 1),
      source: { type: 'conversation', sessionId: `sess-${index}`, timestamp: new Date(`${DATES[content]}T09:30:00Z`) },
    });
    idOf[content] = created.id.id;
  }
  await memory.createMemory({
    content: OTHER_SECRET,
    memoryType: MemoryType.EPISODIC,
    namespace: OTHER_NS,
    embedding: near(0),
    source: { type: 'conversation', sessionId: 'sess-other', timestamp: new Date('2031-04-02T09:30:00Z') },
  });
}, 120000);

afterAll(async () => {
  globalThis.fetch = origFetch;
  await memory?.disconnect().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
describe('the protocol of the answer call', () => {
  it('has one system text with the counting part, and names no data set, no question type and no cost', () => {
    const { ANSWER_SYSTEM_TEXT, ANSWER_PROTOCOL_PARTS, ANSWER_PROTOCOL_HASH, ANSWER_PROTOCOL_VERSION } = api();
    const counting = ANSWER_PROTOCOL_PARTS['counting'];
    expect(typeof counting).toBe('string');
    expect(ANSWER_SYSTEM_TEXT).toContain(counting!);
    for (const word of ['count', 'total', 'sum', 'difference', 'average', 'first', 'last', 'most', 'least']) {
      expect(counting, `the counting part names "${word}"`).toContain(word);
    }
    expect(counting).toContain('COMPUTE:');
    expect(counting).toContain(' => ');
    expect(ANSWER_SYSTEM_TEXT).toContain('NOTES:');
    expect(ANSWER_SYSTEM_TEXT).toContain('ANSWER:');
    expect(ANSWER_SYSTEM_TEXT).toContain(REFUSAL);
    expect(ANSWER_SYSTEM_TEXT).toBe(Object.values(ANSWER_PROTOCOL_PARTS).join('\n\n'));
    for (const forbidden of [
      /longmemeval/i,
      /benchmark/i,
      /data ?set/i,
      /question[ _-]?type/i,
      /multi-session/i,
      /single-session/i,
      /temporal-reasoning/i,
      /knowledge-update/i,
      /\$/,
      /\b(?:price|cost|dollar|euro)s?\b/i,
    ]) {
      expect(ANSWER_SYSTEM_TEXT).not.toMatch(forbidden);
    }
    expect(ANSWER_PROTOCOL_HASH).toBe(createHash('sha256').update(ANSWER_SYSTEM_TEXT).digest('hex'));
    expect(ANSWER_PROTOCOL_VERSION.length).toBeGreaterThan(0);
  });

  it('sends the same system text for a counting question and for another question', async () => {
    const model = new FakeModel((request) => (request.user.includes(COUNT_QUESTION) ? enumeration(request) : plainReply(request)));
    const { answers } = service(model);
    await answers.answer(COUNT_QUESTION, { namespace: NS, now: '2031-04-27T12:00:00Z' });
    await answers.answer(PLAIN_QUESTION, { namespace: NS, now: '2031-04-27T12:00:00Z' });
    expect(model.requests).toHaveLength(2);
    expect(model.requests[0]!.system).toBe(api().ANSWER_SYSTEM_TEXT);
    expect(model.requests[1]!.system).toBe(api().ANSWER_SYSTEM_TEXT);
    expect(model.requests[0]!.user).toContain('Current date: 2031-04-27');
    expect(model.requests[0]!.user.endsWith(`Question: ${COUNT_QUESTION}`)).toBe(true);
  });

  it('reads an enumeration into notes with values and dates, the computation and the answer', async () => {
    const model = new FakeModel(enumeration);
    const { answers } = service(model);
    const result = await answers.answer(COUNT_QUESTION, { namespace: NS, now: '2031-04-27T12:00:00Z' });

    expect(result.answer).toBe('You bought 4 instruments this year.');
    expect(result.abstained).toBe(false);
    expect(result.computation).toBe('1 + 1 + 1 + 1 = 4');
    expect(result.notesDropped).toBe(0);
    expect(result.notes).toHaveLength(4);
    expect(result.notes.map((note) => note.value)).toEqual(['cello', 'clarinet', 'mandolin', 'drum kit']);
    expect(result.notes.map((note) => note.date)).toEqual(['2031-03-02', '2031-03-19', '2031-04-11', '2031-04-20']);
    expect(result.notes.map((note) => note.memoryId)).toEqual([idOf[CELLO], idOf[CLARINET], idOf[MANDOLIN], idOf[DRUMS]]);
    const labels = labelsOf(model.requests[0]!.user);
    expect(result.notes[0]!.furtherLabels).toEqual([labels.get(CELLO_AGAIN)]);
    expect(result.notes[1]!.furtherLabels).toBeUndefined();
    expect(result.notes[0]!.quote).toBe('I bought a cello at the spring fair');
    expect(result.context.entries).toBe(6);
    expect(result.context.entriesLeftOut).toBe(0);
  });

  it('returns no computation for a reply without a COMPUTE: line', async () => {
    const model = new FakeModel(plainReply);
    const { answers } = service(model);
    const result = await answers.answer(PLAIN_QUESTION, { namespace: NS });
    expect(result.answer).toBe('The cello.');
    expect(result.computation).toBeUndefined();
    expect(result.notes).toHaveLength(1);
    expect(result.notes[0]!.value).toBeUndefined();
    expect(result.notes[0]!.date).toBe('2031-04-05');
  });

  it('drops a note whose passage is not in its entry, and keeps the others', async () => {
    const model = new FakeModel((request) => {
      const label = labelsOf(request.user);
      return {
        text: [
          'NOTES:',
          `- [${label.get(CLARINET)}] "I picked up a used clarinet" => clarinet`,
          `- [${label.get(MANDOLIN)}] "I bought a trombone from a neighbour" => trombone`,
          '- [99] "I bought a mandolin from a friend" => mandolin',
          'a line that is no note',
          'COMPUTE: 1 item',
          'ANSWER: 1, and the number of the others is not stated.',
        ].join('\n'),
        inputTokens: 10,
        outputTokens: 10,
      };
    });
    const { answers } = service(model);
    const result = await answers.answer(COUNT_QUESTION, { namespace: NS });
    expect(result.notes.map((note) => note.value)).toEqual(['clarinet']);
    expect(result.notesDropped).toBe(3);
    expect(result.computation).toBe('1 item');
    // A list with lines and a missing figure is an answer, not a refusal.
    expect(result.abstained).toBe(false);
  });

  it('marks the refusal sentence as abstained', async () => {
    const model = new FakeModel(() => ({ text: `NOTES: none\nANSWER: ${REFUSAL}`, inputTokens: 5, outputTokens: 5 }));
    const { answers } = service(model);
    const result = await answers.answer('Which boat did I sell?', { namespace: NS });
    expect(result.abstained).toBe(true);
    expect(result.answer).toBe(REFUSAL);
    expect(result.notes).toEqual([]);
  });

  it('parses the grammar: further labels, a value after " => ", one COMPUTE: line', () => {
    const parsed = api().parseReply(
      [
        'NOTES:',
        '- [3, 7, 12] "walked 5 km along the river" => 5 km',
        '- [4] "ran 3 km"',
        '- [x] "no label"',
        'COMPUTE: 5 + 3 = 8',
        'COMPUTE: 9',
        'ANSWER: 8 km',
      ].join('\n'),
    );
    expect(parsed.notes).toEqual([
      { labels: ['3', '7', '12'], quote: 'walked 5 km along the river', value: '5 km' },
      { labels: ['4'], quote: 'ran 3 km' },
    ]);
    expect(parsed.dropped).toBe(1);
    expect(parsed.computation).toBe('5 + 3 = 8');
    expect(parsed.answer).toBe('8 km');
    // A reply without an ANSWER: line is the answer, with no notes.
    expect(api().parseReply('Just eight.')).toEqual({ notes: [], dropped: 0, answer: 'Just eight.' });
  });
});

// ---------------------------------------------------------------------------
describe('decompose', () => {
  it('off and unset: one search with the question, no plan call', async () => {
    for (const decompose of [undefined, 'off'] as const) {
      const model = new FakeModel(enumeration);
      const { answers, search } = service(model);
      const result = await answers.answer(COUNT_QUESTION, { namespace: NS, ...(decompose ? { decompose } : {}) });
      expect(model.requests).toHaveLength(1);
      expect(isPlan(model.requests[0]!)).toBe(false);
      expect(search.text).toEqual([COUNT_QUESTION]);
      expect(search.queries).toEqual([]);
      expect(result.decomposition).toEqual({ planCalled: false, needed: false, queries: [] });
      expect(result.usage).toEqual({ calls: 1, inputTokens: 900, outputTokens: 120 });
    }
  });

  it('auto without a cue in the question: no plan call', async () => {
    const model = new FakeModel(plainReply);
    const { answers, search } = service(model);
    const result = await answers.answer(PLAIN_QUESTION, { namespace: NS, decompose: 'auto' });
    expect(model.requests).toHaveLength(1);
    expect(isPlan(model.requests[0]!)).toBe(false);
    expect(search.text).toEqual([PLAIN_QUESTION]);
    expect(search.queries).toEqual([]);
    expect(result.decomposition).toEqual({ planCalled: false, needed: false, queries: [] });
  });

  it('auto with a cue: one plan call whose user text is the question and holds no entry of the store', async () => {
    const model = new FakeModel((request) => (isPlan(request) ? plan(false, []) : enumeration(request)));
    const { answers } = service(model);
    const result = await answers.answer(COUNT_QUESTION, { namespace: NS, decompose: 'auto' });

    expect(model.requests).toHaveLength(2);
    const first = model.requests[0]!;
    expect(first.system).toBe(api().QUERY_PLAN_SYSTEM_TEXT);
    expect(first.user).toBe(COUNT_QUESTION);
    expect(first.maxOutputTokens).toBe(200);
    expect(api().QUERY_PLAN_MAX_OUTPUT_TOKENS).toBe(200);
    for (const content of [CELLO, CLARINET, CELLO_AGAIN, MANDOLIN, DRUMS, HARP_PROPOSAL]) {
      expect(first.user).not.toContain(content);
      expect(first.system).not.toContain(content);
    }
    expect(model.requests[1]!.system).toBe(api().ANSWER_SYSTEM_TEXT);
    expect(result.decomposition).toEqual({ planCalled: true, needed: false, queries: [] });
    expect(api().QUERY_PLAN_HASH).toBe(createHash('sha256').update(api().QUERY_PLAN_SYSTEM_TEXT).digest('hex'));
  });

  it('a plan with three queries: one search over the question first and the three queries after it', async () => {
    const subQueries = ['instrument bought at a fair', 'picked up a used instrument', 'ordered instrument arrived'];
    const model = new FakeModel((request) => (isPlan(request) ? plan(true, subQueries) : enumeration(request)));
    const { answers, search } = service(model);
    const result = await answers.answer(COUNT_QUESTION, {
      namespace: NS,
      decompose: 'auto',
      search: { limit: 6, expandTurns: 0 },
      includeResults: true,
    });

    expect(search.queries).toEqual([[COUNT_QUESTION, ...subQueries]]);
    expect(search.text).toEqual([]);
    expect(search.options[0]).toMatchObject({ namespace: NS, limit: 6, expandTurns: 0 });
    expect(result.decomposition).toEqual({ planCalled: true, needed: true, queries: subQueries });
    expect(result.answer).toBe('You bought 4 instruments this year.');
    expect(result.notes).toHaveLength(4);
    // Every memory of the namespace is on the fused page, each once.
    expect(result.context.entries).toBe(6);
    expect(result.results).toHaveLength(6);
    // Two bounded model calls, and `usage` is the sum of both.
    expect(model.requests).toHaveLength(2);
    expect(result.usage).toEqual({ calls: 2, inputTokens: 960, outputTokens: 145 });
  });

  it('keeps at most four queries, without a duplicate and without the question itself', async () => {
    const given = [
      'first sub query',
      'First   Sub QUERY',
      COUNT_QUESTION.toUpperCase(),
      'second sub query',
      'third sub query',
      'fourth sub query',
      'fifth sub query',
      'sixth sub query',
    ];
    const model = new FakeModel((request) => (isPlan(request) ? plan(true, given) : enumeration(request)));
    const { answers, search } = service(model);
    const result = await answers.answer(COUNT_QUESTION, { namespace: NS, decompose: 'always' });
    const kept = ['first sub query', 'second sub query', 'third sub query', 'fourth sub query'];
    expect(result.decomposition.queries).toEqual(kept);
    expect(search.queries).toEqual([[COUNT_QUESTION, ...kept]]);
  });

  it('a reply that is no JSON, needed false, an empty list and no reply: one search, no error', async () => {
    const replies: Array<ModelReply | null> = [
      { text: 'I would search for instruments.', inputTokens: 50, outputTokens: 9 },
      plan(false, ['a query that is not needed']),
      plan(true, []),
      plan(true, ['ab', 'x'.repeat(201), '   ']),
      null,
    ];
    for (const reply of replies) {
      const model = new FakeModel((request) => (isPlan(request) ? reply : enumeration(request)));
      const { answers, search } = service(model);
      const result = await answers.answer(COUNT_QUESTION, { namespace: NS, decompose: 'always' });
      expect(search.text).toEqual([COUNT_QUESTION]);
      expect(search.queries).toEqual([]);
      expect(result.decomposition).toEqual({ planCalled: true, needed: false, queries: [] });
      expect(result.answer).toBe('You bought 4 instruments this year.');
      expect(model.requests).toHaveLength(2);
      expect(result.usage.calls).toBe(2);
      expect(result.usage.inputTokens).toBe(900 + (reply?.inputTokens ?? 0));
      expect(result.usage.outputTokens).toBe(120 + (reply?.outputTokens ?? 0));
    }
  });

  it('always makes the plan call for a question without a cue', async () => {
    const model = new FakeModel((request) => (isPlan(request) ? plan(true, ['strings of an instrument']) : plainReply(request)));
    const { answers, search } = service(model);
    const result = await answers.answer(PLAIN_QUESTION, { namespace: NS, decompose: 'always' });
    expect(isPlan(model.requests[0]!)).toBe(true);
    expect(model.requests[0]!.user).toBe(PLAIN_QUESTION);
    expect(search.queries).toEqual([[PLAIN_QUESTION, 'strings of an instrument']]);
    expect(result.decomposition).toEqual({ planCalled: true, needed: true, queries: ['strings of an instrument'] });
  });

  it('never puts a memory of another namespace into the context, whatever the plan returns', async () => {
    const model = new FakeModel((request) =>
      isPlan(request) ? plan(true, ['zither theremin quasarvault collection', 'bought a zither']) : enumeration(request),
    );
    const { answers } = service(model);
    const result = await answers.answer(COUNT_QUESTION, { namespace: NS, decompose: 'always', includeResults: true });
    const sent = model.requests[1]!.user;
    expect(sent).not.toContain('quasarvault');
    expect(sent).not.toContain('theremin');
    expect(result.results!.every((entry) => entry.memory.id.namespace === NS)).toBe(true);
    expect(result.results!.length).toBe(6);
  });

  it('rejects a value of decompose that is not off, auto or always, before any call', async () => {
    const model = new FakeModel(enumeration);
    const { answers, search } = service(model);
    await expect(
      answers.answer(COUNT_QUESTION, { namespace: NS, decompose: 'sometimes' as unknown as 'auto' }),
    ).rejects.toThrow(/decompose/);
    expect(model.requests).toHaveLength(0);
    expect(search.text).toEqual([]);
  });

  it('fails with the code no_reply when the answer call gets no reply, and with model_not_configured without a model', async () => {
    const silent = new FakeModel((request) => (isPlan(request) ? plan(false, []) : null));
    await expect(service(silent).answers.answer(COUNT_QUESTION, { namespace: NS })).rejects.toMatchObject({ code: 'no_reply' });
    const none = service(null);
    expect(none.answers.isEnabled()).toBe(false);
    await expect(none.answers.answer(COUNT_QUESTION, { namespace: NS })).rejects.toMatchObject({ code: 'model_not_configured' });
  });
});

// ---------------------------------------------------------------------------
describe('the cue check and the plan parser', () => {
  it('has a short list of cues in English and in German, compared without case', () => {
    const { DECOMPOSE_CUES, hasDecomposeCue } = api();
    expect(DECOMPOSE_CUES.length).toBeGreaterThanOrEqual(8);
    expect(DECOMPOSE_CUES.length).toBeLessThanOrEqual(40);
    for (const cue of ['how many', 'how much', 'how often', 'in total', 'altogether', 'combined', 'difference', 'average', 'wie viele', 'wie oft', 'insgesamt', 'zusammen']) {
      expect(DECOMPOSE_CUES, `the list has the cue "${cue}"`).toContain(cue);
    }
    expect(hasDecomposeCue('HOW MANY concerts did I attend?')).toBe(true);
    expect(hasDecomposeCue('What did I spend in total on the trip?')).toBe(true);
    expect(hasDecomposeCue('Wie Viele Konzerte habe ich besucht?')).toBe(true);
    expect(hasDecomposeCue('Was habe ich INSGESAMT bezahlt?')).toBe(true);
    expect(hasDecomposeCue('Which glaze did I pick for the bowl?')).toBe(false);
    expect(hasDecomposeCue('Wo wohne ich jetzt?')).toBe(false);
    expect(hasDecomposeCue('')).toBe(false);
  });

  it('names no data set and no question type in the plan text', () => {
    const { QUERY_PLAN_SYSTEM_TEXT } = api();
    expect(QUERY_PLAN_SYSTEM_TEXT).toContain('"needed"');
    expect(QUERY_PLAN_SYSTEM_TEXT).toContain('"queries"');
    for (const forbidden of [/longmemeval/i, /benchmark/i, /data ?set/i, /question[ _-]?type/i, /multi-session/i, /\$/]) {
      expect(QUERY_PLAN_SYSTEM_TEXT).not.toMatch(forbidden);
    }
  });

  it('reads a plan: queries of 3 to 200 characters, at most four, no duplicate, not the question', () => {
    const { parseQueryPlan } = api();
    const question = 'How many plants did I repot?';
    expect(parseQueryPlan(JSON.stringify({ needed: true, queries: ['repotted the fern', 'new pot for the ficus'] }), question)).toEqual({
      needed: true,
      queries: ['repotted the fern', 'new pot for the ficus'],
    });
    // A reply in a code fence, with text around the object.
    expect(parseQueryPlan('```json\n{"needed": true, "queries": ["  repotted   the fern  "]}\n```', question)).toEqual({
      needed: true,
      queries: ['repotted the fern'],
    });
    expect(
      parseQueryPlan(
        JSON.stringify({ needed: true, queries: ['ab', 'abc', 'ABC', 'how many plants  did I REPOT?', 'x'.repeat(200), 'y'.repeat(201), 7, null, 'one more', 'two more', 'three more'] }),
        question,
      ),
    ).toEqual({ needed: true, queries: ['abc', 'x'.repeat(200), 'one more', 'two more'] });
    for (const reply of ['', 'no json here', '{"needed": true}', '{"needed": "yes", "queries": ["abc def"]}', '{"needed": false, "queries": ["abc def"]}', '[1, 2]', '{"needed": true, "queries": "abc def"}']) {
      expect(parseQueryPlan(reply, question)).toEqual({ needed: false, queries: [] });
    }
    expect(parseQueryPlan(null, question)).toEqual({ needed: false, queries: [] });
  });
});

// ---------------------------------------------------------------------------
describe('a reply that was cut', () => {
  const cutList = (request: ModelRequest): string =>
    [
      'NOTES:',
      `- [${labelsOf(request.user).get(CELLO)}] "I bought a cello at the spring fair" => cello`,
      `- [${labelsOf(request.user).get(CLARINET)}] "I picked up a used clarinet" => clarinet`,
      'COMPUTE: 1 + 1 = 2',
    ].join('\n');

  it('parseReply reads no answer from a list without an ANSWER: line', () => {
    const parsed = api().parseReply('NOTES:\n- [1] "I bought a cello at the spring fair" => cello\nCOMPUTE: 1 + 1 = 2') as unknown as Record<string, unknown>;
    expect(parsed['unfinished']).toBe(true);
    expect(parsed['answer']).toBe('');
    expect(parsed['notes']).toEqual([]);
    expect(parsed['computation']).toBeUndefined();
    // A list that stops inside a note line is not an answer either.
    expect((api().parseReply('NOTES:\n- [1] "I bought a cel') as unknown as Record<string, unknown>)['unfinished']).toBe(true);
    // Plain words without a line of the format stay the answer.
    expect((api().parseReply('Just eight.') as unknown as Record<string, unknown>)['unfinished']).toBeUndefined();
  });

  it('fails with the code incomplete_reply for a list without an ANSWER: line, and returns no count', async () => {
    const model = new FakeModel((request) => ({ text: cutList(request), inputTokens: 900, outputTokens: 80 }));
    await expect(service(model).answers.answer(COUNT_QUESTION, { namespace: NS })).rejects.toMatchObject({
      name: 'AnswerError',
      code: 'incomplete_reply',
    });
    expect(model.requests).toHaveLength(1);
  });

  it('fails with the code incomplete_reply for a reply that ended at the output limit, whatever it holds', async () => {
    const flagged = new FakeModel((request) => ({ ...enumeration(request), truncated: true }) as ModelReply);
    await expect(service(flagged).answers.answer(COUNT_QUESTION, { namespace: NS })).rejects.toMatchObject({ code: 'incomplete_reply' });

    // Without a finish reason: as many output tokens as the limit allows.
    const full = new FakeModel((request) => ({ ...enumeration(request), outputTokens: 2000 }));
    await expect(service(full).answers.answer(COUNT_QUESTION, { namespace: NS })).rejects.toMatchObject({ code: 'incomplete_reply' });
    expect(full.requests).toHaveLength(1);
  });

  it('answers when the model port says that the reply is whole, also at the token count of the limit', async () => {
    const whole = new FakeModel((request) => ({ ...enumeration(request), outputTokens: 2000, truncated: false }) as ModelReply);
    const result = await service(whole).answers.answer(COUNT_QUESTION, { namespace: NS });
    expect(result.answer).toBe('You bought 4 instruments this year.');
    expect(result.computation).toBe('1 + 1 + 1 + 1 = 4');
  });

  it('a cut plan reply means no decomposition and is no error', async () => {
    const model = new FakeModel((request) =>
      isPlan(request) ? ({ text: '{"needed": true, "queries": ["bought an instr', inputTokens: 60, outputTokens: 200, truncated: true } as ModelReply) : enumeration(request),
    );
    const result = await service(model).answers.answer(COUNT_QUESTION, { namespace: NS, decompose: 'always' });
    expect(result.decomposition).toEqual({ planCalled: true, needed: false, queries: [] });
    expect(result.answer).toBe('You bought 4 instruments this year.');
  });

  it('LLMService.completeText reports the finish reason of the endpoint as truncated', async () => {
    const { LLMService } = core as unknown as {
      LLMService: new (config: Record<string, unknown>) => {
        completeText(system: string, user: string, limit: number): Promise<(ModelReply & { truncated?: boolean }) | null>;
      };
    };
    const llm = new LLMService({ apiKey: 'test-key', model: 'test-model', baseUrl: 'http://llm.test/v1', useEnvFallback: false });
    const before = globalThis.fetch;
    let finish: string | undefined;
    let sent = 0;
    globalThis.fetch = (async (url: unknown) => {
      expect(String(url)).toBe('http://llm.test/v1/chat/completions');
      sent += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: 'ANSWER: four' }, ...(finish !== undefined ? { finish_reason: finish } : {}) }],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      } as unknown as Response;
    }) as typeof fetch;
    try {
      finish = 'length';
      expect(await llm.completeText('s', 'u', 2000)).toEqual({ text: 'ANSWER: four', inputTokens: 10, outputTokens: 3, truncated: true });
      finish = 'max_tokens';
      expect((await llm.completeText('s', 'u', 2000))?.truncated).toBe(true);
      finish = 'stop';
      expect((await llm.completeText('s', 'u', 2000))?.truncated).toBe(false);
      finish = undefined;
      expect(await llm.completeText('s', 'u', 2000)).toEqual({ text: 'ANSWER: four', inputTokens: 10, outputTokens: 3 });
      // One request per call: nothing is sent again.
      expect(sent).toBe(4);
    } finally {
      globalThis.fetch = before;
    }
  });
});
