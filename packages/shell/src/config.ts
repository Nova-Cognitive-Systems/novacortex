import { z } from 'zod';

const logLevel = z.enum(['debug', 'info', 'warn', 'error']);

const corsOrigins = z.string().default('').transform((value) =>
  value.split(',').map((part) => part.trim()).filter((part) => part.length > 0),
);

/**
 * Core variables are the skeleton settings. A later ticket adds a feature
 * variable here, in the feature table of configuration.md, and the config test
 * reads both tables.
 */
export const configSchema = z.object({
  NOVACORTEX_DATA_DIR: z.string().min(1).default('/data'),
  NOVACORTEX_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  NOVACORTEX_PUBLIC_URL: z.string().default(''),
  NOVACORTEX_ADMIN_TOKEN: z.string().min(1).optional(),
  EMBEDDING_MODEL: z.string().min(1).default('builtin:local'),
  EMBEDDING_URL: z.string().min(1).optional(),
  EMBEDDING_API_KEY: z.string().min(1).optional(),
  LLM_BASE_URL: z.string().min(1).optional(),
  LLM_API_KEY: z.string().min(1).optional(),
  LLM_MODEL: z.string().min(1).optional(),
  CORS_ORIGINS: corsOrigins,
  LOG_LEVEL: logLevel.default('info'),
  LICENSE_KEY: z.string().min(1).optional(),
}).strict();

export type ShellConfig = z.infer<typeof configSchema>;

const LEGACY_RULES: ReadonlyArray<{ test: (name: string) => boolean; replacement: string }> = [
  { test: (name) => name === 'REDIS_URL', replacement: 'NOVACORTEX_DATA_DIR' },
  { test: (name) => name.startsWith('SURREALDB_'), replacement: 'NOVACORTEX_DATA_DIR' },
  { test: (name) => name.startsWith('QDRANT_'), replacement: 'NOVACORTEX_DATA_DIR' },
  { test: (name) => name === 'OPENAI_API_KEY', replacement: 'LLM_API_KEY' },
  { test: (name) => name === 'OPENAI_BASE_URL', replacement: 'LLM_BASE_URL' },
  { test: (name) => name.startsWith('OPENAI_'), replacement: 'LLM_MODEL' },
];

function legacyWarnings(env: Record<string, string | undefined>): string[] {
  const warnings: string[] = [];
  for (const name of Object.keys(env)) {
    const value = env[name];
    if (value === undefined || value === '') continue;
    const rule = LEGACY_RULES.find((candidate) => candidate.test(name));
    if (!rule) continue;
    warnings.push(`legacy variable ${name} is ignored; use ${rule.replacement}`);
  }
  return warnings;
}

export function parseConfig(env: Record<string, string | undefined>): { config: ShellConfig; warnings: string[] } {
  const picked: Record<string, string> = {};
  for (const key of Object.keys(configSchema.shape)) {
    const value = env[key];
    if (typeof value === 'string' && value !== '') picked[key] = value;
  }
  return {
    config: configSchema.parse(picked),
    warnings: legacyWarnings(env),
  };
}
