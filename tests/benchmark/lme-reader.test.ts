/**
 * Reader output limit and response shape of the LongMemEval harness.
 *
 * The first part calls assistantText and the flag check of run.mjs; nothing is
 * sent. The second part calls the reader and the judge of run.mjs with `fetch`
 * replaced and reads the requests they would send. The third part starts
 * run.mjs as a child process against the synthetic fixture of K.18, always
 * with a flag value that ends the run before it sends anything, or with
 * `--retrieval-only`.
 *
 * The questions, answers and excerpts in this file are written for the test.
 * No test reaches a network.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startEmbeddingStub } from './fixtures/lme-embedding-stub.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const runScript = join(repoRoot, 'scripts/benchmark/longmemeval/run.mjs');
const fixturePath = fileURLToPath(new URL('./fixtures/lme-mini/questions.json', import.meta.url));
const readmePath = join(repoRoot, 'scripts/benchmark/longmemeval/README.md');
const docPath = join(repoRoot, 'docs/benchmarks/longmemeval.md');

const FACT = {
  question: 'Which kettle did I buy for the cabin?',
  question_date: '2031/03/09 (Sun) 10:15',
  answer: 'the copper kettle',
  question_type: 'single-session-user',
};

const CONTEXT = [
  '[1] [2031/03/01 (Sat) 09:00] user: I bought the copper kettle for the cabin.',
  '[2] [2031/03/01 (Sat) 09:00] assistant: Noted, the copper kettle.',
].join('\n');

const HYPOTHESIS = 'You bought the copper kettle.';

interface SentRequest {
  url: string;
  method: string | undefined;
  headers: unknown;
  body: string;
}

interface HarnessModule {
  assistantText: (message: unknown) => string;
  parseReaderMaxTokens: (value: unknown) => number;
  parseProviderZdr: (value: unknown) => 'on' | 'off';
  readAnswer: (
    question: string,
    questionDate: string,
    context: string,
    config?: { reader: string; protocol: string; readerMaxTokens?: number; providerZdr?: string },
  ) => Promise<string>;
  judgeAnswer: (
    question: string,
    goldAnswer: string,
    hypothesis: string,
    isAbstention: boolean,
    questionType: string,
    config?: { judge: string; judgePrompts: string; providerZdr?: string },
  ) => Promise<boolean>;
  validateRunConfig: (config: Record<string, unknown>) => unknown;
  HarnessError: new (message: string) => Error;
}

describe('assistant text of a chat completion message', () => {
  let harness: HarnessModule;

  beforeAll(async () => {
    harness = (await import('../../scripts/benchmark/longmemeval/run.mjs')) as unknown as HarnessModule;
  });

  it('returns a string content unchanged', () => {
    expect(harness.assistantText({ role: 'assistant', content: 'Answer: the copper kettle' })).toBe(
      'Answer: the copper kettle',
    );
  });

  it('joins the text parts of an array content and skips reasoning parts', () => {
    expect(
      harness.assistantText({
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'The cabin notes name a kettle.' },
          { type: 'text', text: 'Evidence: copper kettle.\n' },
          { type: 'output_text', text: 'Answer: the copper kettle' },
        ],
        reasoning: 'The cabin notes name a kettle.',
      }),
    ).toBe('Evidence: copper kettle.\nAnswer: the copper kettle');
  });

  it('does not take reasoning as the answer when content is empty', () => {
    expect(
      harness.assistantText({
        role: 'assistant',
        content: '',
        reasoning: 'I should answer with the copper kettle.',
        reasoning_content: 'I should answer with the copper kettle.',
        reasoning_details: [{ type: 'reasoning.text', text: 'I should answer with the copper kettle.' }],
      }),
    ).toBe('');
    expect(harness.assistantText({ role: 'assistant', content: null, reasoning: 'thinking only' })).toBe('');
  });

  it('returns an empty string for a missing message', () => {
    expect(harness.assistantText(undefined)).toBe('');
    expect(harness.assistantText(null)).toBe('');
  });
});

describe('reader max tokens flag', () => {
  let harness: HarnessModule;

  beforeAll(async () => {
    harness = (await import('../../scripts/benchmark/longmemeval/run.mjs')) as unknown as HarnessModule;
  });

  it('defaults to 700 when the flag is absent, so a K.24 reproduce can pass 700', () => {
    expect(harness.parseReaderMaxTokens(undefined)).toBe(700);
  });

  it('accepts 8000 for the official lane and 700 for the K.24 reproduce', () => {
    expect(harness.parseReaderMaxTokens('8000')).toBe(8000);
    expect(harness.parseReaderMaxTokens('700')).toBe(700);
  });

  it('rejects a missing, zero, negative or non-integer value', () => {
    for (const value of [true, 'true', '0', '-1', '8.5', 'nope', '']) {
      expect(() => harness.parseReaderMaxTokens(value), String(value)).toThrow(harness.HarnessError);
    }
  });
});

describe('provider zdr flag', () => {
  let harness: HarnessModule;

  beforeAll(async () => {
    harness = (await import('../../scripts/benchmark/longmemeval/run.mjs')) as unknown as HarnessModule;
  });

  it('defaults to off when the flag is absent, so a K.24 reproduce stays unchanged', () => {
    expect(harness.parseProviderZdr(undefined)).toBe('off');
    expect(harness.parseProviderZdr('off')).toBe('off');
  });

  it('accepts on for the official lane', () => {
    expect(harness.parseProviderZdr('on')).toBe('on');
  });

  it('rejects a missing or unknown value', () => {
    for (const value of [true, 'true', 'yes', 'zdr', '']) {
      expect(() => harness.parseProviderZdr(value), String(value)).toThrow(harness.HarnessError);
    }
  });
});

describe('requests of the reader and the judge, with fetch replaced', () => {
  const ENV = {
    OPENAI_BASE_URL: 'http://reader.invalid/v1',
    OPENAI_API_KEY: 'reader-key',
    JUDGE_BASE_URL: 'http://judge.invalid/v1',
    JUDGE_API_KEY: 'judge-key',
  };
  const before: Record<string, string | undefined> = {};
  const sent: SentRequest[] = [];
  let reply: unknown = 'Answer: stub';
  let harness: HarnessModule;

  beforeAll(async () => {
    for (const [name, value] of Object.entries(ENV)) {
      before[name] = process.env[name];
      process.env[name] = value;
    }
    vi.stubGlobal('fetch', async (url: unknown, init?: { method?: string; headers?: unknown; body?: unknown }) => {
      sent.push({ url: String(url), method: init?.method, headers: init?.headers, body: String(init?.body) });
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    harness = (await import('../../scripts/benchmark/longmemeval/run.mjs')) as unknown as HarnessModule;
  });

  afterEach(() => {
    sent.length = 0;
    reply = 'Answer: stub';
    vi.stubGlobal('fetch', async (url: unknown, init?: { method?: string; headers?: unknown; body?: unknown }) => {
      sent.push({ url: String(url), method: init?.method, headers: init?.headers, body: String(init?.body) });
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('sends max_tokens 700 when the reader config omits the limit', async () => {
    reply = 'Answer: the copper kettle';
    await harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, { reader: 'reader-model', protocol: 'v1' });
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!.body).max_tokens).toBe(700);
  });

  it('sends the configured reader max tokens and leaves the judge at 4', async () => {
    reply = 'Answer: the copper kettle';
    await harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, {
      reader: 'anthropic/claude-sonnet-5.6',
      protocol: 'v2',
      readerMaxTokens: 8000,
    });
    reply = 'yes';
    await harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, FACT.question_type, {
      judge: 'anthropic/claude-sonnet-4.5',
      judgePrompts: 'official',
    });
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[0]!.body)).toMatchObject({
      model: 'anthropic/claude-sonnet-5.6',
      temperature: 0,
      max_tokens: 8000,
    });
    expect(JSON.parse(sent[1]!.body)).toMatchObject({
      model: 'anthropic/claude-sonnet-4.5',
      temperature: 0,
      max_tokens: 4,
    });
    expect(JSON.parse(sent[1]!.body).max_tokens).not.toBe(8000);
    expect(JSON.parse(sent[0]!.body).provider).toBeUndefined();
    expect(JSON.parse(sent[1]!.body).provider).toBeUndefined();
  });

  it('puts provider.zdr true on the reader and the judge when provider zdr is on', async () => {
    reply = 'Answer: the copper kettle';
    await harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, {
      reader: 'anthropic/claude-sonnet-5.6',
      protocol: 'v2',
      readerMaxTokens: 8000,
      providerZdr: 'on',
    });
    reply = 'yes';
    await harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, FACT.question_type, {
      judge: 'anthropic/claude-sonnet-4.5',
      judgePrompts: 'official',
      providerZdr: 'on',
    });
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[0]!.body).provider).toEqual({ zdr: true });
    expect(JSON.parse(sent[1]!.body).provider).toEqual({ zdr: true });
    expect(JSON.parse(sent[1]!.body).max_tokens).toBe(4);
  });

  function stubChat(status: number, body: unknown): void {
    vi.stubGlobal('fetch', async (url: unknown, init?: { method?: string; headers?: unknown; body?: unknown }) => {
      sent.push({ url: String(url), method: init?.method, headers: init?.headers, body: String(init?.body) });
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    });
  }

  it('fails the reader call when OpenRouter rejects a ZDR request', async () => {
    stubChat(404, { error: { message: 'No endpoints found matching your data policy', code: 404 } });
    await expect(
      harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, {
        reader: 'anthropic/claude-sonnet-5.6',
        protocol: 'v2',
        readerMaxTokens: 8000,
        providerZdr: 'on',
      }),
    ).rejects.toThrow(/status 404/);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!.body).provider).toEqual({ zdr: true });
  });

  it('fails the judge call when OpenRouter rejects a ZDR request', async () => {
    stubChat(404, { error: { message: 'No endpoints found matching your data policy', code: 404 } });
    await expect(
      harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, FACT.question_type, {
        judge: 'anthropic/claude-sonnet-4.5',
        judgePrompts: 'official',
        providerZdr: 'on',
      }),
    ).rejects.toThrow(/status 404/);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!.body).provider).toEqual({ zdr: true });
  });

  it('fails the reader call when the reply stops at the output limit', async () => {
    stubChat(200, {
      choices: [
        {
          finish_reason: 'length',
          message: { role: 'assistant', content: 'Evidence: copper\nAnswer: the cop' },
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 8000 },
    });
    await expect(
      harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, {
        reader: 'anthropic/claude-sonnet-5.6',
        protocol: 'v2',
        readerMaxTokens: 8000,
      }),
    ).rejects.toThrow(/output limit/);
  });

  it('fails the judge call when the reply stops at the output limit', async () => {
    stubChat(200, {
      choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'ye' } }],
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    });
    await expect(
      harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, FACT.question_type, {
        judge: 'anthropic/claude-sonnet-4.5',
        judgePrompts: 'official',
      }),
    ).rejects.toThrow(/output limit/);
  });

  const READER = {
    reader: 'anthropic/claude-sonnet-5.6',
    protocol: 'v2',
    readerMaxTokens: 8000,
  };
  const JUDGE = {
    judge: 'anthropic/claude-sonnet-4.5',
    judgePrompts: 'official',
  };

  it('fails the reader call when HTTP 200 carries an error beside choices', async () => {
    stubChat(200, {
      error: { message: 'Provider returned error', code: 502 },
      choices: [
        {
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'Evidence: copper\nAnswer: the copper kettle' },
        },
      ],
    });
    await expect(harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, READER)).rejects.toThrow(/error/);
  });

  it('fails the judge call when HTTP 200 carries an error beside a yes choice', async () => {
    stubChat(200, {
      error: { message: 'Provider returned error', code: 502 },
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'yes' } }],
    });
    await expect(
      harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, FACT.question_type, JUDGE),
    ).rejects.toThrow(/error/);
  });

  it('fails the reader call when the first choice carries an error beside an answer', async () => {
    stubChat(200, {
      choices: [
        {
          error: { message: 'generation failed' },
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'Evidence: copper\nAnswer: the copper kettle' },
        },
      ],
    });
    await expect(harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, READER)).rejects.toThrow(/error/);
  });

  it('fails the judge call when the first choice carries an error beside yes', async () => {
    stubChat(200, {
      choices: [
        {
          error: { message: 'generation failed' },
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'yes' },
        },
      ],
    });
    await expect(
      harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, FACT.question_type, JUDGE),
    ).rejects.toThrow(/error/);
  });

  it('fails the reader call when finish_reason is error beside partial content', async () => {
    stubChat(200, {
      choices: [
        {
          finish_reason: 'error',
          message: { role: 'assistant', content: 'Evidence: copper\nAnswer: the cop' },
        },
      ],
    });
    await expect(harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, READER)).rejects.toThrow(/error/);
  });

  it('fails the judge call when finish_reason is error beside yes', async () => {
    stubChat(200, {
      choices: [{ finish_reason: 'error', message: { role: 'assistant', content: 'yes' } }],
    });
    await expect(
      harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, FACT.question_type, JUDGE),
    ).rejects.toThrow(/error/);
  });

  it('fails the reader call when HTTP 200 carries an error and an empty choices array', async () => {
    stubChat(200, { error: { message: 'Provider returned error', code: 502 }, choices: [] });
    await expect(harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, READER)).rejects.toThrow(/error/);
  });

  it('fails the judge call when HTTP 200 carries an error and an empty choices array', async () => {
    stubChat(200, { error: { message: 'Provider returned error', code: 502 }, choices: [] });
    await expect(
      harness.judgeAnswer(FACT.question, FACT.answer, HYPOTHESIS, false, FACT.question_type, JUDGE),
    ).rejects.toThrow(/error/);
  });

  it('fails the reader call after the retry budget of HTTP 429 is exhausted', async () => {
    stubChat(429, { error: { message: 'rate limited', code: 429 } });
    await expect(
      harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, {
        reader: 'anthropic/claude-sonnet-5.6',
        protocol: 'v2',
        readerMaxTokens: 8000,
      }),
    ).rejects.toThrow(/status 429/);
    expect(sent).toHaveLength(4);
  }, 30_000);

  it('reads an array content of a reasoning reader and returns the Answer line', async () => {
    reply = [
      { type: 'reasoning', text: 'The excerpts name the copper kettle.' },
      { type: 'text', text: 'Evidence: "I bought the copper kettle"\nAnswer: the copper kettle' },
    ];
    const answer = await harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, {
      reader: 'anthropic/claude-sonnet-5.6',
      protocol: 'v2',
      readerMaxTokens: 8000,
    });
    expect(answer).toBe('the copper kettle');
  });

  it('returns an empty answer when content is empty even if reasoning is present', async () => {
    reply = '';
    vi.stubGlobal('fetch', async (url: unknown, init?: { method?: string; headers?: unknown; body?: unknown }) => {
      sent.push({ url: String(url), method: init?.method, headers: init?.headers, body: String(init?.body) });
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                reasoning: 'The excerpts name the copper kettle. Answer: the copper kettle',
              },
            },
          ],
          usage: { prompt_tokens: 3, completion_tokens: 2 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const answer = await harness.readAnswer(FACT.question, FACT.question_date, CONTEXT, {
      reader: 'anthropic/claude-sonnet-5.6',
      protocol: 'v2',
      readerMaxTokens: 8000,
    });
    expect(answer).toBe('');
  });
});

describe('run.mjs --reader-max-tokens, retrieval-only child process', () => {
  const tempDirs: string[] = [];

  afterAll(() => {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function runHarness(args: string[], env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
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

  it('ends with exit 20 for a bad --reader-max-tokens and writes no output file', async () => {
    const stub = await startEmbeddingStub();
    try {
      const dir = tempDir('lme-reader-bad-');
      const out = join(dir, 'out.json');
      const proc = await runHarness(
        [
          '--data',
          fixturePath,
          '--data-dir',
          join(dir, 'store'),
          '--mode',
          'substrate',
          '--embedding',
          'env',
          '--retrieval-only',
          '--reader-max-tokens',
          '0',
          '--out',
          out,
        ],
        { OPENAI_BASE_URL: stub.url, OPENAI_API_KEY: 'stub-key' },
      );
      expect(proc.code).toBe(20);
      expect(proc.stderr).toContain('harness error');
      expect(existsSync(out)).toBe(false);
    } finally {
      await stub.stop();
    }
  });

  it('records readerMaxTokens 8000 in the public configuration of a retrieval-only run', async () => {
    const stub = await startEmbeddingStub();
    try {
      const dir = tempDir('lme-reader-ok-');
      const out = join(dir, 'out.json');
      const proc = await runHarness(
        [
          '--data',
          fixturePath,
          '--data-dir',
          join(dir, 'store'),
          '--mode',
          'substrate',
          '--embedding',
          'env',
          '--retrieval-only',
          '--reader-max-tokens',
          '8000',
          '--out',
          out,
        ],
        { OPENAI_BASE_URL: stub.url, OPENAI_API_KEY: 'stub-key' },
      );
      expect(proc.code, proc.stderr).toBe(0);
      const file = JSON.parse(readFileSync(out, 'utf8')) as {
        summary: { errors?: number; config: { readerMaxTokens?: number } };
      };
      expect(file.summary.config.readerMaxTokens).toBe(8000);
      expect(file.summary.errors).toBe(0);
      expect(proc.stdout).toMatch(/errors:\s*0/);
    } finally {
      await stub.stop();
    }
  }, 60_000);

  it('ends with exit 20 for a bad --provider-zdr and writes no output file', async () => {
    const stub = await startEmbeddingStub();
    try {
      const dir = tempDir('lme-zdr-bad-');
      const out = join(dir, 'out.json');
      const proc = await runHarness(
        [
          '--data',
          fixturePath,
          '--data-dir',
          join(dir, 'store'),
          '--mode',
          'substrate',
          '--embedding',
          'env',
          '--retrieval-only',
          '--provider-zdr',
          'maybe',
          '--out',
          out,
        ],
        { OPENAI_BASE_URL: stub.url, OPENAI_API_KEY: 'stub-key' },
      );
      expect(proc.code).toBe(20);
      expect(proc.stderr).toContain('harness error');
      expect(existsSync(out)).toBe(false);
    } finally {
      await stub.stop();
    }
  });

  it('records providerZdr on in the public configuration of a retrieval-only run', async () => {
    const stub = await startEmbeddingStub();
    try {
      const dir = tempDir('lme-zdr-ok-');
      const out = join(dir, 'out.json');
      const proc = await runHarness(
        [
          '--data',
          fixturePath,
          '--data-dir',
          join(dir, 'store'),
          '--mode',
          'substrate',
          '--embedding',
          'env',
          '--retrieval-only',
          '--provider-zdr',
          'on',
          '--out',
          out,
        ],
        { OPENAI_BASE_URL: stub.url, OPENAI_API_KEY: 'stub-key' },
      );
      expect(proc.code, proc.stderr).toBe(0);
      const file = JSON.parse(readFileSync(out, 'utf8')) as { summary: { config: { providerZdr?: string } } };
      expect(file.summary.config.providerZdr).toBe('on');
    } finally {
      await stub.stop();
    }
  }, 60_000);
});

describe('official lane and K.24 reproduce documentation', () => {
  it('names the official reader, the 8000 limit, the K.24 flags and the 155-set scores', () => {
    const readme = readFileSync(readmePath, 'utf8');
    const doc = readFileSync(docPath, 'utf8');
    const readmeHead = readme.slice(0, readme.indexOf('## Lane configuration (K.24)'));
    const docTail = doc.slice(doc.indexOf('<!-- K24_LANE_END -->'));
    for (const text of [readmeHead, docTail]) {
      expect(text).toContain('anthropic/claude-sonnet-5.6');
      expect(text).toContain('--reader-max-tokens 8000');
      expect(text).toContain('--provider-zdr on');
      expect(text).toContain('--reader anthropic/claude-sonnet-4.5');
      expect(text).toContain('--reader-max-tokens 700');
      expect(text).toContain('124/155');
      expect(text).toContain('85/155');
      expect(text).toContain('2,743,618');
      expect(text).toContain('89,757');
      expect(text).toContain('28,240');
      expect(text).toContain('620');
      expect(text).not.toContain('not scored');
      expect(text).toContain('summary.accuracy');
      expect(text).toContain('summary.errors');
      expect(text).toContain('errors count as misses');
    }
  });
});
