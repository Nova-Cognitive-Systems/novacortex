import { z } from 'zod';
import { ADMIN_TOKEN_PATTERN } from './bootstrap/admin-token.js';

const KNOWN_KEYS = [
  'NOVACORTEX_DATA_DIR',
  'NOVACORTEX_PORT',
  'NOVACORTEX_PUBLIC_URL',
  'NOVACORTEX_ADMIN_TOKEN',
  'EMBEDDING_MODEL',
  'EMBEDDING_URL',
  'LLM_BASE_URL',
  'LLM_API_KEY',
  'LLM_MODEL',
  'CORS_ORIGINS',
  'LOG_LEVEL',
  'LICENSE_KEY',
] as const;

const LEGACY_PREFIXES: Array<{ prefix: string; hint: string }> = [
  { prefix: 'REDIS_', hint: 'Redis is not used; configure NOVACORTEX_DATA_DIR and LLM_* instead' },
  {
    prefix: 'SURREALDB_',
    hint: 'use NOVACORTEX_DATA_DIR for local storage (see docs/novacortex-docs/configuration.md)',
  },
  { prefix: 'QDRANT_', hint: 'vector storage is internal to the shell; see docs/novacortex-docs/configuration.md' },
  { prefix: 'OPENAI_', hint: 'use LLM_BASE_URL / LLM_API_KEY or EMBEDDING_URL instead' },
];

const portSchema = z
  .string()
  .regex(/^[0-9]+$/, 'NOVACORTEX_PORT must be a decimal integer')
  .transform((value) => Number(value))
  .pipe(z.number().int().min(1).max(65535));

export const configSchema = z
  .object({
    NOVACORTEX_DATA_DIR: z.string().min(1),
    NOVACORTEX_PORT: portSchema,
    NOVACORTEX_PUBLIC_URL: z.string().url(),
    NOVACORTEX_ADMIN_TOKEN: z.string().regex(ADMIN_TOKEN_PATTERN).optional(),
    EMBEDDING_MODEL: z.string().min(1).optional(),
    EMBEDDING_URL: z.string().url().optional(),
    LLM_BASE_URL: z.string().url(),
    LLM_API_KEY: z.string().min(1).optional(),
    LLM_MODEL: z.string().min(1),
    CORS_ORIGINS: z.string().optional(),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).optional(),
    LICENSE_KEY: z.string().min(1).optional(),
  })
  .strict();

export type AppConfig = {
  NOVACORTEX_DATA_DIR: string;
  NOVACORTEX_PORT: number;
  NOVACORTEX_PUBLIC_URL: string;
  NOVACORTEX_ADMIN_TOKEN?: string;
  EMBEDDING_MODEL: string;
  EMBEDDING_URL?: string;
  LLM_BASE_URL: string;
  LLM_API_KEY?: string;
  LLM_MODEL: string;
  CORS_ORIGINS: string[];
  LOG_LEVEL: 'debug' | 'info' | 'warn' | 'error';
  LICENSE_KEY?: string;
};

function pickKnown(env: NodeJS.ProcessEnv): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const key of KNOWN_KEYS) {
    const value = env[key];
    if (value !== undefined && value !== '') picked[key] = value;
  }
  return picked;
}

function splitOrigins(value: string | undefined): string[] {
  if (value == null || value.trim() === '') return [];
  return value.split(',').map((part) => part.trim()).filter(Boolean);
}

export function warnOnLegacyEnv(env: NodeJS.ProcessEnv, log: (line: string) => void = console.warn): void {
  for (const key of Object.keys(env)) {
    for (const legacy of LEGACY_PREFIXES) {
      if (key === 'REDIS_URL' || key.startsWith(legacy.prefix)) {
        log(`Ignoring legacy environment variable ${key}; ${legacy.hint}.`);
        break;
      }
    }
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  warnOnLegacyEnv(env);
  const parsed = configSchema.safeParse(pickKnown(env));
  if (!parsed.success) {
    throw new Error(JSON.stringify(parsed.error.flatten().fieldErrors));
  }
  const value = parsed.data;
  return {
    ...value,
    EMBEDDING_MODEL: value.EMBEDDING_MODEL ?? 'local/default',
    CORS_ORIGINS: splitOrigins(value.CORS_ORIGINS),
    LOG_LEVEL: value.LOG_LEVEL ?? 'info',
  };
}