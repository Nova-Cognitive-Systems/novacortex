/**
 * EmbeddingService — single source of truth for turning text into vectors.
 *
 * Previously the only embedding code lived in the API's background processor and
 * only ever embedded STORED memories. Nothing embedded a search *query*, so the
 * vector index was unreachable through the first-party interfaces (REST / MCP /
 * CLI all fell back to substring matching). This service is shared by the API,
 * the MCP server and the processor so that both sides of search — indexing AND
 * querying — use the exact same model and dimensions.
 */

import { LOCAL_MODEL_ID, embedLocal, probeLocal, redactSecrets, type LocalEmbedOptions } from './embedding-local.js';

export interface EmbeddingServiceConfig {
  /** OpenAI (or compatible) API key. Defaults to process.env.OPENAI_API_KEY. */
  apiKey?: string;
  /** Embedding model. Defaults to process.env.EMBEDDING_MODEL or text-embedding-3-small. */
  model?: string;
  /** API base URL (OpenAI-compatible). Defaults to https://api.openai.com/v1. */
  baseUrl?: string;
  /** Max characters of input per item sent to the model. */
  maxInputChars?: number;
  /** `openai-compatible` stays the default and stays disabled without a key. */
  provider?: 'local-onnx' | 'openai-compatible';
  /** Directory of a local ONNX model. Tests pass the tiny fixture here. */
  modelDir?: string;
  /** Data directory used when a production process downloads the pinned model. */
  dataDir?: string;
  /**
   * When false, OPENAI_API_KEY, EMBEDDING_MODEL and OPENAI_BASE_URL are ignored.
   * The shell sets this so a custom EMBEDDING_URL never receives the legacy key.
   * The library default stays true, which is what the ported tests cover.
   */
  useEnvFallback?: boolean;
  /** Test-only switch for the tiny fixture. Production callers omit it. */
  allowFixture?: boolean;
  /** When true and the pinned model is missing, download it into dataDir. */
  downloadIfMissing?: boolean;
  downloadTimeoutMs?: number;
  log?: (line: string) => void;
}

function remoteFailure(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : '';
  if (name === 'AbortError' || name === 'TimeoutError') return 'timeout';
  if (/credentials|invalid header|ByteString|header value/i.test(message)) return 'configuration';
  if (/fetch failed|network|ECONNREFUSED|ENOTFOUND/i.test(message)) return 'network';
  return 'runtime';
}

const DEFAULT_MODEL = 'text-embedding-3-small';
const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MAX_INPUT_CHARS = 8000;

export class EmbeddingService {
  private readonly provider: 'local-onnx' | 'openai-compatible';
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly maxInputChars: number;
  private readonly modelDir: string | undefined;
  private readonly dataDir: string | undefined;
  private readonly allowFixture: boolean;
  private readonly downloadIfMissing: boolean;
  private readonly downloadTimeoutMs: number | undefined;
  private readonly log: ((line: string) => void) | undefined;
  // Small LRU cache for single-text embeddings (search queries repeat often).
  private readonly cache = new Map<string, number[]>();
  private readonly cacheMax = 500;

  constructor(config: EmbeddingServiceConfig = {}) {
    // Use || (not ??) so an EMPTY-STRING env var — e.g. compose's
    // `OPENAI_BASE_URL=${OPENAI_BASE_URL:-}` — falls back to the default instead
    // of producing an invalid URL like "/embeddings".
    const useEnv = config.useEnvFallback !== false;
    this.provider = config.provider ?? 'openai-compatible';
    this.apiKey = config.apiKey || (useEnv ? process.env['OPENAI_API_KEY'] : undefined) || undefined;
    const fallback = this.provider === 'local-onnx' ? LOCAL_MODEL_ID : DEFAULT_MODEL;
    this.model = config.model || (useEnv ? process.env['EMBEDDING_MODEL'] : undefined) || fallback;
    this.baseUrl = (config.baseUrl || (useEnv ? process.env['OPENAI_BASE_URL'] : undefined) || DEFAULT_BASE_URL)
      .replace(/\/+$/, '');
    this.maxInputChars = config.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS;
    this.modelDir = config.modelDir;
    this.dataDir = config.dataDir;
    this.allowFixture = config.allowFixture === true;
    this.downloadIfMissing = config.downloadIfMissing === true;
    this.downloadTimeoutMs = config.downloadTimeoutMs;
    this.log = config.log;
  }

  /** True when an API key is configured, or when the local ONNX provider is selected. */
  isEnabled(): boolean {
    if (this.provider === 'local-onnx') return true;
    return !!this.apiKey;
  }

  /** The model identifier in use (useful for logging / diagnostics). */
  getModel(): string {
    return this.model;
  }

  /**
   * Probe the embedding endpoint with a tiny request and report the actual
   * vector dimension it produces. Used at startup to detect a mismatch between
   * the model's output and the configured vector size BEFORE garbage
   * vectors get stored (a wrong dimension makes every upsert fail silently in
   * the background). Distinguishes "disabled" (no key), "unreachable" (endpoint
   * down / model still loading) and "ok".
   */
  async probe(): Promise<
    | { status: 'disabled' }
    | { status: 'unreachable'; error: string }
    | { status: 'ok'; dimension: number }
  > {
    if (this.provider === 'local-onnx') return probeLocal(this.localOptions());
    if (!this.apiKey) return { status: 'disabled' };
    try {
      const response = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model: this.model, input: ['dimension probe'] }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        return { status: 'unreachable', error: `embedding endpoint returned ${response.status}` };
      }
      const data = (await response.json()) as { data?: { embedding: number[] }[] };
      const vec = data.data?.[0]?.embedding;
      if (!vec || vec.length === 0) {
        return { status: 'unreachable', error: 'embedding endpoint returned no vector' };
      }
      return { status: 'ok', dimension: vec.length };
    } catch (e) {
      return { status: 'unreachable', error: remoteFailure(e) };
    }
  }

  /**
   * Embed a single text. Returns null if embeddings are disabled (no key) or the
   * request fails — callers should treat null as "fall back to text search".
   */
  async embed(text: string, kind?: 'query' | 'passage'): Promise<number[] | null>;
  async embed(texts: string[], kind: 'query' | 'passage'): Promise<(number[] | null)[]>;
  async embed(
    textOrTexts: string | string[],
    kind: 'query' | 'passage' = 'passage',
  ): Promise<number[] | null | (number[] | null)[]> {
    if (Array.isArray(textOrTexts)) {
      if (this.provider === 'local-onnx') {
        try {
          return await embedLocal(textOrTexts, kind, this.localOptions());
        } catch (error) {
          console.error(`[EmbeddingService] embed error: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
          return textOrTexts.map(() => null);
        }
      }
      return this.embedBatch(textOrTexts);
    }
    if (this.provider === 'local-onnx') {
      try {
        const [vec] = await embedLocal([textOrTexts], kind, this.localOptions());
        return vec && vec.length > 0 ? vec : null;
      } catch (error) {
        console.error(`[EmbeddingService] embed error: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
        return null;
      }
    }
    const text = textOrTexts;
    if (!this.apiKey) return null;
    const cacheKey = `${this.model}:${text.slice(0, this.maxInputChars)}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.length > 0) {
      // Refresh LRU recency.
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return cached;
    }
    const [vec] = await this.embedBatch([text]);
    // Treat an empty vector as failure: never cache it (would poison the LRU and
    // would be fed to the vector index as an invalid query vector).
    if (vec && vec.length > 0) {
      this.cache.set(cacheKey, vec);
      if (this.cache.size > this.cacheMax) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      return vec;
    }
    return null;
  }

  private localOptions(): LocalEmbedOptions {
    return {
      modelDir: this.modelDir,
      dataDir: this.dataDir,
      modelId: this.model,
      allowFixture: this.allowFixture,
      downloadIfMissing: this.downloadIfMissing,
      maxInputChars: this.maxInputChars,
      downloadTimeoutMs: this.downloadTimeoutMs,
      log: this.log,
    };
  }

  /**
   * Embed a batch of texts in one request. Returns one vector per input (or null
   * for the whole batch on failure / when disabled). Empty input → empty array.
   */
  async embedBatch(texts: string[]): Promise<(number[] | null)[]> {
    if (this.provider === 'local-onnx') {
      if (texts.length === 0) return [];
      try {
        return await embedLocal(texts, 'passage', this.localOptions());
      } catch (e) {
        console.error(`[EmbeddingService] embed error: ${remoteFailure(e)}`);
        return texts.map(() => null);
      }
    }
    if (!this.apiKey) return texts.map(() => null);
    if (texts.length === 0) return [];

    const input = texts.map((t) => t.slice(0, this.maxInputChars));

    try {
      const response = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model: this.model, input }),
      });

      if (!response.ok) {
        console.error(`[EmbeddingService] OpenAI returned ${response.status}`);
        return texts.map(() => null);
      }

      const data = (await response.json()) as {
        data?: { embedding: number[]; index: number }[];
      };
      const rows = data.data ?? [];
      // Map back by index to preserve order regardless of API ordering.
      const out: (number[] | null)[] = texts.map(() => null);
      for (const row of rows) {
        if (typeof row.index === 'number' && row.embedding) {
          out[row.index] = row.embedding;
        }
      }
      return out;
    } catch (e) {
      console.error(`[EmbeddingService] embed error: ${remoteFailure(e)}`);
      return texts.map(() => null);
    }
  }
}
