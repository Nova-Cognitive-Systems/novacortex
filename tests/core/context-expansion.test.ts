/**
 * v1.3.1 accuracy features (integration): neighbor-turn context expansion
 * (expandTurns), supersedes-chain resolution in search results
 * (resolveToCurrent), and the temporalReference for parseTemporal.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { MemoryService, MemoryType, RelationType, embeddedSurrealUrl, type Memory } from '@novacortex/core';

const DIM = 8;
const origFetch = globalThis.fetch;

function mockEmbeddings(vectorFor: (text: string) => number[]) {
  globalThis.fetch = (async (url: unknown, init?: unknown) => {
    if (String(url).includes('/embeddings')) {
      const body = JSON.parse(String((init as RequestInit).body)) as { input: string[] };
      return {
        ok: true,
        json: async () => ({ data: body.input.map((text, index) => ({ embedding: vectorFor(text), index })) }),
      } as unknown as Response;
    }
    return origFetch(url as any, init as any);
  }) as typeof fetch;
}

const axis = (i: number): number[] => Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0));

describe('v1.3.1 search accuracy features (integration)', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nc-accuracy-it-'));
  const ns = `accuracy_it_${Date.now()}`;
  let svc: MemoryService;
  const created: Memory[] = [];
  const surrealdb = {
    url: embeddedSurrealUrl(dataDir),
    user: 'root',
    pass: 'root',
    namespace: 'memory',
    database: 'stack',
  };

  beforeAll(async () => {
    svc = new MemoryService({
      surrealdb,
      vectorStore: { kind: 'surreal', dimension: DIM },
      embedding: { apiKey: 'test-key', baseUrl: 'http://embed.test/v1' },
    });
    await svc.connect();
  });

  afterAll(async () => {
    globalThis.fetch = origFetch;
    for (const m of created) await svc.deleteMemory(m.id).catch(() => {});
    await svc.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('expandTurns pulls neighbor turns of the hit session into the results', async () => {
    // 5-turn session; only turn 3 is semantically close to the query.
    const turns: Memory[] = [];
    for (let i = 1; i <= 5; i++) {
      const m = await svc.createMemory({
        content: `session turn ${i}: ${i === 3 ? 'the yoga studio is called Serenity' : 'unrelated filler chatter ' + i}`,
        memoryType: MemoryType.EPISODIC,
        namespace: ns,
        source: { type: 'conversation', sessionId: 'sess-exp', timestamp: new Date() },
        embedding: i === 3 ? axis(0) : axis(5),
      });
      turns.push(m);
      created.push(m);
    }

    mockEmbeddings(() => axis(0)); // query matches only turn 3
    const plain = await svc.searchByText('yoga studio name', { namespace: ns, limit: 1 });
    expect(plain.results.length).toBe(1);

    const expanded = await svc.searchByText('yoga studio name', {
      namespace: ns,
      limit: 1,
      expandTurns: 2,
      explain: true,
    });
    const contents = expanded.results.map((r) => r.memory.content);
    expect(contents[0]).toContain('Serenity'); // ranked hit stays first
    expect(expanded.results.length).toBe(5); // hit + turns 1,2,4,5
    expect(expanded.results.some((r) => r.trace?.some((t) => t.includes('neighbor turn')))).toBe(true);
  });

  it('returns sibling chunks of a retrieved long turn', async () => {
    const first = await svc.createMemory({
      content: `chunk one of a long turn ${ns}: the retreat plan starts here`,
      memoryType: MemoryType.EPISODIC,
      namespace: ns,
      tags: ['sess-chunk', 'turn:sess-chunk:0'],
      source: { type: 'conversation', sessionId: 'sess-chunk', timestamp: new Date() },
      embedding: axis(3),
    });
    const second = await svc.createMemory({
      content: `chunk two of a long turn ${ns}: influencer marketing budget is 2000`,
      memoryType: MemoryType.EPISODIC,
      namespace: ns,
      tags: ['sess-chunk', 'turn:sess-chunk:0'],
      source: { type: 'conversation', sessionId: 'sess-chunk', timestamp: new Date() },
      embedding: axis(4),
    });
    created.push(first, second);

    mockEmbeddings(() => axis(4));
    const found = await svc.searchByText('influencer marketing budget', {
      namespace: ns,
      limit: 1,
      temporalBoost: false,
      explain: true,
    });
    const contents = found.results.map((r) => r.memory.content);
    expect(contents.some((text) => text.includes('budget is 2000'))).toBe(true);
    expect(contents.some((text) => text.includes('retreat plan starts here'))).toBe(true);
    expect(found.results.some((r) => r.trace?.some((t) => t.includes('adjacent chunk')))).toBe(true);
  });

  it('boosts a turn whose event time falls on the resolved relative day', async () => {
    const saturday = new Date('2023-04-15T03:11:00Z');
    const otherDay = new Date('2023-04-10T03:11:00Z');
    const hit = await svc.createMemory({
      content: `temporal window hit ${ns}: saw the band with my parents`,
      memoryType: MemoryType.EPISODIC,
      namespace: ns,
      source: { type: 'conversation', sessionId: 'sess-sat', timestamp: saturday },
      embedding: axis(2),
    });
    const miss = await svc.createMemory({
      content: `temporal window miss ${ns}: saw the band with my parents`,
      memoryType: MemoryType.EPISODIC,
      namespace: ns,
      source: { type: 'conversation', sessionId: 'sess-other', timestamp: otherDay },
      embedding: axis(2),
    });
    created.push(hit, miss);

    mockEmbeddings(() => axis(2));
    const found = await svc.searchByText('Who did I go with last Saturday?', {
      namespace: ns,
      limit: 2,
      temporalReference: new Date('2023-04-22T08:01:00Z'),
      temporalBoost: true,
      rerank: false,
      explain: true,
    });
    expect(found.results[0]!.memory.id.id).toBe(hit.id.id);
    expect(found.results[0]!.trace?.some((line) => line.includes('temporal boost'))).toBe(true);
  });

  it('drops neighbour turns first when maxContextTokens is set', async () => {
    const turns: Memory[] = [];
    for (let i = 1; i <= 5; i++) {
      const m = await svc.createMemory({
        content: `budget session turn ${i}: ${i === 3 ? 'the kiln schedule is posted' : 'padding text for the neighbour turn ' + i} ${ns}`,
        memoryType: MemoryType.EPISODIC,
        namespace: ns,
        source: { type: 'conversation', sessionId: 'sess-budget', timestamp: new Date() },
        embedding: i === 3 ? axis(7) : axis(6),
      });
      turns.push(m);
      created.push(m);
    }
    mockEmbeddings(() => axis(7));
    const expanded = await svc.searchByText('kiln schedule', {
      namespace: ns,
      limit: 1,
      expandTurns: 2,
      temporalBoost: false,
    });
    expect(expanded.results.length).toBe(5);
    const capped = await svc.searchByText('kiln schedule', {
      namespace: ns,
      limit: 1,
      expandTurns: 2,
      temporalBoost: false,
      maxContextTokens: 20,
    });
    expect(capped.results.length).toBeLessThan(expanded.results.length);
    expect(capped.results.some((result) => result.memory.content.includes('kiln schedule'))).toBe(true);
  });

  it('keeps a long scored hit and drops short neighbours first', async () => {
    const gold = `gold kiln schedule ${'g'.repeat(2046 - 40)} ${ns}`.slice(0, 2046);
    const hit = await svc.createMemory({
      content: gold,
      memoryType: MemoryType.EPISODIC,
      namespace: ns,
      source: { type: 'conversation', sessionId: 'sess-gold', timestamp: new Date() },
      embedding: axis(3),
    });
    created.push(hit);
    for (let i = 1; i <= 4; i++) {
      const neighbour = await svc.createMemory({
        content: `n${i}-${'p'.repeat(90)}`.slice(0, 98),
        memoryType: MemoryType.EPISODIC,
        namespace: ns,
        source: { type: 'conversation', sessionId: 'sess-gold', timestamp: new Date() },
        embedding: axis(4),
      });
      created.push(neighbour);
    }
    mockEmbeddings(() => axis(3));
    const capped = await svc.searchByText('gold kiln schedule', {
      namespace: ns,
      limit: 1,
      expandTurns: 2,
      temporalBoost: false,
      maxContextTokens: 400,
    });
    expect(capped.results.some((result) => result.memory.content === gold)).toBe(true);
    expect(capped.results.filter((result) => typeof result.score === 'number')).toHaveLength(1);
  });

  it('keeps the scored page when the hits alone exceed the default cap', async () => {
    const pageNs = `${ns}-page`;
    for (let i = 0; i < 8; i++) {
      const memory = await svc.createMemory({
        content: `page hit ${i} ${'h'.repeat(4000)}`,
        memoryType: MemoryType.EPISODIC,
        namespace: pageNs,
        embedding: axis(2),
      });
      created.push(memory);
    }
    mockEmbeddings(() => axis(2));
    const found = await svc.searchByText('page hit', {
      namespace: pageNs,
      limit: 8,
      temporalBoost: false,
    });
    expect(found.results.filter((result) => typeof result.score === 'number')).toHaveLength(8);
  });

  it('does not trim when maxContextTokens is 0', async () => {
    mockEmbeddings(() => axis(7));
    const expanded = await svc.searchByText('kiln schedule', {
      namespace: ns,
      limit: 1,
      expandTurns: 2,
      temporalBoost: false,
      maxContextTokens: 0,
    });
    expect(expanded.results.length).toBe(5);
  });

  it('resolveToCurrent replaces superseded hits with the chain tip and dedupes', async () => {
    const v1 = await svc.createMemory({
      content: `budget fact v1 ${ns}: pre-approval is $350,000`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
      embedding: axis(1),
    });
    const v2 = await svc.createMemory({
      content: `budget fact v2 ${ns}: approved amount is $400,000`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
      embedding: axis(2),
    });
    created.push(v1, v2);
    // Edge exists but v1 was NOT invalidated — exactly the gap this fix covers.
    await svc.createRelation(v2.id, v1.id, RelationType.SUPERSEDES, 0.9, false, { test: true });

    mockEmbeddings(() => axis(1)); // query lands on the OLD version
    const stale = await svc.searchByText('budget', { namespace: ns, limit: 1 });
    expect(stale.results[0]!.memory.content).toContain('$350,000');

    const current = await svc.searchByText('budget', {
      namespace: ns,
      limit: 1,
      resolveToCurrent: true,
      explain: true,
    });
    expect(current.results[0]!.memory.content).toContain('$400,000');
    expect(current.results[0]!.trace?.some((t) => t.includes('resolved to current'))).toBe(true);

    // Both versions retrieved → tip appears once.
    mockEmbeddings((text) => (text.includes('v1') ? axis(1) : text.includes('v2') ? axis(2) : axis(1)));
    const both = await svc.searchByText('budget fact', { namespace: ns, limit: 5, resolveToCurrent: true });
    const ids = both.results.map((r) => r.memory.id.id);
    expect(ids.filter((id) => id === v2.id.id).length).toBe(1);
  });

  it('temporalReference anchors parseTemporal for replayed history', async () => {
    const m = await svc.createMemory({
      content: `temporal anchor probe ${ns}`,
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
    });
    created.push(m);

    // Substring path (no embedding for this query text needed): reference far
    // in the future → "yesterday" window excludes the just-created memory.
    globalThis.fetch = origFetch;
    const svcNoEmbed = new MemoryService({
      surrealdb,
      vectorStore: { kind: 'surreal', dimension: DIM },
      embedding: { useEnvFallback: false },
    });
    await svcNoEmbed.connect();
    try {
      const farFuture = new Date(Date.now() + 30 * 24 * 3600 * 1000);
      const excluded = await svcNoEmbed.searchByText(`yesterday temporal anchor probe ${ns}`, {
        namespace: ns,
        parseTemporal: true,
        temporalReference: farFuture,
      });
      expect(excluded.results.length).toBe(0);

      const nearNow = new Date(Date.now() + 60_000);
      const included = await svcNoEmbed.searchByText(`yesterday temporal anchor probe ${ns}`, {
        namespace: ns,
        parseTemporal: true,
        temporalReference: nearNow,
      });
      expect(included.results.length).toBe(1);
    } finally {
      await svcNoEmbed.disconnect();
    }
  });
});
