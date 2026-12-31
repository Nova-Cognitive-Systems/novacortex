/**
 * K.26: POST /answer over REST.
 *
 * The shell runs in this process with a local stand-in for the embedding
 * endpoint (tests/helpers/mcp.ts) and a local fake of the chat endpoint, which
 * is defined in this file and records every request it gets. The route
 * answers from one namespace: the one of a bound token, or the named one, or
 * `default`. It needs `memories:read`, checks its body with a strict schema,
 * answers 503 without a model and 502 when the model gave no reply.
 *
 * Every memory, question and reply in this file is written for the test.
 * Nothing leaves the test process.
 */
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEmbeddingStub, type EmbeddingStub } from '../helpers/mcp.js';
import { createMemory, mintToken, restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const A = 'answer_alpha';
const B = 'answer_beta';
const REFUSAL = 'I do not have that information in my memory.';
const QUESTION = 'Where does the cat sleep?';

const IN_A = 'zqxalpha The cat sleeps on the sofa in the alpha house.';
const IN_B = 'zqxbeta The cat sleeps on the couch in the beta house.';
const IN_DEFAULT = 'zqxdefault The cat sleeps on the settee in the default house.';

const CHAT_KEY = 'fake-chat-key';
const CHAT_MODEL = 'fake-chat-model';

// ---------------------------------------------------------------------------
// A fake of an OpenAI-compatible chat endpoint
// ---------------------------------------------------------------------------
interface ChatBody {
  model?: string;
  max_tokens?: number;
  messages?: Array<{ role: string; content: string }>;
}

interface ChatRequest {
  path: string;
  authorization: string | undefined;
  body: ChatBody;
  /** The system text and the user text of the request. */
  system: string;
  user: string;
}

interface FakeReply {
  content: string;
  /** `finish_reason` of the choice; `stop` when not given, `null` for an endpoint that reports none. */
  finish?: string | null;
  /** `completion_tokens` of the usage; 5 when not given. */
  completionTokens?: number;
}

interface FakeChat {
  url: string;
  requests: ChatRequest[];
  /** The content of the reply, a reply with its finish reason and its output tokens, or an HTTP status for a call that fails. */
  reply: (request: ChatRequest) => string | number | FakeReply;
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** The second look is the call with the small output limit. */
/** The output limit of the second look; the first call has 2,000, the plain call 700. */
const SECOND_LOOK_TOKENS = 400;

function defaultReply(request: ChatRequest): string {
  if (request.body.max_tokens === SECOND_LOOK_TOKENS) return 'ANSWER: zqxsecond On the sofa.';
  return 'NOTES: none\nANSWER: zqxfirst On the sofa.';
}

async function startFakeChat(): Promise<FakeChat> {
  const fake: FakeChat = { url: '', requests: [], reply: defaultReply, close: async () => {} };
  const server = createServer((req, res) => {
    void (async () => {
      const raw = await readBody(req);
      const body = (raw ? JSON.parse(raw) : {}) as ChatBody;
      const request: ChatRequest = {
        path: req.url ?? '',
        authorization: req.headers['authorization'],
        body,
        system: body.messages?.find((message) => message.role === 'system')?.content ?? '',
        user: body.messages?.find((message) => message.role === 'user')?.content ?? '',
      };
      fake.requests.push(request);
      const reply = fake.reply(request);
      if (typeof reply === 'number') {
        res.writeHead(reply, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'the fake refuses this call' } }));
        return;
      }
      const given: FakeReply = typeof reply === 'string' ? { content: reply } : reply;
      const finish = given.finish === undefined ? 'stop' : given.finish;
      const completion = given.completionTokens ?? 5;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          object: 'chat.completion',
          model: CHAT_MODEL,
          choices: [{ index: 0, message: { role: 'assistant', content: given.content }, ...(finish === null ? {} : { finish_reason: finish }) }],
          usage: { prompt_tokens: 21, completion_tokens: completion, total_tokens: 21 + completion },
        }),
      );
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return fake;
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
let embeddings: EmbeddingStub;
let chat: FakeChat;
let server: ShellServer;
let rest: RestClient;
let boundToA: string;
let reader: string;
let withoutRead: string;

beforeAll(async () => {
  embeddings = await startEmbeddingStub();
  chat = await startFakeChat();
  server = await startShellServer({
    license: 'enterprise',
    env: {
      EMBEDDING_URL: embeddings.url,
      EMBEDDING_API_KEY: embeddings.apiKey,
      LLM_BASE_URL: chat.url,
      LLM_API_KEY: CHAT_KEY,
      LLM_MODEL: CHAT_MODEL,
    },
  });
  rest = restClient(server);
  boundToA = await mintToken('agent', { agentId: 'answer-agent', namespaceClaim: A });
  reader = await mintToken('admin-readonly');
  withoutRead = await mintToken('knowledge-ingest');
  await createMemory(rest, A, IN_A);
  await createMemory(rest, B, IN_B);
  await createMemory(rest, 'default', IN_DEFAULT);
}, 120000);

afterAll(async () => {
  await server?.stop();
  await chat?.close();
  await embeddings?.close();
});

/** Sends one answer request and returns the reply with the requests the chat endpoint got for it. */
async function ask(token: string | undefined, body: Record<string, unknown>) {
  const before = chat.requests.length;
  const reply = await rest('POST', '/answer', { ...(token === undefined ? {} : { token }), body });
  return { reply, sent: chat.requests.slice(before) };
}

describe('POST /answer: who may call it', () => {
  it('answers 401 without a token and 403 to a token without memories:read, and calls no model', async () => {
    const before = chat.requests.length;
    const anonymous = await rest('POST', '/answer', { token: null, body: { question: QUESTION } });
    expect(anonymous.status).toBe(401);
    const denied = await rest('POST', '/answer', { token: withoutRead, body: { question: QUESTION } });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('insufficient_scope');
    for (const reply of [anonymous, denied]) {
      expect(reply.text).not.toContain('zqx');
    }
    expect(chat.requests.length).toBe(before);
  });
});

describe('POST /answer: the body', () => {
  it('answers 400 to an unknown field, an empty question, a limit of 51 and other values outside the schema', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['an unknown field', { question: QUESTION, style: 'short' }],
      ['an empty question', { question: '' }],
      ['no question', {}],
      ['a question of 2,001 characters', { question: 'q'.repeat(2001) }],
      ['a limit of 51', { question: QUESTION, search: { limit: 51 } }],
      ['a limit of 0', { question: QUESTION, search: { limit: 0 } }],
      ['an unknown search option', { question: QUESTION, search: { limit: 5, hybrid: false } }],
      ['a namespace among the search options', { question: QUESTION, search: { namespace: B } }],
      ['a date that is not ISO 8601', { question: QUESTION, now: 'yesterday' }],
      ['notes that are not a boolean', { question: QUESTION, notes: 'no' }],
    ];
    const before = chat.requests.length;
    for (const [label, body] of cases) {
      const reply = await rest('POST', '/answer', { token: reader, body });
      expect(reply.status, label).toBe(400);
      expect(reply.text, label).not.toContain('zqx');
    }
    expect(chat.requests.length).toBe(before);
  });

  it('accepts every field of the schema', async () => {
    const { reply, sent } = await ask(reader, {
      question: QUESTION,
      namespace: A,
      search: { limit: 50, expandTurns: 0 },
      notes: true,
      maxContextChars: 4000,
      includeResults: false,
      now: '2031-04-02T08:00:00Z',
    });
    expect(reply.status, reply.text).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.user).toContain('2031-04-02');
    expect(sent[0]!.user).toContain(QUESTION);
  });
});

describe('POST /answer: the answer', () => {
  it('returns the result of the service and sends one request to the model endpoint', async () => {
    const { reply, sent } = await ask(boundToA, { question: QUESTION });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.answer).toBe('zqxfirst On the sofa.');
    expect(reply.body.abstained).toBe(false);
    expect(reply.body.grounded).toBe(false);
    expect(reply.body.secondLook).toBe(false);
    expect(reply.body.notes).toEqual([]);
    expect(reply.body.notesDropped).toBe(0);
    expect(['hybrid', 'semantic', 'text']).toContain(reply.body.mode);
    expect(reply.body.context.entries).toBe(1);
    expect(reply.body.context.entriesLeftOut).toBe(0);
    expect(reply.body.context.characters).toBeGreaterThan(IN_A.length);
    expect(reply.body.usage).toEqual({ calls: 1, inputTokens: 21, outputTokens: 5 });
    expect(reply.body.protocol.version.length).toBeGreaterThan(0);
    expect(reply.body.protocol.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(reply.body.results).toBeUndefined();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe('/v1/chat/completions');
    expect(sent[0]!.authorization).toBe(`Bearer ${CHAT_KEY}`);
    expect(sent[0]!.body.model).toBe(CHAT_MODEL);
    expect(sent[0]!.body.max_tokens).toBe(2000);
    expect(sent[0]!.body.messages!.map((message) => message.role)).toEqual(['system', 'user']);
    expect(sent[0]!.system).toContain(REFUSAL);
  });

  it('answers a token bound to namespace A from A, also when the body names namespace B', async () => {
    const { reply, sent } = await ask(boundToA, { question: QUESTION, namespace: B, includeResults: true });
    expect(reply.status, reply.text).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.user).toContain(IN_A);
    expect(JSON.stringify(sent[0]!.body)).not.toContain('zqxbeta');
    expect(JSON.stringify(sent[0]!.body)).not.toContain('zqxdefault');
    expect(reply.text).not.toContain('zqxbeta');
    expect(reply.text).not.toContain('zqxdefault');
    expect(reply.text).not.toContain(B);
  });

  it('answers an unbound token without a namespace from default only, and from the named namespace when it names one', async () => {
    const plain = await ask(reader, { question: QUESTION });
    expect(plain.reply.status, plain.reply.text).toBe(200);
    expect(plain.sent).toHaveLength(1);
    expect(plain.sent[0]!.user).toContain(IN_DEFAULT);
    expect(JSON.stringify(plain.sent[0]!.body)).not.toContain('zqxalpha');
    expect(JSON.stringify(plain.sent[0]!.body)).not.toContain('zqxbeta');

    const named = await ask(reader, { question: QUESTION, namespace: B });
    expect(named.reply.status, named.reply.text).toBe(200);
    expect(named.sent).toHaveLength(1);
    expect(named.sent[0]!.user).toContain(IN_B);
    expect(JSON.stringify(named.sent[0]!.body)).not.toContain('zqxalpha');
    expect(JSON.stringify(named.sent[0]!.body)).not.toContain('zqxdefault');
  });

  it('returns with includeResults the results of the answered namespace only', async () => {
    const { reply } = await ask(boundToA, { question: QUESTION, includeResults: true });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.results).toHaveLength(1);
    for (const result of reply.body.results) {
      expect(result.memory.id.namespace).toBe(A);
    }
    expect(reply.body.results[0].memory.content).toBe(IN_A);
    expect(reply.text).not.toContain('zqxbeta');
    expect(reply.text).not.toContain('zqxdefault');

    const unbound = await ask(reader, { question: QUESTION, namespace: B, includeResults: true });
    expect(unbound.reply.body.results).toHaveLength(1);
    expect(unbound.reply.body.results[0].memory.id.namespace).toBe(B);
    expect(unbound.reply.text).not.toContain('zqxalpha');
  });

  it('sends at most two requests to the model endpoint for one answer', async () => {
    chat.reply = (request) => {
      if (request.body.max_tokens === SECOND_LOOK_TOKENS) return 'ANSWER: zqxsecond On the sofa.';
      return `NOTES:\n- [1] "The cat sleeps on the sofa"\nANSWER: ${REFUSAL}`;
    };
    try {
      const { reply, sent } = await ask(boundToA, { question: QUESTION });
      expect(reply.status, reply.text).toBe(200);
      expect(sent).toHaveLength(2);
      expect(sent.map((request) => request.body.max_tokens)).toEqual([2000, 400]);
      expect(sent[1]!.user).toContain(IN_A);
      expect(sent[1]!.system).not.toBe(sent[0]!.system);
      expect(reply.body.answer).toBe('zqxsecond On the sofa.');
      expect(reply.body.secondLook).toBe(true);
      expect(reply.body.abstained).toBe(false);
      expect(reply.body.grounded).toBe(true);
      expect(reply.body.notes).toHaveLength(1);
      expect(reply.body.notes[0].quote).toBe('The cat sleeps on the sofa');
      expect(reply.body.usage).toEqual({ calls: 2, inputTokens: 42, outputTokens: 10 });

      // A second look that refuses as well is the end: no third call.
      chat.reply = (request) =>
        request.body.max_tokens === SECOND_LOOK_TOKENS
          ? 'MISSING: the entries do not name the room'
          : `NOTES:\n- [1] "The cat sleeps on the sofa"\nANSWER: ${REFUSAL}`;
      const refused = await ask(boundToA, { question: QUESTION });
      expect(refused.reply.status, refused.reply.text).toBe(200);
      expect(refused.sent).toHaveLength(2);
      expect(refused.reply.body.abstained).toBe(true);
      expect(refused.reply.body.missing).toContain('do not name the room');
    } finally {
      chat.reply = defaultReply;
    }
  });

  it('returns grounded true with the valid note after a refusal of the second look', async () => {
    chat.reply = (request) =>
      request.body.max_tokens === SECOND_LOOK_TOKENS
        ? 'MISSING: the entries do not name the room'
        : `NOTES:\n- [1] "The cat sleeps on the sofa"\nANSWER: ${REFUSAL}`;
    try {
      const { reply, sent } = await ask(boundToA, { question: QUESTION });
      expect(reply.status, reply.text).toBe(200);
      expect(sent).toHaveLength(2);
      expect(reply.body.abstained).toBe(true);
      expect(reply.body.secondLook).toBe(true);
      expect(reply.body.notes).toHaveLength(1);
      expect(reply.body.notes[0].quote).toBe('The cat sleeps on the sofa');
      expect(reply.body.grounded).toBe(true);
    } finally {
      chat.reply = defaultReply;
    }
  });

  it('lets the refusal stand when the reply of the second look is cut off or has no answer line (K26-F-2)', async () => {
    const first = `NOTES:\n- [1] "The cat sleeps on the sofa"\nANSWER: ${REFUSAL}`;
    const partial = 'NOTES:\n- [1] "The cat sleeps on the sofa"\nANSWER: zqxsecond On the so';
    const incomplete: Array<string | FakeReply> = [
      // The endpoint says that it ended the reply at the output limit.
      { content: partial, finish: 'length' },
      { content: 'NOTES:\n- [1] "The cat sleeps on the so', finish: 'length' },
      // The endpoint names no reason, and the reply has as many output tokens as the limit allows.
      { content: partial, finish: null, completionTokens: 400 },
      { content: partial, finish: 'stop', completionTokens: 400 },
      // A reply without an answer line, ended by the model.
      'NOTES:\n- [1] "The cat sleeps on the sofa"',
      'zqxsecond The cat sleeps on the sofa.',
    ];
    try {
      for (const second of incomplete) {
        chat.reply = (request) => (request.body.max_tokens === SECOND_LOOK_TOKENS ? second : first);
        const { reply, sent } = await ask(boundToA, { question: QUESTION });
        const at = JSON.stringify(second);
        expect(reply.status, reply.text).toBe(200);
        expect(sent, at).toHaveLength(2);
        expect(sent.map((request) => request.body.max_tokens), at).toEqual([2000, 400]);
        expect(reply.body.abstained, at).toBe(true);
        expect(reply.body.secondLook, at).toBe(true);
        expect(reply.body.secondLookIncomplete, at).toBe(true);
        expect(reply.body.answer, at).toBe(REFUSAL);
        expect(reply.text, at).not.toContain('zqxsecond');
        expect(reply.body.notes, at).toHaveLength(1);
        expect(reply.body.grounded, at).toBe(true);
      }

      // The same reply, whole: the answer of the second look is the result.
      chat.reply = (request) =>
        request.body.max_tokens === SECOND_LOOK_TOKENS
          ? { content: 'NOTES:\n- [1] "The cat sleeps on the sofa"\nANSWER: zqxsecond On the sofa.', finish: 'stop', completionTokens: 30 }
          : first;
      const whole = await ask(boundToA, { question: QUESTION });
      expect(whole.reply.status, whole.reply.text).toBe(200);
      expect(whole.reply.body.abstained).toBe(false);
      expect(whole.reply.body.answer).toBe('zqxsecond On the sofa.');
      expect(whole.reply.body).not.toHaveProperty('secondLookIncomplete');
    } finally {
      chat.reply = defaultReply;
    }
  });

  it('checks a refusal without a note with a second call, and returns the context of the second look', async () => {
    chat.reply = (request) =>
      request.body.max_tokens === SECOND_LOOK_TOKENS
        ? `NOTES: none\nANSWER: ${REFUSAL}\nMISSING: the entries do not name the room`
        : `NOTES: none\nANSWER: ${REFUSAL}`;
    try {
      const { reply, sent } = await ask(boundToA, { question: QUESTION, includeResults: true });
      expect(reply.status, reply.text).toBe(200);
      expect(sent).toHaveLength(2);
      expect(sent.map((request) => request.body.max_tokens)).toEqual([2000, SECOND_LOOK_TOKENS]);
      // The second look reads the memories of the answered namespace, and no other.
      expect(sent[1]!.user).toContain(IN_A);
      for (const request of sent) {
        expect(JSON.stringify(request.body)).not.toContain('zqxbeta');
        expect(JSON.stringify(request.body)).not.toContain('zqxdefault');
      }
      expect(reply.body.abstained).toBe(true);
      expect(reply.body.secondLook).toBe(true);
      expect(reply.body.grounded).toBe(false);
      expect(reply.body.notes).toEqual([]);
      expect(reply.body.missing).toContain('do not name the room');
      expect(reply.body.usage.calls).toBe(2);
      expect(reply.body.secondLookContext.entries).toBeGreaterThanOrEqual(reply.body.context.entries);
      expect(reply.body.secondLookContext.entriesLeftOut).toBe(0);
      expect(reply.body.secondLookResults.length).toBe(reply.body.secondLookContext.entries);
      for (const result of reply.body.secondLookResults) expect(result.memory.id.namespace).toBe(A);
      expect(reply.text).not.toContain('zqxbeta');
      expect(reply.text).not.toContain('zqxdefault');

      // Without includeResults the reply holds the counts of the context and no result.
      const bare = await ask(boundToA, { question: QUESTION });
      expect(bare.reply.body.secondLookContext.entries).toBeGreaterThan(0);
      expect(bare.reply.body).not.toHaveProperty('secondLookResults');
      expect(bare.reply.body).not.toHaveProperty('results');
    } finally {
      chat.reply = defaultReply;
    }
  });

  it('makes one plain call with notes off', async () => {
    chat.reply = () => 'zqxplain On the sofa.';
    try {
      const { reply, sent } = await ask(boundToA, { question: QUESTION, notes: false });
      expect(reply.status, reply.text).toBe(200);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body.max_tokens).toBe(700);
      expect(reply.body.answer).toBe('zqxplain On the sofa.');
      expect(reply.body.usage.calls).toBe(1);
    } finally {
      chat.reply = defaultReply;
    }
  });

  it('answers 502 with answer_failed when the model endpoint gives no reply', async () => {
    chat.reply = () => 400;
    try {
      const { reply, sent } = await ask(boundToA, { question: QUESTION });
      expect(reply.status).toBe(502);
      expect(reply.body.error).toBe('answer_failed');
      expect(reply.text).not.toContain('zqx');
      expect(reply.text).not.toContain('the fake refuses this call');
      expect(sent.length).toBeLessThanOrEqual(2);
    } finally {
      chat.reply = defaultReply;
    }
  });
});

describe('POST /answer in the OpenAPI document', () => {
  it('is listed with a security requirement and its replies', async () => {
    const reply = await rest('GET', '/openapi.json', { token: null });
    expect(reply.status).toBe(200);
    const operation = reply.body.paths?.['/answer']?.post;
    expect(operation, 'the document has no POST /answer').toBeDefined();
    expect(Array.isArray(operation.security)).toBe(true);
    expect(operation.security.length).toBeGreaterThan(0);
    expect(Object.keys(operation.security[0])).toEqual(['BearerAuth']);
    for (const status of ['200', '400', '401', '403', '502', '503']) {
      expect(Object.keys(operation.responses), status).toContain(status);
    }
    expect(operation.requestBody).toBeDefined();
  });
});

describe('POST /answer without a model', () => {
  it('answers 503 with intelligence_disabled when LLM_MODEL is not set', async () => {
    await server.stop();
    server = await startShellServer({
      license: 'enterprise',
      env: { EMBEDDING_URL: embeddings.url, EMBEDDING_API_KEY: embeddings.apiKey, LLM_BASE_URL: chat.url, LLM_API_KEY: CHAT_KEY },
    });
    rest = restClient(server);
    const before = chat.requests.length;
    const reply = await rest('POST', '/answer', { body: { question: QUESTION } });
    expect(reply.status).toBe(503);
    expect(reply.body.error).toBe('intelligence_disabled');
    expect(chat.requests.length).toBe(before);

    // The body is still checked, and the scope as well.
    const invalid = await rest('POST', '/answer', { body: { question: '' } });
    expect(invalid.status).toBe(400);
    const anonymous = await rest('POST', '/answer', { token: null, body: { question: QUESTION } });
    expect(anonymous.status).toBe(401);
  }, 120000);
});
