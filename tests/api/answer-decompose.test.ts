/**
 * K.27: POST /answer over REST, with the field `decompose`.
 *
 * The shell runs in this process with a local stand-in for the embedding
 * endpoint (tests/helpers/mcp.ts) and a local fake of the chat endpoint, which
 * is defined in this file and records every request it gets. The route
 * answers from one namespace: the one of a bound token, or the named one, or
 * `default`. With `decompose` the model is first asked for sub-queries, from
 * the question alone; the search then runs over the question and the
 * sub-queries, in that one namespace.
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

const A = 'decompose_alpha';
const B = 'decompose_beta';
const QUESTION = 'How many plants did I repot in spring?';
const PLAIN_QUESTION = 'Which plant stands on the balcony?';

const FERN = 'zqxalpha I repotted the fern into the blue pot in March.';
const FICUS = 'zqxalpha I repotted the ficus after it outgrew its pot in April.';
const IN_B = 'zqxbeta I repotted the quasarpalm and the nebulavine in the beta greenhouse.';

/** Words that only the memory of namespace B contains, and a mark that only a sub-query contains. */
const SUB_QUERIES = ['quasarpalm nebulavine beta greenhouse', 'zqxsubquerymark repotted into a new pot'];

const CHAT_KEY = 'fake-chat-key';
const CHAT_MODEL = 'fake-chat-model';
/** The output limits tell the calls apart: 200 for the plan call, 2,000 for the answer call. */
const PLAN_TOKENS = 200;
const ANSWER_TOKENS = 2000;

interface ChatBody {
  model?: string;
  max_tokens?: number;
  messages?: Array<{ role: string; content: string }>;
}

interface ChatRequest {
  body: ChatBody;
  system: string;
  user: string;
}

interface FakeChat {
  url: string;
  requests: ChatRequest[];
  plan: string;
  /** The finish reason of every reply. */
  finish: string;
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

/** The label of the entry with this content in the user text of an answer call. */
function labelOf(user: string, content: string): string {
  const at = user.indexOf(content);
  if (at < 0) return '0';
  const head = user.slice(0, at);
  return /\[(\d+)\][^\n]*\n$/.exec(head)?.[1] ?? '0';
}

/** An enumeration of the two memories of namespace A, as far as the request holds them. */
function enumeration(request: ChatRequest): string {
  const lines = ['NOTES:'];
  if (request.user.includes(FERN)) lines.push(`- [${labelOf(request.user, FERN)}] "I repotted the fern" => fern`);
  if (request.user.includes(FICUS)) lines.push(`- [${labelOf(request.user, FICUS)}] "I repotted the ficus" => ficus`);
  lines.push('COMPUTE: 1 + 1 = 2', 'ANSWER: zqxanswer You repotted 2 plants.');
  return lines.join('\n');
}

async function startFakeChat(): Promise<FakeChat> {
  const fake: FakeChat = {
    url: '',
    requests: [],
    plan: JSON.stringify({ needed: true, queries: SUB_QUERIES }),
    finish: 'stop',
    close: async () => {},
  };
  const server = createServer((req, res) => {
    void (async () => {
      const raw = await readBody(req);
      const body = (raw ? JSON.parse(raw) : {}) as ChatBody;
      const request: ChatRequest = {
        body,
        system: body.messages?.find((message) => message.role === 'system')?.content ?? '',
        user: body.messages?.find((message) => message.role === 'user')?.content ?? '',
      };
      fake.requests.push(request);
      const isPlan = body.max_tokens === PLAN_TOKENS;
      const content = isPlan ? fake.plan : enumeration(request);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          object: 'chat.completion',
          model: CHAT_MODEL,
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: fake.finish }],
          usage: isPlan
            ? { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 }
            : { prompt_tokens: 300, completion_tokens: 50, total_tokens: 350 },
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

let embeddings: EmbeddingStub;
let chat: FakeChat;
let server: ShellServer;
let rest: RestClient;
let boundToA: string;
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
  boundToA = await mintToken('agent', { agentId: 'decompose-agent', namespaceClaim: A });
  withoutRead = await mintToken('knowledge-ingest');
  await createMemory(rest, A, FERN);
  await createMemory(rest, A, FICUS);
  await createMemory(rest, B, IN_B);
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

/** Everything the process writes to its console and its output streams while `work` runs. */
async function captured<T>(work: () => Promise<T>): Promise<{ result: T; lines: string }> {
  let lines = '';
  const names = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const saved = names.map((name) => console[name]);
  const savedOut = process.stdout.write;
  const savedErr = process.stderr.write;
  const keep = (...parts: unknown[]): void => {
    lines += `${parts.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ')}\n`;
  };
  names.forEach((name) => {
    console[name] = keep;
  });
  process.stdout.write = ((chunk: unknown) => {
    keep(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => {
    keep(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    return { result: await work(), lines };
  } finally {
    names.forEach((name, index) => {
      console[name] = saved[index]!;
    });
    process.stdout.write = savedOut;
    process.stderr.write = savedErr;
  }
}

describe('POST /answer with decompose', () => {
  it('always: a plan call from the question alone, then the answer call; the reply has decomposition and computation', async () => {
    const { reply, sent } = await ask(boundToA, { question: QUESTION, decompose: 'always' });

    expect(reply.status).toBe(200);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.body.max_tokens).toBe(PLAN_TOKENS);
    expect(sent[0]!.user).toBe(QUESTION);
    expect(sent[0]!.system.length).toBeGreaterThan(0);
    expect(sent[0]!.system).not.toContain('zqxalpha');
    expect(sent[1]!.body.max_tokens).toBe(ANSWER_TOKENS);
    expect(sent[1]!.user).toContain(FERN);
    expect(sent[1]!.user).toContain(FICUS);
    expect(sent[1]!.user.endsWith(`Question: ${QUESTION}`)).toBe(true);

    const data = reply.body;
    expect(data.answer).toBe('zqxanswer You repotted 2 plants.');
    expect(data.computation).toBe('1 + 1 = 2');
    expect(data.decomposition).toEqual({ planCalled: true, needed: true, queries: SUB_QUERIES });
    expect(data.notes.map((note: { value?: string }) => note.value).sort()).toEqual(['fern', 'ficus']);
    expect(data.usage).toEqual({ calls: 2, inputTokens: 340, outputTokens: 62 });
    expect(data.abstained).toBe(false);
  });

  it('without the field: no plan call, one answer call', async () => {
    const { reply, sent } = await ask(boundToA, { question: QUESTION });
    expect(reply.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.max_tokens).toBe(ANSWER_TOKENS);
    expect(reply.body.decomposition).toEqual({ planCalled: false, needed: false, queries: [] });
    expect(reply.body.computation).toBe('1 + 1 = 2');
    expect(reply.body.usage.calls).toBe(1);
  });

  it('off: no plan call; auto: a plan call only for a question with a cue', async () => {
    const off = await ask(boundToA, { question: QUESTION, decompose: 'off' });
    expect(off.reply.status).toBe(200);
    expect(off.sent.map((request) => request.body.max_tokens)).toEqual([ANSWER_TOKENS]);

    const cue = await ask(boundToA, { question: QUESTION, decompose: 'auto' });
    expect(cue.reply.status).toBe(200);
    expect(cue.sent.map((request) => request.body.max_tokens)).toEqual([PLAN_TOKENS, ANSWER_TOKENS]);
    expect(cue.reply.body.decomposition.planCalled).toBe(true);

    const noCue = await ask(boundToA, { question: PLAIN_QUESTION, decompose: 'auto' });
    expect(noCue.reply.status).toBe(200);
    expect(noCue.sent.map((request) => request.body.max_tokens)).toEqual([ANSWER_TOKENS]);
    expect(noCue.reply.body.decomposition).toEqual({ planCalled: false, needed: false, queries: [] });
  });

  it('answers 400 for an unknown value of decompose, and makes no model call', async () => {
    for (const decompose of ['sometimes', 'ALWAYS', true, 1, null]) {
      const { reply, sent } = await ask(boundToA, { question: QUESTION, decompose });
      expect(reply.status, `decompose ${JSON.stringify(decompose)}`).toBe(400);
      expect(sent).toHaveLength(0);
    }
    // A field that the body does not know is refused as well: there is no `queries` field.
    const extra = await ask(boundToA, { question: QUESTION, queries: ['one more query'] });
    expect(extra.reply.status).toBe(400);
    expect(extra.sent).toHaveLength(0);
  });

  it('a token bound to namespace A gets no memory of B, whatever the plan returns and whatever namespace is named', async () => {
    for (const body of [
      { question: QUESTION, decompose: 'always', includeResults: true },
      { question: QUESTION, decompose: 'always', includeResults: true, namespace: B },
    ]) {
      const { reply, sent } = await ask(boundToA, body);
      expect(reply.status).toBe(200);
      expect(sent).toHaveLength(2);
      expect(reply.body.decomposition.queries).toEqual(SUB_QUERIES);
      const context = sent[1]!.user;
      expect(context).not.toContain('quasarpalm');
      expect(context).not.toContain('nebulavine');
      expect(context).not.toContain('zqxbeta');
      expect(context).toContain('zqxalpha');
      const results = reply.body.results as Array<{ memory: { id: { namespace: string }; content: string } }>;
      expect(results.length).toBe(2);
      expect(results.every((result) => result.memory.id.namespace === A)).toBe(true);
    }
  });

  it('writes the sub-queries and the question to no log line', async () => {
    const { result, lines } = await captured(() => ask(boundToA, { question: QUESTION, decompose: 'always' }));
    expect(result.reply.status).toBe(200);
    expect(result.reply.body.decomposition.queries).toEqual(SUB_QUERIES);
    expect(lines).not.toContain('zqxsubquerymark');
    expect(lines).not.toContain('quasarpalm');
    expect(lines).not.toContain(QUESTION);
  });

  it('a plan reply that is no JSON changes nothing: one search, the answer as without a plan', async () => {
    const saved = chat.plan;
    chat.plan = 'Search for repotted plants.';
    try {
      const { reply, sent } = await ask(boundToA, { question: QUESTION, decompose: 'always' });
      expect(reply.status).toBe(200);
      expect(sent).toHaveLength(2);
      expect(reply.body.decomposition).toEqual({ planCalled: true, needed: false, queries: [] });
      expect(reply.body.answer).toBe('zqxanswer You repotted 2 plants.');
    } finally {
      chat.plan = saved;
    }
  });

  it('answers 502 for a reply that ended at the output limit, and returns no count from it', async () => {
    chat.finish = 'length';
    try {
      const { reply, sent } = await ask(boundToA, { question: QUESTION });
      expect(reply.status).toBe(502);
      expect(reply.body.error).toBe('answer_failed');
      expect(reply.body.answer).toBeUndefined();
      expect(reply.body.computation).toBeUndefined();
      expect(JSON.stringify(reply.body)).not.toContain('zqxanswer');
      // The call is not repeated.
      expect(sent).toHaveLength(1);
    } finally {
      chat.finish = 'stop';
    }
  });

  it('needs a token with memories:read', async () => {
    const none = await ask(undefined, { question: QUESTION, decompose: 'always' });
    const rest401 = await rest('POST', '/answer', { token: null, body: { question: QUESTION, decompose: 'always' } });
    expect(rest401.status).toBe(401);
    const forbidden = await ask(withoutRead, { question: QUESTION, decompose: 'always' });
    expect(forbidden.reply.status).toBe(403);
    expect(forbidden.sent).toHaveLength(0);
    // The admin token reads the namespace `default`, which holds none of the memories above.
    expect(none.reply.status).toBe(200);
    expect(none.sent[1]!.user).not.toContain('zqxalpha');
    expect(none.sent[1]!.user).not.toContain('zqxbeta');
  });

  it('has no route and no search field beside it: POST /search takes no queries', async () => {
    const search = await rest('POST', '/search', { token: boundToA, body: { queries: [QUESTION, SUB_QUERIES[0]] } });
    expect(search.status).toBe(400);
    const plan = await rest('POST', '/answer/plan', { token: boundToA, body: { question: QUESTION } });
    expect(plan.status).toBe(404);
  });
});
