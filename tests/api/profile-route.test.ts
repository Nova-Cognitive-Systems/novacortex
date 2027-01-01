/**
 * Profile memories over REST (K.25): the field `extract` of
 * `POST /memories/ingest` and the option `profile` of `POST /search`.
 *
 * The shell runs in this process with a local stand-in for the embedding
 * endpoint (tests/helpers/mcp.ts) and a local fake of the chat endpoint.
 * Nothing leaves the test process. All fixtures are synthetic.
 *
 * The brief of K.25 also lists cases for `POST /answer`. That route is part
 * of the answer service, which is not in the base of this branch, so these
 * cases are not here.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEmbeddingStub, type EmbeddingStub } from '../helpers/mcp.js';
import { mintToken, restClient, type RestClient, type RestReply } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const A = 'profile_alpha';
const B = 'profile_beta';

interface ChatCall {
  system: string;
  user: string;
}

/** A fake OpenAI-compatible chat endpoint. It answers the profile extraction with items and the fact extraction with one fact. */
interface ChatFake {
  url: string;
  calls: ChatCall[];
  close(): Promise<void>;
}

const PROFILE_ITEMS = [
  {
    statement: "The user's cat sleeps on the sofa every afternoon.",
    kind: 'fact',
    evidence: 'My cat sleeps on the sofa every afternoon',
    confidence: 0.9,
  },
  {
    statement: 'The user pays every invoice before its deadline.',
    kind: 'habit',
    evidence: 'I pay every invoice before the deadline',
    confidence: 0.8,
  },
  // Quotes the assistant, not the user: the evidence check drops it.
  {
    statement: 'The user wants a reminder.',
    kind: 'preference',
    evidence: 'Shall I set a reminder for the next one',
    confidence: 0.6,
  },
];

const FACT = {
  content: 'The user asked for help with a monthly plan',
  memoryType: 'semantic',
  tags: ['planning'],
  entities: [],
  salience: 5,
  confidence: 0.9,
};

const isFactRequest = (call: ChatCall): boolean => call.system.includes('"facts"');

async function startChatFake(): Promise<ChatFake> {
  const fake: ChatFake = { url: '', calls: [], close: async () => {} };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
        res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content: string }>;
      };
      const call: ChatCall = {
        system: body.messages.find((message) => message.role === 'system')?.content ?? '',
        user: body.messages.filter((message) => message.role === 'user').map((message) => message.content).join('\n'),
      };
      fake.calls.push(call);
      const content = JSON.stringify(isFactRequest(call) ? { facts: [FACT] } : { items: PROFILE_ITEMS });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 10, completion_tokens: 10 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  fake.close = () => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return fake;
}

const MESSAGES = [
  { role: 'user', content: 'My cat sleeps on the sofa every afternoon, so I work at the desk.', timestamp: '2024-03-04T10:00:00.000Z' },
  { role: 'assistant', content: 'That sounds cosy. Shall I set a reminder for the next one?' },
  { role: 'user', content: 'No need, I pay every invoice before the deadline anyway.', timestamp: '2024-03-04T10:02:00.000Z' },
];

let stub: EmbeddingStub;
let chat: ChatFake;
let server: ShellServer;
let rest: RestClient;
let boundA: string;

async function store(namespace: string, content: string, extra: Record<string, unknown> = {}): Promise<string> {
  const reply = await rest('POST', '/memories', { body: { content, memoryType: 'episodic', namespace, ...extra } });
  expect(reply.status, reply.text).toBe(201);
  return reply.body.id.id as string;
}

async function tagged(namespace: string, tag: string): Promise<Array<{ content: string; metadata: { tags: string[] } }>> {
  const reply = await rest('GET', `/memories?namespace=${namespace}&tags=${tag}&limit=50`);
  expect(reply.status, reply.text).toBe(200);
  return reply.body.data;
}

interface Row {
  memory: { id: { id: string; namespace: string }; content: string; metadata: { tags: string[] } };
  score?: number;
  layer?: string;
}
const rows = (reply: RestReply): Row[] => reply.body.data as Row[];
const profileRows = (reply: RestReply): Row[] => rows(reply).filter((row) => row.layer === 'profile');

beforeAll(async () => {
  stub = await startEmbeddingStub();
  chat = await startChatFake();
  server = await startShellServer({
    license: 'enterprise',
    env: {
      EMBEDDING_URL: stub.url,
      EMBEDDING_API_KEY: stub.apiKey,
      LLM_BASE_URL: chat.url,
      LLM_API_KEY: ['synthetic', 'chat', 'key'].join('-'),
      LLM_MODEL: 'fake-chat-model',
    },
  });
  rest = restClient(server);
  boundA = await mintToken('admin-full', { namespaceClaim: A });
}, 120_000);

afterAll(async () => {
  await server?.stop();
  await chat?.close();
  await stub?.close();
});

describe('POST /memories/ingest with `extract`', () => {
  it('with dryRun returns the profile items and stores nothing', async () => {
    const before = chat.calls.length;
    const reply = await rest('POST', '/memories/ingest', {
      body: { messages: MESSAGES, namespace: A, extract: ['profile'], dryRun: true },
    });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.dryRun).toBe(true);
    expect(reply.body.profile.count).toBe(2);
    expect(reply.body.profile.items.map((item: { statement: string }) => item.statement)).toEqual([
      PROFILE_ITEMS[0]!.statement,
      PROFILE_ITEMS[1]!.statement,
    ]);
    expect(reply.body.profile.items[0].kind).toBe('fact');
    // The fact extraction did not run.
    expect(reply.body.facts).toEqual([]);
    expect(reply.body.count).toBe(0);
    const calls = chat.calls.slice(before);
    expect(calls).toHaveLength(1);
    expect(calls.some(isFactRequest)).toBe(false);
    // Only the user's messages went to the endpoint.
    expect(calls[0]!.user).toContain('My cat sleeps on the sofa');
    expect(calls[0]!.user).not.toContain('Shall I set a reminder');

    expect(await tagged(A, 'profile')).toEqual([]);
  });

  it('with wait stores the profile memories and reports their count', async () => {
    const before = chat.calls.length;
    const reply = await rest('POST', '/memories/ingest', {
      body: { messages: MESSAGES, namespace: A, sessionId: 'talk-1', extract: ['profile'], wait: true },
    });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.counts.profile).toEqual({ items: 2, created: 2, duplicates: 0, dropped: 1 });
    expect(reply.body.counts.facts).toBe(0);
    expect(reply.body.counts.created).toBe(0);
    expect(reply.body.profile.created.map((memory: { content: string }) => memory.content)).toEqual([
      PROFILE_ITEMS[0]!.statement,
      PROFILE_ITEMS[1]!.statement,
    ]);
    expect(reply.body.profile.created[0].tags).toEqual(['profile', 'profile:fact']);
    expect(chat.calls.slice(before).some(isFactRequest)).toBe(false);

    const stored = await tagged(A, 'profile');
    expect(stored.map((memory) => memory.content).sort()).toEqual(
      [PROFILE_ITEMS[0]!.statement, PROFILE_ITEMS[1]!.statement].sort(),
    );

    // The same conversation again: nothing new, two duplicates.
    const again = await rest('POST', '/memories/ingest', {
      body: { messages: MESSAGES, namespace: A, extract: ['profile'], wait: true },
    });
    expect(again.status, again.text).toBe(200);
    expect(again.body.counts.profile).toEqual({ items: 2, created: 0, duplicates: 2, dropped: 1 });
    expect(await tagged(A, 'profile')).toHaveLength(2);
  });

  it('as a job reports the counts of the profile part when it is done', async () => {
    const namespace = 'profile_job';
    const accepted = await rest('POST', '/memories/ingest', {
      body: { messages: MESSAGES, namespace, extract: ['facts', 'profile'], resolve: false },
    });
    expect(accepted.status, accepted.text).toBe(202);
    let job: RestReply | undefined;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      job = await rest('GET', `/memories/ingest/${accepted.body.jobId}`);
      expect(job.status).toBe(200);
      if (job.body.status === 'done' || job.body.status === 'error') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(job!.body.status, job!.text).toBe('done');
    expect(job!.body.result.counts.profile).toEqual({ items: 2, created: 2, duplicates: 0, dropped: 1 });
    expect(job!.body.result.counts.facts).toBe(1);
    expect(job!.body.result.counts.created).toBe(1);
    expect(await tagged(namespace, 'profile')).toHaveLength(2);
  });

  it('rejects an empty list and an unknown value', async () => {
    const before = chat.calls.length;
    for (const extract of [[], ['profile', 'entities'], ['PROFILE'], 'profile', [7]]) {
      const reply = await rest('POST', '/memories/ingest', {
        body: { messages: MESSAGES, namespace: A, extract, wait: true },
      });
      expect(reply.status, JSON.stringify(extract)).toBe(400);
    }
    expect(chat.calls.length).toBe(before);
  });

  it('without the field runs the fact extraction only, as before', async () => {
    const namespace = 'profile_default';
    const before = chat.calls.length;
    const reply = await rest('POST', '/memories/ingest', {
      body: { messages: MESSAGES, namespace, wait: true, resolve: false },
    });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.counts).toEqual({ facts: 1, created: 1, duplicates: 0, resolutions: 0 });
    expect(reply.body).not.toHaveProperty('profile');
    const calls = chat.calls.slice(before);
    expect(calls).toHaveLength(1);
    expect(calls.every(isFactRequest)).toBe(true);
    expect(await tagged(namespace, 'profile')).toEqual([]);

    const dry = await rest('POST', '/memories/ingest', { body: { messages: MESSAGES, namespace, dryRun: true } });
    expect(dry.status, dry.text).toBe(200);
    expect(dry.body).toEqual({ dryRun: true, facts: [expect.objectContaining({ content: FACT.content })], count: 1 });
  });
});

describe('POST /search with `profile`', () => {
  // Shares no word with a profile statement, so the vectors alone order the group.
  const QUERY = 'kitten dozing';
  let turnA = '';
  let turnB = '';

  beforeAll(async () => {
    // The profile memories of A are those of the ingest above.
    turnA = await store(A, 'We talked about a kitten that was dozing in a basket.');
    await store(A, 'Ships leave the harbour at dawn.');
    turnB = await store(B, 'A kitten was dozing in the garden of the neighbours.');
    await store(B, 'The feline of B is napping on the settee in the hall.', { memoryType: 'semantic', tags: ['profile'] });
  });

  it('returns the profile group after the page for a text query', async () => {
    const plain = await rest('POST', '/search', { body: { query: QUERY, namespace: A, limit: 1 } });
    expect(plain.status, plain.text).toBe(200);
    expect(rows(plain).every((row) => row.layer === undefined)).toBe(true);

    const reply = await rest('POST', '/search', { body: { query: QUERY, namespace: A, limit: 1, profile: 3 } });
    expect(reply.status, reply.text).toBe(200);
    expect(['hybrid', 'semantic']).toContain(reply.body.mode);
    const data = rows(reply);
    expect(data[0]!.memory.id.id).toBe(turnA);
    expect(typeof data[0]!.score).toBe('number');
    expect(data[0]!.layer).toBeUndefined();
    const profiles = profileRows(reply);
    expect(profiles.length).toBeGreaterThanOrEqual(1);
    expect(profiles[0]!.memory.content).toBe(PROFILE_ITEMS[0]!.statement);
    expect(profiles.every((row) => row.score === undefined)).toBe(true);
    expect(profiles.every((row) => row.memory.metadata.tags.includes('profile'))).toBe(true);
    // The group is the tail of the reply.
    expect(data.slice(data.length - profiles.length)).toEqual(profiles);
    expect(reply.body.count).toBe(data.length);
    // The ranked part holds no profile memory.
    expect(data.slice(0, data.length - profiles.length).some((row) => row.memory.metadata.tags.includes('profile'))).toBe(false);
  });

  it('gives a token bound to A no profile memory of B', async () => {
    const reply = await rest('POST', '/search', { token: boundA, body: { query: QUERY, limit: 5, profile: 20 } });
    expect(reply.status, reply.text).toBe(200);
    expect(rows(reply).length).toBeGreaterThan(0);
    expect(rows(reply).every((row) => row.memory.id.namespace === A)).toBe(true);
    expect(profileRows(reply).length).toBeGreaterThanOrEqual(1);
    expect(reply.text).not.toContain('feline of B');

    const named = await rest('POST', '/search', { token: boundA, body: { query: QUERY, namespace: B, limit: 5, profile: 20 } });
    expect(named.text).not.toContain('feline of B');
    expect(named.text).not.toContain('garden of the neighbours');
  });

  it('from an unbound token returns the group of the named namespace', async () => {
    const reply = await rest('POST', '/search', { body: { query: QUERY, namespace: B, limit: 1, profile: 3 } });
    expect(reply.status, reply.text).toBe(200);
    const data = rows(reply);
    expect(data[0]!.memory.id.id).toBe(turnB);
    expect(profileRows(reply).map((row) => row.memory.content)).toEqual([
      'The feline of B is napping on the settee in the hall.',
    ]);
    expect(data.every((row) => row.memory.id.namespace === B)).toBe(true);
    expect(data[data.length - 1]!.layer).toBe('profile');
  });

  it('from an unbound token without a namespace is a 400 and runs no search', async () => {
    const embedded = stub.embedded;
    for (const profile of [3, 1, 20]) {
      const reply = await rest('POST', '/search', { body: { query: QUERY, limit: 5, profile } });
      expect(reply.status, reply.text).toBe(400);
      expect(reply.body.error).toBe('bad_request');
      expect(reply.body.message).toContain('profile');
      expect(reply.body.message).toContain('namespace');
      expect(reply.body).not.toHaveProperty('data');
    }
    // The query was not embedded: no search ran.
    expect(stub.embedded).toBe(embedded);
  });

  it('with 0 and without a namespace answers as without the field', async () => {
    const shape = (reply: RestReply) => rows(reply).map((row) => [row.memory.id.namespace, row.memory.id.id, row.score]);
    const without = await rest('POST', '/search', { body: { query: QUERY, limit: 5 } });
    expect(without.status, without.text).toBe(200);
    const namespaces = new Set(rows(without).map((row) => row.memory.id.namespace));
    expect(namespaces.has(A)).toBe(true);
    expect(namespaces.has(B)).toBe(true);

    const zero = await rest('POST', '/search', { body: { query: QUERY, limit: 5, profile: 0 } });
    expect(zero.status, zero.text).toBe(200);
    expect(shape(zero)).toEqual(shape(without));
    expect(zero.body.mode).toBe(without.body.mode);
    expect(rows(zero).every((row) => row.layer === undefined)).toBe(true);
  });
});
