import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(import.meta.dirname, '../..');
const CONFIG_PATH = path.join(REPO, 'packages/shell/src/config.ts');
const DOCS_PATH = path.join(REPO, 'docs/novacortex-docs/configuration.md');

const VALID_ADMIN = `nc_pat_${'c'.repeat(32)}`;

const BASE_ENV: Record<string, string> = {
  NOVACORTEX_DATA_DIR: '/tmp/nc-data',
  NOVACORTEX_PORT: '3000',
  NOVACORTEX_PUBLIC_URL: 'http://localhost:3000',
  LLM_BASE_URL: 'http://localhost:11434/v1',
  LLM_MODEL: 'test-model',
};

const SAMPLE_VALUES: Record<string, string> = {
  NOVACORTEX_DATA_DIR: '/tmp/nc-data',
  NOVACORTEX_PORT: '3001',
  NOVACORTEX_PUBLIC_URL: 'https://memory.example.com',
  NOVACORTEX_ADMIN_TOKEN: VALID_ADMIN,
  EMBEDDING_MODEL: 'local/default',
  EMBEDDING_URL: 'http://localhost:11434/v1',
  LLM_BASE_URL: 'http://localhost:11434/v1',
  LLM_API_KEY: 'sk-test',
  LLM_MODEL: 'mistral-local',
  CORS_ORIGINS: 'https://memory.example.com',
  LOG_LEVEL: 'warn',
  LICENSE_KEY: 'license-test',
};

const EXPECTED_CORE_VARS = [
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

function coreVariablesFromDocs(): string[] {
  const md = readFileSync(DOCS_PATH, 'utf8');
  const start = md.indexOf('## Core variables');
  expect(start, 'configuration.md must document Core variables').toBeGreaterThanOrEqual(0);
  const section = md.slice(start);
  const end = section.indexOf('\n## ', 1);
  const body = end === -1 ? section : section.slice(0, end);
  const vars: string[] = [];
  for (const line of body.split('\n')) {
    const match = line.match(/^\|\s*`([A-Z][A-Z0-9_]*)`\s*\|/);
    if (match) vars.push(match[1]);
  }
  return vars;
}

async function loadConfigModule() {
  if (!existsSync(CONFIG_PATH)) {
    expect.fail('packages/shell/src/config.ts is not implemented yet');
  }
  return import(pathToFileURL(CONFIG_PATH).href) as Promise<{
    loadConfig: (env?: NodeJS.ProcessEnv) => unknown;
    warnOnLegacyEnv: (env: NodeJS.ProcessEnv, log: (line: string) => void) => void;
    configSchema: { safeParse: (env: Record<string, string>) => { success: boolean } };
  }>;
}

describe('shell config schema', () => {
  it('documents every core variable in configuration.md', () => {
    const documented = coreVariablesFromDocs();
    expect(documented.sort()).toEqual([...EXPECTED_CORE_VARS].sort());
  });

  it('accepts every documented core variable with valid sample values', async () => {
    const mod = await loadConfigModule();
    const documented = coreVariablesFromDocs();
    for (const key of documented) {
      const env = { ...BASE_ENV, [key]: SAMPLE_VALUES[key] ?? BASE_ENV[key] ?? 'sample' };
      const parsed = mod.configSchema.safeParse(env);
      expect(parsed.success, `expected ${key} to be accepted`).toBe(true);
    }
  });

  it('rejects undocumented environment keys', async () => {
    const mod = await loadConfigModule();
    const env: Record<string, string> = {
      ...BASE_ENV,
      REDIS_URL: 'redis://localhost:6379',
    };
    const parsed = mod.configSchema.safeParse(env);
    expect(parsed.success).toBe(false);
  });

  it('rejects invalid admin token, log level and decimal port forms', async () => {
    const mod = await loadConfigModule();
    expect(
      mod.configSchema.safeParse({ ...BASE_ENV, NOVACORTEX_ADMIN_TOKEN: 'x' }).success,
    ).toBe(false);
    expect(
      mod.configSchema.safeParse({ ...BASE_ENV, LOG_LEVEL: 'bogus' }).success,
    ).toBe(false);
    expect(
      mod.configSchema.safeParse({ ...BASE_ENV, NOVACORTEX_PORT: '0x10' }).success,
    ).toBe(false);
  });

  it('emits one warning line per legacy variable without values', async () => {
    const mod = await loadConfigModule();
    const lines: string[] = [];
    mod.warnOnLegacyEnv(
      {
        ...BASE_ENV,
        REDIS_URL: 'redis://secret',
        SURREALDB_USER: 'root',
        OPENAI_API_KEY: 'sk-secret',
      },
      (line) => lines.push(line),
    );
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).not.toContain('secret');
      expect(line).not.toContain('root');
      expect(line).not.toContain('sk-secret');
    }
    expect(lines.some((line) => line.includes('REDIS_URL'))).toBe(true);
    expect(lines.some((line) => line.includes('SURREALDB_USER'))).toBe(true);
    expect(lines.some((line) => line.includes('OPENAI_API_KEY'))).toBe(true);
  });

  it('loadConfig applies defaults for optional fields', async () => {
    const mod = await loadConfigModule();
    const cfg = mod.loadConfig({
      ...BASE_ENV,
    }) as Record<string, unknown>;
    expect(cfg.NOVACORTEX_DATA_DIR).toBe('/tmp/nc-data');
    expect(cfg.EMBEDDING_MODEL).toBeTruthy();
    expect(cfg.CORS_ORIGINS).toEqual([]);
    expect(cfg.LOG_LEVEL).toBe('info');
  });
});