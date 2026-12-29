/**
 * K.22: a source time that the caller supplies is stored.
 *
 * `SurrealDBAdapter.create` wrote the time of the create into
 * `metadata.source.timestamp` and dropped the value of the caller. These tests
 * run a `MemoryService` on the embedded store in a temporary data directory,
 * with a replaced embeddings `fetch`, as `context-expansion.test.ts` does.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryService, MemoryType, embeddedSurrealUrl, type Memory } from '@novacortex/core';

const DIM = 8;
const DAY_MS = 24 * 60 * 60 * 1000;
const origFetch = globalThis.fetch;

const axis = (i: number): number[] => Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0));

function mockEmbeddings(vectorFor: (text: string) => number[]) {
  globalThis.fetch = (async (url: unknown, init?: unknown) => {
    if (String(url).includes('/embeddings')) {
      const body = JSON.parse(String((init as RequestInit).body)) as { input: string[] };
      return {
        ok: true,
        json: async () => ({ data: body.input.map((text, index) => ({ embedding: vectorFor(text), index })) }),
      } as unknown as Response;
    }
    throw new Error(`unexpected request to ${String(url)}`);
  }) as typeof fetch;
}

/** A timestamp that is not a `Date`, as an import or a JSON body can carry it. */
const loose = (value: unknown): Date => value as Date;

describe('source time of a created memory (K.22)', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nc-source-time-'));
  const ns = `source_time_${Date.now()}`;
  let svc: MemoryService;
  let testStart = 0;

  beforeAll(async () => {
    testStart = Date.now();
    mockEmbeddings(() => axis(7));
    svc = new MemoryService({
      surrealdb: {
        url: embeddedSurrealUrl(dataDir),
        user: 'root',
        pass: 'root',
        namespace: 'memory',
        database: 'stack',
      },
      vectorStore: { kind: 'surreal', dimension: DIM },
      embedding: { apiKey: 'test-key', baseUrl: 'http://embed.test/v1' },
    });
    await svc.connect();
  });

  afterAll(async () => {
    await svc.disconnect();
    globalThis.fetch = origFetch;
    rmSync(dataDir, { recursive: true, force: true });
  });

  /** The instant lies between the start of this file and now. */
  function expectInsideTest(value: Date): void {
    expect(value).toBeInstanceOf(Date);
    expect(value.getTime()).toBeGreaterThanOrEqual(testStart);
    expect(value.getTime()).toBeLessThanOrEqual(Date.now());
  }

  async function reread(memory: Memory): Promise<Memory> {
    const found = await svc.getMemory(memory.id);
    expect(found).not.toBeNull();
    return found!;
  }

  it('stores a source time two years in the past: in the returned memory, when read by id, and in a search result', async () => {
    const past = new Date(Date.now() - 2 * 365 * DAY_MS);
    const created = await svc.createMemory({
      content: `a turn that was said two years ago ${ns}`,
      memoryType: MemoryType.EPISODIC,
      namespace: ns,
      source: { type: 'conversation', sessionId: 'sess-past', timestamp: past },
      embedding: axis(0),
    });
    expect(created.metadata.source.timestamp.getTime()).toBe(past.getTime());
    expect(created.metadata.source.type).toBe('conversation');
    expect(created.metadata.source.sessionId).toBe('sess-past');
    expectInsideTest(created.createdAt);
    expectInsideTest(created.accessedAt);
    expectInsideTest(created.metadata.lastDecayCalculation);

    const byId = await reread(created);
    expect(byId.metadata.source.timestamp.getTime()).toBe(past.getTime());
    expectInsideTest(byId.createdAt);

    mockEmbeddings(() => axis(0));
    const found = await svc.searchByText('what was said two years ago', { namespace: ns, limit: 1 });
    expect(found.results).toHaveLength(1);
    expect(found.results[0]!.memory.id.id).toBe(created.id.id);
    expect(found.results[0]!.memory.metadata.source.timestamp.getTime()).toBe(past.getTime());
    expectInsideTest(found.results[0]!.memory.createdAt);
  });

  it('writes the time of the create without a source and for a source without a timestamp', async () => {
    const bare = await svc.createMemory({
      content: `a memory without a source ${ns}`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
      embedding: axis(1),
    });
    expect(bare.metadata.source.type).toBe('api');
    expectInsideTest(bare.metadata.source.timestamp);
    // One statement writes both: a memory without a source time has its creation time there.
    expect(bare.metadata.source.timestamp.getTime()).toBe(bare.createdAt.getTime());
    expectInsideTest((await reread(bare)).metadata.source.timestamp);

    const untimed = await svc.createMemory({
      content: `a memory with a source that has no timestamp ${ns}`,
      memoryType: MemoryType.EPISODIC,
      namespace: ns,
      source: { type: 'conversation', sessionId: 'sess-untimed' },
      embedding: axis(1),
    });
    expect(untimed.metadata.source.sessionId).toBe('sess-untimed');
    expectInsideTest(untimed.metadata.source.timestamp);
    expect(untimed.metadata.source.timestamp.getTime()).toBe(untimed.createdAt.getTime());
    expectInsideTest((await reread(untimed)).metadata.source.timestamp);
  });

  it('treats an invalid Date and a string that is not a date as not supplied, and does not throw', async () => {
    const values: Array<[string, unknown]> = [
      ['an invalid Date', new Date('this is not a date')],
      ['a string that is not a date', 'the day before yesterday'],
      ['an empty string', ''],
      ['a number', Date.now() - 365 * DAY_MS],
      ['null', null],
    ];
    for (const [label, value] of values) {
      const created = await svc.createMemory({
        content: `a memory whose source time is ${label} ${ns}`,
        memoryType: MemoryType.SEMANTIC,
        namespace: ns,
        source: { type: 'api', timestamp: loose(value) },
        embedding: axis(2),
      });
      expectInsideTest(created.metadata.source.timestamp);
      expectInsideTest((await reread(created)).metadata.source.timestamp);
    }
  });

  it('stores an ISO string as its instant', async () => {
    const iso = '2024-03-01T12:34:56.789Z';
    const created = await svc.createMemory({
      content: `a memory whose source time is an ISO string ${ns}`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
      source: { type: 'document', documentId: 'doc-iso', timestamp: loose(iso) },
      embedding: axis(3),
    });
    expect(created.metadata.source.timestamp.toISOString()).toBe(iso);
    expect(created.metadata.source.documentId).toBe('doc-iso');
    expect((await reread(created)).metadata.source.timestamp.toISOString()).toBe(iso);
    expectInsideTest(created.createdAt);

    const offset = await svc.createMemory({
      content: `a memory whose source time is an ISO string with an offset ${ns}`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
      source: { type: 'document', timestamp: loose('2024-03-01T14:34:56+02:00') },
      embedding: axis(3),
    });
    expect(offset.metadata.source.timestamp.toISOString()).toBe('2024-03-01T12:34:56.000Z');
  });

  it('stores an instant before 1970 with its milliseconds', async () => {
    const early = new Date('1969-07-20T20:17:40.500Z');
    const created = await svc.createMemory({
      content: `a memory whose source time is before 1970 ${ns}`,
      memoryType: MemoryType.EPISODIC,
      namespace: ns,
      source: { type: 'document', timestamp: early },
      embedding: axis(3),
    });
    expect(created.metadata.source.timestamp.toISOString()).toBe('1969-07-20T20:17:40.500Z');
    expect((await reread(created)).metadata.source.timestamp.getTime()).toBe(early.getTime());
  });

  it('writes the time of the create for a valid Date outside the range of the datetime type of the store', async () => {
    for (const [label, extreme] of [
      ['the last instant of a Date', new Date(8.64e15)],
      ['the first instant of a Date', new Date(-8.64e15)],
    ] as const) {
      expect(Number.isNaN(extreme.getTime())).toBe(false);
      const created = await svc.createMemory({
        content: `a memory whose source time is ${label} ${ns}`,
        memoryType: MemoryType.SEMANTIC,
        namespace: ns,
        source: { type: 'api', timestamp: extreme },
        embedding: axis(2),
      });
      expectInsideTest(created.metadata.source.timestamp);
      expectInsideTest((await reread(created)).metadata.source.timestamp);
    }
  });

  it('a second create with the same content returns the first memory with its first source time', async () => {
    const firstTime = new Date('2022-05-04T03:02:01.000Z');
    const secondTime = new Date('2023-06-05T04:03:02.000Z');
    const content = `the same content created twice ${ns}`;
    const first = await svc.createMemory({
      content,
      memoryType: MemoryType.EPISODIC,
      namespace: ns,
      source: { type: 'conversation', sessionId: 'sess-first', timestamp: firstTime },
      embedding: axis(4),
    });
    const second = await svc.createMemory({
      content,
      memoryType: MemoryType.EPISODIC,
      namespace: ns,
      source: { type: 'conversation', sessionId: 'sess-second', timestamp: secondTime },
      embedding: axis(4),
    });
    expect(second.id.id).toBe(first.id.id);
    expect(first.metadata.source.timestamp.getTime()).toBe(firstTime.getTime());
    expect(second.metadata.source.timestamp.getTime()).toBe(firstTime.getTime());
    expect(second.metadata.source.sessionId).toBe('sess-first');
    const stored = await reread(first);
    expect(stored.metadata.source.timestamp.getTime()).toBe(firstTime.getTime());
    expect(stored.metadata.source.sessionId).toBe('sess-first');
  });

  it('returns the neighbour turns of a session in the order of creation, not of the source time', async () => {
    // Created first, second, third; the source times run the other way.
    const turns: Memory[] = [];
    for (let i = 0; i < 3; i++) {
      const turn = await svc.createMemory({
        content: `order session turn ${i + 1} ${i === 1 ? 'the harbour ferry leaves at noon' : `filler chatter ${i + 1}`} ${ns}`,
        memoryType: MemoryType.EPISODIC,
        namespace: ns,
        source: { type: 'conversation', sessionId: 'sess-order', timestamp: new Date(Date.UTC(2020, 5, 10 - i)) },
        embedding: i === 1 ? axis(5) : axis(6),
      });
      turns.push(turn);
      // The store orders a session by the time of the create.
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const sourceTimes = turns.map((turn) => turn.metadata.source.timestamp.getTime());
    expect(sourceTimes).toEqual([Date.UTC(2020, 5, 10), Date.UTC(2020, 5, 9), Date.UTC(2020, 5, 8)]);
    const createdTimes = turns.map((turn) => turn.createdAt.getTime());
    expect(createdTimes[0]!).toBeLessThan(createdTimes[1]!);
    expect(createdTimes[1]!).toBeLessThan(createdTimes[2]!);

    mockEmbeddings(() => axis(5));
    const found = await svc.searchByText('when does the ferry leave', { namespace: ns, limit: 1, expandTurns: 2 });
    expect(found.results.map((result) => result.memory.id.id)).toEqual([turns[1]!.id.id, turns[0]!.id.id, turns[2]!.id.id]);
    expect(found.results.map((result) => result.memory.metadata.source.timestamp.getTime())).toEqual([
      sourceTimes[1],
      sourceTimes[0],
      sourceTimes[2],
    ]);
  });
});
