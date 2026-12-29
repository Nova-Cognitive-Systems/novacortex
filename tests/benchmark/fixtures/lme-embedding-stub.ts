/**
 * Local HTTP stub for an OpenAI-compatible endpoint, for tests that start
 * `scripts/benchmark/longmemeval/run.mjs` as a child process. The child gets
 * `OPENAI_BASE_URL` set to `url`, so no test reaches a network.
 *
 * `POST /embeddings` answers with one vector per input. A vector is derived
 * from SHA-256 hashes of the words of the text, so the same text always gets
 * the same vector and texts that share words are close. `POST
 * /chat/completions` answers with one fixed message, or with what `chat`
 * returns. Every request is counted by its path; every text sent to
 * `/embeddings` is kept in `inputs`.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface EmbeddingStubOptions {
  /** Length of the vectors. Default 32. */
  dimension?: number;
  /** Content of the message that `/chat/completions` returns. Gets the parsed request body. */
  chat?: (body: unknown) => string;
}

export interface EmbeddingStub {
  /** Base URL of the stub, without a trailing slash. Use it as `OPENAI_BASE_URL`. */
  url: string;
  /** Requests per path, for example `counts['/embeddings']`. A path without a request has no key. */
  counts: Record<string, number>;
  /** Every text sent to `/embeddings`, in the order of arrival. */
  inputs: string[];
  stop: () => Promise<void>;
}

const DEFAULT_DIMENSION = 32;

/** The vector the stub returns for one text. */
export function stubVector(text: string, dimension = DEFAULT_DIMENSION): number[] {
  const vector = new Array<number>(dimension).fill(0);
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const parts = words.length > 0 ? words : [text];
  for (const part of parts) {
    const digest = createHash('sha256').update(part).digest();
    const bucket = digest.readUInt16BE(0) % dimension;
    vector[bucket] = (vector[bucket] ?? 0) + ((digest[2] ?? 0) % 2 === 0 ? 1 : -1);
  }
  let norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) {
    vector[0] = 1;
    norm = 1;
  }
  return vector.map((value) => value / norm);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

/** Start the stub on a free port of the loopback interface. */
export async function startEmbeddingStub(options: EmbeddingStubOptions = {}): Promise<EmbeddingStub> {
  const dimension = options.dimension ?? DEFAULT_DIMENSION;
  const counts: Record<string, number> = {};
  const inputs: string[] = [];

  const server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://stub.invalid').pathname.replace(/\/+$/, '') || '/';
      counts[path] = (counts[path] ?? 0) + 1;
      let body: unknown = null;
      try {
        const raw = await readBody(req);
        body = raw ? JSON.parse(raw) : null;
      } catch {
        send(res, 400, { error: { message: 'body is not JSON' } });
        return;
      }
      if (req.method === 'POST' && path === '/embeddings') {
        const given = (body as { input?: unknown } | null)?.input;
        const texts = (Array.isArray(given) ? given : [given]).map((text) => String(text ?? ''));
        inputs.push(...texts);
        send(res, 200, {
          object: 'list',
          model: 'stub-embedding',
          data: texts.map((text, index) => ({ object: 'embedding', index, embedding: stubVector(text, dimension) })),
          usage: { prompt_tokens: 0, total_tokens: 0 },
        });
        return;
      }
      if (req.method === 'POST' && path === '/chat/completions') {
        const content = options.chat ? options.chat(body) : 'Answer: stub';
        send(res, 200, {
          object: 'chat.completion',
          model: 'stub-chat',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        });
        return;
      }
      send(res, 404, { error: { message: 'the stub has no such path' } });
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    counts,
    inputs,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
