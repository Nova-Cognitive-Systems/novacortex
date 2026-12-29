import { z } from 'zod';
import { resolveLocalRerankModel, type LLMServiceConfig, type RerankSelection } from '@novacortex/core';
import { DEFAULT_TTL_MS, type SessionClock, type SessionStoreOptions } from './sessions/session-store.js';

export const DEFAULT_LLM_BASE_URL = 'https://api.openai.com/v1';

const ADMIN_TOKEN_PATTERN = /^nc_pat_[A-Za-z0-9_-]{16,}$/;
const logLevel = z.enum(['debug', 'info', 'warn', 'error']);

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isHttpOrigin(value: string): boolean {
  if (!isHttpUrl(value)) return false;
  const url = new URL(value);
  return url.username === ''
    && url.password === ''
    && url.search === ''
    && url.hash === ''
    && (url.pathname === '/' || url.pathname === '');
}

const httpUrl = z.string().refine(isHttpUrl, 'must be an http or https URL');
const optionalHttpUrl = z.string().refine(
  (value) => value === '' || isHttpUrl(value),
  'must be an http or https URL',
);

const corsOrigins = z.string().default('').transform((value, ctx) => {
  const parts = value.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
  if (parts.some((part) => !isHttpOrigin(part))) {
    ctx.addIssue({
      code: 'custom',
      message: 'CORS_ORIGINS entries must be http or https origins',
    });
    return z.NEVER;
  }
  return parts;
});

const decimalPort = z.string()
  .regex(/^[0-9]+$/, 'NOVACORTEX_PORT must be a decimal integer')
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(65535));

/**
 * Core variables are the skeleton settings. A later ticket adds a feature
 * variable here, in the feature table of configuration.md, and the config test
 * reads both tables.
 */
export const configSchema = z.object({
  NOVACORTEX_DATA_DIR: z.string().min(1).default('/data'),
  NOVACORTEX_PORT: decimalPort.prefault('3001'),
  NOVACORTEX_PUBLIC_URL: optionalHttpUrl.default(''),
  NOVACORTEX_ADMIN_TOKEN: z.string().min(1).optional(),
  EMBEDDING_MODEL: z.string().min(1).default('builtin:local'),
  EMBEDDING_URL: httpUrl.optional(),
  NODE_ENV: z.string().min(1).optional(),
  EMBEDDING_API_KEY: z.string().min(1).optional(),
  LLM_BASE_URL: httpUrl.optional(),
  LLM_API_KEY: z.string().min(1).optional(),
  LLM_MODEL: z.string().min(1).optional(),
  CORS_ORIGINS: corsOrigins,
  LOG_LEVEL: logLevel.default('info'),
  LICENSE_KEY: z.string().min(1).optional(),
  // Reranker of the text search. Without RERANK_PROVIDER, parseConfig sets
  // `http` when RERANK_URL is set and `off` otherwise.
  RERANK_PROVIDER: z.enum(['off', 'http', 'local']).optional(),
  RERANK_URL: httpUrl.optional(),
  RERANK_MODEL: z.string().min(1).optional(),
  RERANK_API_KEY: z.string().min(1).optional(),
  // Feature opt-out. Not a core variable. Only the exact value "1" changes startup.
  NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: z.string().min(1).optional(),
  NOVACORTEX_RUN_PROCESSOR: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  NOVACORTEX_SERVE_WEB: z.enum(['0', '1']).default('0').transform((value) => value === '1'),
  NOVACORTEX_WEB_DIR: z.string().min(1).optional(),
  NOVACORTEX_WEB_DEV: z.enum(['0', '1']).default('0').transform((value) => value === '1'),
  NOVACORTEX_SESSION_TTL_MS: z
    .string()
    .regex(/^[0-9]+$/, 'NOVACORTEX_SESSION_TTL_MS must be a positive integer')
    .default(String(DEFAULT_TTL_MS))
    .transform((value) => Number(value))
    .pipe(z.number().int().positive()),
  NOVACORTEX_SESSION_NOW_MS: z
    .string()
    .regex(/^[0-9]+$/, 'NOVACORTEX_SESSION_NOW_MS must be a positive integer')
    .optional()
    .transform((value) => (value === undefined ? undefined : Number(value))),
  NOVACORTEX_SESSION_MAX_ACTIVE: z
    .string()
    .regex(/^[1-9][0-9]*$/, 'NOVACORTEX_SESSION_MAX_ACTIVE must be a positive integer')
    .optional()
    .transform((value) => (value === undefined ? undefined : Number(value))),
}).strict();

export type ShellConfig = z.infer<typeof configSchema>;

export function sessionStoreOptions(config: ShellConfig): SessionStoreOptions {
  const clock: SessionClock = config.NODE_ENV === 'test'
    ? {
      now: () => {
        const raw = process.env.NOVACORTEX_SESSION_NOW_MS
          ?? (config.NOVACORTEX_SESSION_NOW_MS !== undefined ? String(config.NOVACORTEX_SESSION_NOW_MS) : undefined);
        return raw ? new Date(Number(raw)) : new Date();
      },
    }
    : { now: () => new Date() };
  return {
    ttlMs: config.NOVACORTEX_SESSION_TTL_MS,
    clock,
    ...(config.NOVACORTEX_SESSION_MAX_ACTIVE !== undefined
      ? { maxActivePerNamespace: config.NOVACORTEX_SESSION_MAX_ACTIVE }
      : {}),
  };
}

/** LLM config for shell: validated fields only; never reads raw process.env. */
export function buildLlmServiceConfig(config: ShellConfig): LLMServiceConfig {
  const baseUrl = config.LLM_BASE_URL ?? DEFAULT_LLM_BASE_URL;
  if (!config.LLM_MODEL || !config.LLM_API_KEY) {
    return { baseUrl, useEnvFallback: false };
  }
  return {
    apiKey: config.LLM_API_KEY,
    model: config.LLM_MODEL,
    baseUrl,
    useEnvFallback: false,
  };
}

/**
 * Reranker of the memory service, from the validated fields only. `off`
 * keeps the core from reading the rerank variables of the process environment.
 */
export function buildRerankConfig(config: ShellConfig): RerankSelection {
  const provider = config.RERANK_PROVIDER ?? (config.RERANK_URL ? 'http' : 'off');
  if (provider === 'http') {
    return {
      provider: 'http',
      url: config.RERANK_URL,
      ...(config.RERANK_MODEL ? { model: config.RERANK_MODEL } : {}),
      ...(config.RERANK_API_KEY ? { apiKey: config.RERANK_API_KEY } : {}),
    };
  }
  if (provider === 'local') {
    return {
      provider: 'local',
      dataDir: config.NOVACORTEX_DATA_DIR,
      ...(config.RERANK_MODEL ? { model: config.RERANK_MODEL } : {}),
    };
  }
  return { provider: 'off' };
}

const LEGACY_RULES: ReadonlyArray<{ test: (name: string) => boolean; line: (name: string) => string }> = [
  {
    test: (name) => name === 'REDIS_URL',
    line: (name) => `legacy variable ${name} is ignored; use NOVACORTEX_DATA_DIR`,
  },
  {
    test: (name) => name.startsWith('SURREALDB_'),
    line: (name) => `legacy variable ${name} is ignored; use NOVACORTEX_DATA_DIR`,
  },
  {
    test: (name) => name.startsWith('QDRANT_'),
    line: (name) => `legacy variable ${name} is ignored; use NOVACORTEX_DATA_DIR`,
  },
  {
    test: (name) => name === 'OPENAI_API_KEY',
    line: (name) => `legacy variable ${name} is ignored; use EMBEDDING_API_KEY or LLM_API_KEY`,
  },
  {
    test: (name) => name === 'OPENAI_BASE_URL',
    line: (name) => `legacy variable ${name} is ignored; use EMBEDDING_URL or LLM_BASE_URL`,
  },
  {
    test: (name) => name.startsWith('OPENAI_'),
    line: (name) => `legacy variable ${name} is ignored; no single replacement variable`,
  },
  {
    test: (name) => name === 'PROCESSOR_ENABLED' || name.startsWith('PROCESSOR_'),
    line: (name) => `legacy variable ${name} is ignored; tune the processor via /processor or NOVACORTEX_RUN_PROCESSOR`,
  },
];

function assertNoCredentials(value: string | undefined, name: string): void {
  if (!value) return;
  assertHeaderSecret(value, name);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new Error(`${name} must not include credentials`);
  }
}

function assertHeaderSecret(value: string | undefined, name: string): void {
  if (value === undefined) return;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || code > 0xff) {
      throw new Error(`${name} is not valid`);
    }
  }
}

function legacyWarnings(env: Record<string, string | undefined>): string[] {
  const warnings: string[] = [];
  for (const name of Object.keys(env)) {
    const value = env[name];
    if (value === undefined || value === '') continue;
    const rule = LEGACY_RULES.find((candidate) => candidate.test(name));
    if (!rule) continue;
    warnings.push(rule.line(name));
  }
  return warnings;
}

export function parseConfig(env: Record<string, string | undefined>): { config: ShellConfig; warnings: string[] } {
  const picked: Record<string, string> = {};
  for (const key of Object.keys(configSchema.shape)) {
    const value = env[key];
    if (typeof value === 'string' && value !== '') picked[key] = value;
  }
  const parsed = configSchema.parse(picked);
  const config: ShellConfig = {
    ...parsed,
    RERANK_PROVIDER: parsed.RERANK_PROVIDER ?? (parsed.RERANK_URL ? 'http' : 'off'),
  };
  if (config.NOVACORTEX_SESSION_NOW_MS !== undefined && config.NODE_ENV !== 'test') {
    throw new Error('NOVACORTEX_SESSION_NOW_MS is allowed only when NODE_ENV is test');
  }
  if (config.NOVACORTEX_WEB_DEV && config.NODE_ENV === 'production') {
    throw new Error('NOVACORTEX_WEB_DEV is not allowed when NODE_ENV is production');
  }
  assertNoCredentials(config.EMBEDDING_URL, 'EMBEDDING_URL');
  assertHeaderSecret(config.EMBEDDING_API_KEY, 'EMBEDDING_API_KEY');
  assertHeaderSecret(config.LLM_API_KEY, 'LLM_API_KEY');
  assertNoCredentials(config.RERANK_URL, 'RERANK_URL');
  assertHeaderSecret(config.RERANK_API_KEY, 'RERANK_API_KEY');
  if (config.RERANK_PROVIDER === 'http' && !config.RERANK_URL) {
    throw new Error('RERANK_PROVIDER is http but RERANK_URL is not set');
  }
  if (config.RERANK_PROVIDER === 'local' && !resolveLocalRerankModel(config.RERANK_MODEL)) {
    throw new Error('RERANK_MODEL is not a model of the local rerank provider');
  }
  if (config.NOVACORTEX_ADMIN_TOKEN && !ADMIN_TOKEN_PATTERN.test(config.NOVACORTEX_ADMIN_TOKEN)) {
    throw new Error('NOVACORTEX_ADMIN_TOKEN is not a valid admin token');
  }
  return {
    config,
    warnings: legacyWarnings(env),
  };
}
