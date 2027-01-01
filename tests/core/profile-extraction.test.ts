/**
 * Profile extraction (K.25). From the user's own messages of a conversation
 * the configured model extracts preferences, habits and personal facts. An
 * item is kept only if it quotes a user message of the input, and is stored
 * as a profile memory next to the turns.
 *
 * The chat endpoint is answered by a replaced `fetch`, as in
 * `intelligence-service.test.ts`. The store is the embedded one in a
 * temporary directory, without an embedder. All fixtures are synthetic.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  IntelligenceService,
  LLMService,
  MemoryService,
  MemoryType,
  PROFILE_EXTRACTION_INSTRUCTIONS,
  PROFILE_EXTRACTION_INSTRUCTIONS_HASH,
  PROFILE_ITEMS_PER_CHUNK,
  PROFILE_TAG,
  embeddedSurrealUrl,
  type IngestMessage,
} from '../../packages/core/src/index.js';

const origFetch = globalThis.fetch;

interface ChatRequest {
  system: string;
  user: string;
}

/** Answers chat completions with `responder` and keeps every request. Other requests fail: no test here needs one. */
function mockLLM(responder: (request: ChatRequest, index: number) => unknown): ChatRequest[] {
  const requests: ChatRequest[] = [];
  globalThis.fetch = (async (url: unknown, init?: unknown) => {
    if (!String(url).includes('/chat/completions')) throw new Error(`unexpected request to ${String(url)}`);
    const body = JSON.parse(String((init as RequestInit).body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    const request: ChatRequest = {
      system: body.messages.find((message) => message.role === 'system')?.content ?? '',
      user: body.messages.filter((message) => message.role === 'user').map((message) => message.content).join('\n'),
    };
    requests.push(request);
    const reply = responder(request, requests.length - 1);
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: typeof reply === 'string' ? reply : JSON.stringify(reply) } }] }),
    } as unknown as Response;
  }) as typeof fetch;
  return requests;
}

function testLLM(): LLMService {
  return new LLMService({ apiKey: 'test', model: 'test-model', baseUrl: 'http://llm.test/v1', useEnvFallback: false });
}

const item = (statement: string, evidence: string, kind = 'preference', confidence = 0.9) => ({
  statement,
  kind,
  evidence,
  confidence,
});

const isProfileRequest = (request: ChatRequest): boolean => request.system === PROFILE_EXTRACTION_INSTRUCTIONS;

const dataDir = mkdtempSync(join(tmpdir(), 'nc-profile-extraction-'));
const run = Date.now();
const namespaceOf = (name: string): string => `profext_${name}_${run}`;

let memoryService: MemoryService;
let intelligence: IntelligenceService;

beforeAll(async () => {
  memoryService = new MemoryService({
    surrealdb: { url: embeddedSurrealUrl(dataDir), user: 'root', pass: 'root', namespace: 'memory', database: 'stack' },
    vectorStore: { kind: 'surreal', dimension: 8 },
    embedding: { useEnvFallback: false },
  } as ConstructorParameters<typeof MemoryService>[0]);
  await memoryService.connect();
  intelligence = new IntelligenceService(memoryService, testLLM());
});

afterEach(() => {
  globalThis.fetch = origFetch;
});

afterAll(async () => {
  await memoryService.disconnect().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
});

const CONVERSATION: IngestMessage[] = [
  { role: 'user', content: 'I always drink oolong tea in the morning, never coffee. Which teapot fits that?' },
  { role: 'assistant', content: 'A small clay pot suits oolong. Many people also enjoy a quokka-shaped mug.' },
  { role: 'user', content: 'Good. By the way, my flat has a gas stove and I own a cast iron kettle.' },
];

describe('profile extraction: the request', () => {
  it('has fixed instructions and exports their SHA-256 hash', () => {
    expect(typeof PROFILE_EXTRACTION_INSTRUCTIONS).toBe('string');
    expect(PROFILE_EXTRACTION_INSTRUCTIONS.length).toBeGreaterThan(200);
    expect(PROFILE_EXTRACTION_INSTRUCTIONS_HASH).toMatch(/^[0-9a-f]{64}$/);
    expect(PROFILE_EXTRACTION_INSTRUCTIONS_HASH).toBe(
      createHash('sha256').update(PROFILE_EXTRACTION_INSTRUCTIONS, 'utf8').digest('hex'),
    );
    expect(PROFILE_TAG).toBe('profile');
    expect(PROFILE_ITEMS_PER_CHUNK).toBe(12);
  });

  it('sends the user messages only', async () => {
    const requests = mockLLM(() => ({ items: [] }));
    const extraction = await intelligence.extractProfile(CONVERSATION);
    expect(extraction.items).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.system).toBe(PROFILE_EXTRACTION_INSTRUCTIONS);
    expect(requests[0]!.user).toContain('I always drink oolong tea in the morning');
    expect(requests[0]!.user).toContain('my flat has a gas stove');
    expect(requests[0]!.user).not.toContain('clay pot');
    expect(requests[0]!.user).not.toContain('quokka');
  });

  it('sends no request for a conversation without a user message', async () => {
    const requests = mockLLM(() => ({ items: [] }));
    const extraction = await intelligence.extractProfile([
      { role: 'assistant', content: 'Hello, how can I help you today?' },
      { role: 'system', content: 'The assistant is polite.' },
      { role: 'user', content: '   ' },
    ]);
    expect(extraction).toEqual({ items: [], dropped: 0 });
    expect(requests).toHaveLength(0);
  });

  it('caps a message at 2,000 characters and a chunk at 6,000', async () => {
    const long = (marker: string): string => `${marker} ${'lorem ipsum dolor sit amet '.repeat(120)}`;
    const messages: IngestMessage[] = ['alpha', 'bravo', 'charlie', 'delta', 'echo'].map((marker) => ({
      role: 'user',
      content: long(marker),
    }));
    expect(messages[0]!.content.length).toBeGreaterThan(3000);

    const requests = mockLLM(() => ({ items: [] }));
    await intelligence.extractProfile(messages);
    expect(requests.length).toBeGreaterThanOrEqual(2);
    for (const request of requests) expect(request.user.length).toBeLessThanOrEqual(6200);
    const sent = requests.map((request) => request.user).join('\n');
    for (const marker of ['alpha', 'bravo', 'charlie', 'delta', 'echo']) expect(sent).toContain(marker);
    // 5 messages of more than 3,000 characters each, of which at most 2,000 are sent.
    expect(sent.length).toBeLessThan(5 * 2000 + 600);
  });
});

describe('profile extraction: the evidence check', () => {
  it('keeps an item that quotes a user message, whatever the case and the white space', async () => {
    mockLLM(() => ({
      items: [
        item('The user drinks oolong tea in the morning.', 'I always drink oolong tea in the morning', 'habit'),
        item('The user does not drink coffee.', '  NEVER   coffee.\n Which   teapot '),
        item('The user has a gas stove.', 'my flat has a gas stove', 'fact'),
      ],
    }));
    const extraction = await intelligence.extractProfile(CONVERSATION);
    expect(extraction.items.map((entry) => entry.statement)).toEqual([
      'The user drinks oolong tea in the morning.',
      'The user does not drink coffee.',
      'The user has a gas stove.',
    ]);
    expect(extraction.items.map((entry) => entry.kind)).toEqual(['habit', 'preference', 'fact']);
    expect(extraction.dropped).toBe(0);
  });

  it('drops an item whose evidence is not in a user message or is too short', async () => {
    mockLLM(() => ({
      items: [
        item('The user owns a cast iron kettle.', 'I own a cast iron kettle'),
        item('The user likes green tea.', 'I really like green tea'),
        item('The user enjoys a quokka-shaped mug.', 'enjoy a quokka-shaped mug'),
        item('The user uses a small clay pot.', 'A small clay pot suits oolong'),
        item('The user drinks oolong.', 'oolong'),
        item('The user has a stove.', ' a gas  '),
        // The two halves are in two different messages, not in one.
        item('The user drinks tea on a gas stove.', 'never coffee. Which teapot fits that? Good. By the way'),
      ],
    }));
    const extraction = await intelligence.extractProfile(CONVERSATION);
    expect(extraction.items.map((entry) => entry.statement)).toEqual(['The user owns a cast iron kettle.']);
    expect(extraction.dropped).toBe(6);
  });

  it('drops an unknown kind and a missing statement, and keeps a repeated statement once', async () => {
    mockLLM(() => ({
      items: [
        item('The user owns a cast iron kettle.', 'I own a cast iron kettle', 'fact'),
        item('The user has a gas stove.', 'my flat has a gas stove', 'opinion'),
        { kind: 'fact', evidence: 'my flat has a gas stove', confidence: 0.9 },
        item('   ', 'my flat has a gas stove', 'fact'),
        item('The user owns a cast iron kettle.', 'my flat has a gas stove and I own a cast iron kettle', 'fact'),
        item(`The user ${'really '.repeat(60)}likes tea.`, 'I always drink oolong tea', 'preference'),
        'not an object',
        item('The user never drinks coffee.', 'never coffee', 'preference'),
      ],
    }));
    const extraction = await intelligence.extractProfile(CONVERSATION);
    expect(extraction.items.map((entry) => entry.statement)).toEqual([
      'The user owns a cast iron kettle.',
      'The user never drinks coffee.',
    ]);
    expect(extraction.dropped).toBe(6);
  });

  it('does not read a thirteenth item of a chunk', async () => {
    const statements = Array.from({ length: 14 }, (_, index) => `The user owns kettle number ${index + 1}.`);
    mockLLM(() => ({ items: statements.map((statement) => item(statement, 'I own a cast iron kettle', 'fact')) }));
    const extraction = await intelligence.extractProfile(CONVERSATION);
    expect(extraction.items.map((entry) => entry.statement)).toEqual(statements.slice(0, 12));
  });

  it('clamps the confidence and survives a reply that is not the expected object', async () => {
    mockLLM((_request, index) => (index === 0 ? { items: [item('The user has a gas stove.', 'my flat has a gas stove', 'fact', 7)] } : 'no json'));
    const first = await intelligence.extractProfile(CONVERSATION);
    expect(first.items).toHaveLength(1);
    expect(first.items[0]!.confidence).toBe(1);

    mockLLM(() => ({ facts: [] }));
    expect(await intelligence.extractProfile(CONVERSATION)).toEqual({ items: [], dropped: 0 });
  });
});

describe('ingestProfile', () => {
  const T1 = '2023-05-20T09:15:00.000Z';
  const T2 = '2023-06-02T18:40:00.000Z';
  const dated: IngestMessage[] = [
    { role: 'user', content: 'I always drink oolong tea in the morning, never coffee.', timestamp: T1 },
    { role: 'assistant', content: 'Noted. Anything else about your kitchen?', timestamp: T1 },
    { role: 'user', content: 'My flat has a gas stove and I own a cast iron kettle.', timestamp: T2 },
    { role: 'user', content: 'I go running every Sunday before breakfast.', timestamp: 'not a date' },
  ];
  const reply = {
    items: [
      item('The user drinks oolong tea in the morning.', 'I always drink oolong tea in the morning', 'habit', 0.8),
      item('The user owns a cast iron kettle.', 'I own a cast iron kettle', 'fact', 0.95),
      item('The user goes running every Sunday before breakfast.', 'I go running every Sunday', 'habit', 0.7),
    ],
  };

  it('stores each item as a profile memory with its kind, its origin and the time of its evidence', async () => {
    const namespace = namespaceOf('store');
    mockLLM(() => reply);
    const before = Date.now();
    const result = await intelligence.ingestProfile(dated, { namespace, sessionId: 'session-7', agentId: 'agent-3' });
    const after = Date.now();

    expect(result.items).toHaveLength(3);
    expect(result.created).toHaveLength(3);
    expect(result.duplicates).toBe(0);
    expect(result.dropped).toBe(0);

    const byContent = new Map(result.created.map((memory) => [memory.content, memory]));
    const tea = byContent.get('The user drinks oolong tea in the morning.')!;
    const kettle = byContent.get('The user owns a cast iron kettle.')!;
    const running = byContent.get('The user goes running every Sunday before breakfast.')!;

    expect(tea.id.namespace).toBe(namespace);
    expect(tea.memoryType).toBe(MemoryType.SEMANTIC);
    expect(tea.metadata.tags).toEqual(['profile', 'profile:habit']);
    expect(kettle.metadata.tags).toEqual(['profile', 'profile:fact']);
    expect(tea.metadata.salience).toBe(7);
    expect(tea.metadata.confidence).toBe(0.8);
    expect(tea.metadata.source.type).toBe('extraction');
    expect(tea.metadata.source.sessionId).toBe('session-7');
    expect(tea.metadata.source.agentId).toBe('agent-3');
    expect(new Date(tea.metadata.source.timestamp).toISOString()).toBe(T1);
    expect(new Date(kettle.metadata.source.timestamp).toISOString()).toBe(T2);
    // Without a valid timestamp the source time is the time of the create.
    const runningTime = new Date(running.metadata.source.timestamp).getTime();
    expect(runningTime).toBeGreaterThanOrEqual(before);
    expect(runningTime).toBeLessThanOrEqual(after);

    const stored = await memoryService.getMemory(tea.id);
    expect(stored?.metadata.tags).toEqual(['profile', 'profile:habit']);
    expect(new Date(stored!.metadata.source.timestamp).toISOString()).toBe(T1);
  });

  it('stores nothing a second time and counts the duplicates', async () => {
    const namespace = namespaceOf('twice');
    mockLLM(() => reply);
    const first = await intelligence.ingestProfile(dated, { namespace });
    expect(first.created).toHaveLength(3);

    const second = await intelligence.ingestProfile(dated, { namespace });
    expect(second.items).toHaveLength(3);
    expect(second.created).toEqual([]);
    expect(second.duplicates).toBe(3);

    const listed = await memoryService.searchMemories({ namespace, limit: 50 });
    expect(listed.filter((memory) => memory.metadata.tags.includes('profile'))).toHaveLength(3);
  });

  it('writes no relation and invalidates nothing, also next to a turn with the same words', async () => {
    const namespace = namespaceOf('no_resolution');
    const turn = await memoryService.createMemory({
      content: 'I always drink oolong tea in the morning, never coffee.',
      memoryType: MemoryType.EPISODIC,
      namespace,
      source: { type: 'conversation', sessionId: 'session-7', timestamp: new Date(T1) },
    });
    const older = await memoryService.createMemory({
      content: 'The user drinks green tea in the morning.',
      memoryType: MemoryType.SEMANTIC,
      namespace,
      tags: ['profile', 'profile:habit'],
    });

    const requests = mockLLM(() => reply);
    const result = await intelligence.ingestProfile(dated, { namespace, sessionId: 'session-7' });
    expect(result.created).toHaveLength(3);
    // One extraction request, and no request of a resolution step.
    expect(requests).toHaveLength(1);
    expect(requests.every(isProfileRequest)).toBe(true);

    for (const memory of [...result.created, turn, older]) {
      expect(await memoryService.getRelations(memory.id)).toEqual([]);
      const stored = await memoryService.getMemory(memory.id);
      expect(stored?.invalidatedAt ?? null).toBeNull();
    }
  });

  it('does nothing without a configured model', async () => {
    const requests = mockLLM(() => reply);
    const off = new IntelligenceService(memoryService, new LLMService({ useEnvFallback: false }));
    expect(off.isEnabled()).toBe(false);
    const result = await off.ingestProfile(dated, { namespace: namespaceOf('off') });
    expect(result).toEqual({ items: [], created: [], duplicates: 0, dropped: 0 });
    expect(await off.extractProfile(dated)).toEqual({ items: [], dropped: 0 });
    expect(requests).toHaveLength(0);
    expect(await memoryService.searchMemories({ namespace: namespaceOf('off'), limit: 5 })).toEqual([]);
  });
});

describe('ingest with the kinds of extraction', () => {
  const messages: IngestMessage[] = [
    { role: 'user', content: 'I always drink oolong tea in the morning, never coffee.' },
    { role: 'assistant', content: 'Understood, no coffee for you.' },
  ];
  const fact = {
    content: 'The user switched the project to the embedded store',
    memoryType: 'semantic',
    tags: ['project'],
    entities: [],
    salience: 6,
    confidence: 0.9,
  };
  const respond = (request: ChatRequest): unknown =>
    isProfileRequest(request)
      ? { items: [item('The user never drinks coffee.', 'never coffee')] }
      : { facts: [fact] };

  it('without `extract` sends the fact extraction only, as before', async () => {
    const namespace = namespaceOf('default_extract');
    const requests = mockLLM(respond);
    const result = await intelligence.ingest(messages, { namespace, resolve: false });
    expect(requests).toHaveLength(1);
    expect(requests.some(isProfileRequest)).toBe(false);
    // The fact extraction sends every role.
    expect(requests[0]!.user).toContain('no coffee for you');
    expect(result.facts).toHaveLength(1);
    expect(result.created).toHaveLength(1);
    expect(result).not.toHaveProperty('profile');
    expect(result.created[0]!.metadata.tags).not.toContain('profile');
  });

  it('with `profile` alone sends no fact extraction request', async () => {
    const namespace = namespaceOf('profile_only');
    const requests = mockLLM(respond);
    const result = await intelligence.ingest(messages, { namespace, extract: ['profile'] });
    expect(requests).toHaveLength(1);
    expect(requests.every(isProfileRequest)).toBe(true);
    expect(result.facts).toEqual([]);
    expect(result.created).toEqual([]);
    expect(result.resolutions).toEqual([]);
    expect(result.profile?.items).toHaveLength(1);
    expect(result.profile?.created).toHaveLength(1);
    expect(result.profile?.created[0]!.metadata.tags).toEqual(['profile', 'profile:preference']);
    expect(result.profile?.duplicates).toBe(0);
  });

  it('with both runs both and keeps their results apart', async () => {
    const namespace = namespaceOf('both');
    const requests = mockLLM(respond);
    const result = await intelligence.ingest(messages, { namespace, resolve: false, extract: ['facts', 'profile'] });
    expect(requests).toHaveLength(2);
    expect(requests.filter(isProfileRequest)).toHaveLength(1);
    expect(result.created.map((memory) => memory.content)).toEqual([fact.content]);
    expect(result.profile?.created.map((memory) => memory.content)).toEqual(['The user never drinks coffee.']);
  });
});
