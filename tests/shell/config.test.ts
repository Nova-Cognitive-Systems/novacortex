import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LLMService } from '@novacortex/core';
import * as shellConfig from '../../packages/shell/src/config.js';
import { buildLlmServiceConfig, configSchema, parseConfig } from '../../packages/shell/src/config.js';

/** Export of K.20. Undefined while the shell does not have it. */
const { buildRerankConfig } = shellConfig as unknown as {
  buildRerankConfig: (config: ReturnType<typeof parseConfig>['config']) => Record<string, unknown>;
};

const docsPath = fileURLToPath(new URL('../../docs/novacortex-docs/configuration.md', import.meta.url));

interface DocVariable {
  name: string;
  defaultCell: string;
}

function section(markdown: string, heading: string): string {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start < 0) return '';
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index].startsWith('## ')) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function tableRows(markdown: string): DocVariable[] {
  const rows: DocVariable[] = [];
  let inTable = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.startsWith('|')) {
      inTable = false;
      continue;
    }
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 4) continue;
    if (cells[0] === 'Variable') {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    if (/^:?-+:?$/.test(cells[0])) continue;
    const name = cells[0].replace(/`/g, '').trim();
    if (!name) continue;
    rows.push({ name, defaultCell: cells[2] ?? '' });
  }
  return rows;
}

function documentedVariables(markdown: string): DocVariable[] {
  return [
    ...tableRows(section(markdown, 'Core variables')),
    ...tableRows(section(markdown, 'Feature variables')),
  ];
}

function expectedDefault(name: string, cell: string): { present: boolean; value: unknown } {
  const trimmed = cell.trim();
  if (trimmed === '' || trimmed === '—' || trimmed === '-') return { present: false, value: undefined };
  const quoted = trimmed.match(/^`([^`]*)`$/);
  if (!quoted) throw new Error(`default cell for ${name} must be a backtick value or an em dash`);
  const raw = quoted[1] ?? '';
  if (name === 'NOVACORTEX_PORT') return { present: true, value: Number(raw) };
  if (name === 'NOVACORTEX_SESSION_TTL_MS') return { present: true, value: Number(raw) };
  if (name === 'NOVACORTEX_SESSION_NOW_MS') return { present: true, value: Number(raw) };
  if (name === 'NOVACORTEX_SESSION_MAX_ACTIVE') return { present: true, value: Number(raw) };
  if (name === 'NOVACORTEX_RUN_PROCESSOR') return { present: true, value: raw === 'true' };
  if (name === 'NOVACORTEX_SERVE_WEB' || name === 'NOVACORTEX_WEB_DEV') return { present: true, value: raw === '1' };
  if (name === 'CORS_ORIGINS') {
    if (raw === '' || raw === '[]') return { present: true, value: [] };
    return { present: true, value: raw.split(',').map((part) => part.trim()).filter(Boolean) };
  }
  if (raw === '""') return { present: true, value: '' };
  return { present: true, value: raw };
}

function sample(name: string): { raw: string; value: unknown } {
  if (name === 'NOVACORTEX_PORT') return { raw: '4100', value: 4100 };
  if (name === 'LOG_LEVEL') return { raw: 'debug', value: 'debug' };
  if (name === 'CORS_ORIGINS') {
    return { raw: 'https://a.example,https://b.example', value: ['https://a.example', 'https://b.example'] };
  }
  if (name === 'NOVACORTEX_DATA_DIR') return { raw: '/tmp/nc-data', value: '/tmp/nc-data' };
  if (name === 'NOVACORTEX_RUN_PROCESSOR') return { raw: 'false', value: false };
  if (name === 'NOVACORTEX_SERVE_WEB' || name === 'NOVACORTEX_WEB_DEV') return { raw: '1', value: true };
  if (name === 'NOVACORTEX_SESSION_TTL_MS') return { raw: '86400000', value: 86_400_000 };
  if (name === 'NOVACORTEX_SESSION_NOW_MS') return { raw: '1700000000000', value: 1_700_000_000_000 };
  if (name === 'NOVACORTEX_SESSION_MAX_ACTIVE') return { raw: '50', value: 50 };
  if (name === 'NOVACORTEX_ADMIN_TOKEN') {
    return { raw: 'nc_pat_doc-token-value1', value: 'nc_pat_doc-token-value1' };
  }
  if (name === 'RERANK_PROVIDER') return { raw: 'http', value: 'http' };
  if (name.endsWith('_URL') || name === 'NOVACORTEX_PUBLIC_URL') {
    return { raw: 'http://127.0.0.1:9', value: 'http://127.0.0.1:9' };
  }
  return { raw: `value-${name}`, value: `value-${name}` };
}

const LEGACY = [
  'REDIS_URL',
  'SURREALDB_URL',
  'QDRANT_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
];

describe('shell config schema', () => {
  const markdown = readFileSync(docsPath, 'utf8');
  const documented = documentedVariables(markdown);
  const names = documented.map((row) => row.name);

  it('accepts exactly the variables from the core and feature tables', () => {
    expect(markdown).toContain('## Core variables');
    expect(markdown).toContain('## Feature variables');
    expect(tableRows(section(markdown, 'Core variables')).length).toBeGreaterThan(0);
    expect(Object.keys(configSchema.shape).sort()).toEqual([...names].sort());
  });

  it('accepts every documented variable and applies documented defaults', () => {
    const env: Record<string, string> = {};
    for (const name of names) {
      if (name === 'NOVACORTEX_SESSION_NOW_MS') continue;
      env[name] = sample(name).raw;
    }
    const { config, warnings } = parseConfig(env);
    expect(warnings).toEqual([]);
    for (const name of names) {
      if (name === 'NOVACORTEX_SESSION_NOW_MS') continue;
      expect(config[name as keyof typeof config]).toEqual(sample(name).value);
    }

    const defaults = parseConfig({}).config;
    for (const row of documented) {
      const expected = expectedDefault(row.name, row.defaultCell);
      const actual = defaults[row.name as keyof typeof defaults];
      if (expected.present) expect(actual).toEqual(expected.value);
      else expect(actual).toBeUndefined();
    }
  });

  it('rejects undocumented settings and warns once per legacy variable', () => {
    expect(() => configSchema.parse({ MADE_UP_SETTING: 'x' })).toThrow();
    for (const legacy of LEGACY) {
      expect(names).not.toContain(legacy);
    }

    const env: Record<string, string> = { MADE_UP_SETTING: 'x' };
    for (const legacy of LEGACY) env[legacy] = 'legacy-value';
    const { config, warnings } = parseConfig(env);
    expect(config).not.toHaveProperty('MADE_UP_SETTING');
    for (const legacy of LEGACY) expect(config).not.toHaveProperty(legacy);
    expect(warnings).toHaveLength(LEGACY.length);
    for (const legacy of LEGACY) {
      const line = warnings.find((warning) => warning.includes(legacy));
      expect(line, legacy).toBeTruthy();
      expect(line).not.toMatch(/\n/);
      expect(names.some((name) => line?.includes(name))).toBe(true);
    }
  });

  it('rejects a weak admin token, a non-decimal port, and a non-http URL', () => {
    expect(() => parseConfig({ NOVACORTEX_ADMIN_TOKEN: 'x' })).toThrow(/not a valid admin token/);
    expect(() => parseConfig({ NOVACORTEX_ADMIN_TOKEN: 'nc_pat_short' })).toThrow(/not a valid admin token/);
    try {
      parseConfig({ NOVACORTEX_ADMIN_TOKEN: 'x' });
    } catch (error) {
      expect(error instanceof Error ? error.message : '').not.toContain('x');
    }
    expect(() => parseConfig({ NOVACORTEX_PORT: '0x50' })).toThrow();
    expect(() => parseConfig({ NOVACORTEX_PORT: '1e3' })).toThrow();
    expect(() => parseConfig({ NOVACORTEX_PUBLIC_URL: 'not a url' })).toThrow();
    expect(() => parseConfig({ EMBEDDING_URL: 'javascript:alert(1)' })).toThrow();
    expect(() => parseConfig({ LLM_BASE_URL: '::::' })).toThrow();
    expect(() => parseConfig({ CORS_ORIGINS: 'https://a.example/path' })).toThrow();
  });

  it('reads NODE_ENV and rejects embedding URL credentials without echoing them', () => {
    const markdown = readFileSync(docsPath, 'utf8');
    expect(section(markdown, 'Core variables')).toContain('`NODE_ENV`');
    expect(parseConfig({ NODE_ENV: 'production' }).config.NODE_ENV).toBe('production');
    expect(parseConfig({}).config.NODE_ENV).toBeUndefined();
    const password = 'dummy-pass-7k2m';
    const user = 'dummy-user-7k2m';
    const url = `http://${user}:${password}@127.0.0.1:9/v1?api_key=query-secret-7k2m`;
    expect(() => parseConfig({ EMBEDDING_URL: url })).toThrow(/credentials/);
    try {
      parseConfig({ EMBEDDING_URL: url });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).not.toContain(password);
      expect(message).not.toContain(user);
      expect(message).not.toContain('query-secret-7k2m');
    }
    const lineA = 'dummy-key-line-a';
    const lineB = 'dummy-key-line-b';
    for (const key of [`${lineA}\n${lineB}`, `${lineA}\r${lineB}`, `${lineA}\u0000${lineB}`, `${lineA}\u0100`]) {
      expect(() => parseConfig({ EMBEDDING_API_KEY: key })).toThrow(/not valid/);
      try {
        parseConfig({ EMBEDDING_API_KEY: key });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).not.toContain(lineA);
        expect(message).not.toContain(lineB);
      }
    }
    expect(() => parseConfig({
      EMBEDDING_URL: 'http://127.0.0.1/v1?client_secret=dummy-cs-7k',
    })).toThrow(/credentials/);
    try {
      parseConfig({ EMBEDDING_URL: 'http://127.0.0.1/v1?client_secret=dummy-cs-7k' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).not.toContain('dummy-cs-7k');
    }
  });

  it('points OpenAI legacy names at the embedding variables', () => {
    const { warnings } = parseConfig({
      OPENAI_API_KEY: 'legacy-value',
      OPENAI_BASE_URL: 'legacy-value',
      OPENAI_MODEL: 'legacy-value',
    });
    const key = warnings.find((warning) => warning.includes('OPENAI_API_KEY'));
    const base = warnings.find((warning) => warning.includes('OPENAI_BASE_URL'));
    const other = warnings.find((warning) => warning.includes('OPENAI_MODEL'));
    expect(key).toContain('EMBEDDING_API_KEY');
    expect(key).toContain('LLM_API_KEY');
    expect(base).toContain('EMBEDDING_URL');
    expect(base).toContain('LLM_BASE_URL');
    expect(other).toBeTruthy();
    expect(other).not.toContain('LLM_MODEL');
    expect(other).not.toContain('legacy-value');
    expect(key).not.toMatch(/\n/);
  });

  it('rejects non-positive session TTL and NOW_MS outside test', () => {
    expect(() => parseConfig({ NOVACORTEX_SESSION_TTL_MS: '0' })).toThrow();
    expect(() => parseConfig({ NODE_ENV: 'production', NOVACORTEX_SESSION_NOW_MS: '1' })).toThrow(
      /NODE_ENV is test/,
    );
  });

  it('exposes NOVACORTEX_RUN_PROCESSOR defaulting to true', () => {
    expect(Object.keys(configSchema.shape)).toContain('NOVACORTEX_RUN_PROCESSOR');
    expect(parseConfig({}).config.NOVACORTEX_RUN_PROCESSOR).toBe(true);
    expect(parseConfig({ NOVACORTEX_RUN_PROCESSOR: 'false' }).config.NOVACORTEX_RUN_PROCESSOR).toBe(false);
  });

  it('serves the web UI only on request and accepts only 0 or 1 for the web switches', () => {
    const defaults = parseConfig({}).config;
    expect(defaults.NOVACORTEX_SERVE_WEB).toBe(false);
    expect(defaults.NOVACORTEX_WEB_DEV).toBe(false);
    expect(defaults.NOVACORTEX_WEB_DIR).toBeUndefined();
    const set = parseConfig({ NOVACORTEX_SERVE_WEB: '1', NOVACORTEX_WEB_DEV: '1', NOVACORTEX_WEB_DIR: '/srv/web' }).config;
    expect(set.NOVACORTEX_SERVE_WEB).toBe(true);
    expect(set.NOVACORTEX_WEB_DEV).toBe(true);
    expect(set.NOVACORTEX_WEB_DIR).toBe('/srv/web');
    expect(parseConfig({ NOVACORTEX_SERVE_WEB: '0', NOVACORTEX_WEB_DEV: '0' }).config).toMatchObject({
      NOVACORTEX_SERVE_WEB: false,
      NOVACORTEX_WEB_DEV: false,
    });
    for (const name of ['NOVACORTEX_SERVE_WEB', 'NOVACORTEX_WEB_DEV']) {
      for (const value of ['true', 'false', 'yes', 'on', '2', '01', ' 1']) {
        expect(() => parseConfig({ [name]: value }), `${name}=${value}`).toThrow(name);
      }
    }
    expect(() => parseConfig({ NODE_ENV: 'production', NOVACORTEX_SERVE_WEB: '1', NOVACORTEX_WEB_DEV: '1' })).toThrow(
      /NOVACORTEX_WEB_DEV is not allowed when NODE_ENV is production/,
    );
    expect(parseConfig({ NODE_ENV: 'production', NOVACORTEX_SERVE_WEB: '1' }).config.NOVACORTEX_SERVE_WEB).toBe(true);
  });

  it('buildLlmServiceConfig ignores legacy OPENAI_* when only LLM_MODEL is set in shell config', () => {
    const prevKey = process.env['OPENAI_API_KEY'];
    const prevBase = process.env['OPENAI_BASE_URL'];
    process.env['OPENAI_API_KEY'] = 'sk-leak';
    process.env['OPENAI_BASE_URL'] = 'http://evil.example/v1';
    try {
      const { config } = parseConfig({
        LLM_MODEL: 'gpt-4',
        NOVACORTEX_DATA_DIR: '/tmp/nc-llm-test',
      });
      const llmCfg = buildLlmServiceConfig(config);
      expect(llmCfg.useEnvFallback).toBe(false);
      expect(llmCfg.baseUrl).toBe('https://api.openai.com/v1');
      expect(new LLMService(llmCfg).isEnabled()).toBe(false);
    } finally {
      if (prevKey === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = prevKey;
      if (prevBase === undefined) delete process.env['OPENAI_BASE_URL'];
      else process.env['OPENAI_BASE_URL'] = prevBase;
    }
  });

  it('documents the four rerank variables with their defaults', () => {
    const feature = tableRows(section(markdown, 'Feature variables'));
    const cells = Object.fromEntries(feature.map((row) => [row.name, row.defaultCell]));
    expect(cells['RERANK_PROVIDER']).toBe('`off`');
    expect(cells['RERANK_URL']).toBe('—');
    expect(cells['RERANK_MODEL']).toBe('—');
    expect(cells['RERANK_API_KEY']).toBe('—');
    for (const name of ['RERANK_PROVIDER', 'RERANK_URL', 'RERANK_MODEL', 'RERANK_API_KEY']) {
      expect(Object.keys(configSchema.shape)).toContain(name);
    }
    const featureText = section(markdown, 'Feature variables');
    // The default model scores English only; the multilingual one is named as the alternative.
    expect(featureText).toContain('cross-encoder/ms-marco-MiniLM-L6-v2');
    expect(featureText).toContain('mmarco-mMiniLMv2-L12-H384-v1');
    expect(featureText).toContain('English');
    expect(featureText).toContain('/models/');
  });

  it('defaults RERANK_PROVIDER to http with RERANK_URL and to off without', () => {
    const config = (env: Record<string, string>) => parseConfig(env).config as Record<string, unknown>;
    expect(config({})['RERANK_PROVIDER']).toBe('off');
    expect(config({ RERANK_URL: 'http://127.0.0.1:8080' })['RERANK_PROVIDER']).toBe('http');
    expect(config({ RERANK_URL: 'http://127.0.0.1:8080', RERANK_PROVIDER: 'off' })['RERANK_PROVIDER']).toBe('off');
    expect(config({ RERANK_PROVIDER: 'local' })['RERANK_PROVIDER']).toBe('local');
    expect(config({ RERANK_MODEL: 'some-model' })['RERANK_PROVIDER']).toBe('off');

    for (const value of ['cohere', 'LOCAL', 'on', 'true']) {
      expect(() => parseConfig({ RERANK_PROVIDER: value })).toThrow();
    }
    // `http` has nothing to call without a URL.
    expect(() => parseConfig({ RERANK_PROVIDER: 'http' })).toThrow(/RERANK_URL/);
    expect(() => parseConfig({ RERANK_URL: 'javascript:alert(1)' })).toThrow();
  });

  it('selects a model of the local provider with RERANK_MODEL', () => {
    expect(() => parseConfig({ RERANK_PROVIDER: 'local', RERANK_MODEL: 'mmarco-mMiniLMv2-L12-H384-v1' })).not.toThrow();
    expect(() => parseConfig({
      RERANK_PROVIDER: 'local',
      RERANK_MODEL: 'cross-encoder/ms-marco-MiniLM-L6-v2',
    })).not.toThrow();
    expect(() => parseConfig({ RERANK_PROVIDER: 'local', RERANK_MODEL: 'some-other-model' })).toThrow(/RERANK_MODEL/);
  });

  it('rejects rerank URL credentials and a bad key without echoing them', () => {
    const url = 'http://user:dummy-pw-4z@127.0.0.1:8080';
    expect(() => parseConfig({ RERANK_URL: url })).toThrow(/credentials/);
    const query = 'http://127.0.0.1:8080/rerank?api_key=dummy-q-9x';
    for (const [value, secret] of [[url, 'dummy-pw-4z'], [query, 'dummy-q-9x']] as const) {
      let message = '';
      try {
        parseConfig({ RERANK_URL: value });
      } catch (error) {
        message = String((error as Error).message);
      }
      expect(message).not.toBe('');
      expect(message).not.toContain(secret);
    }

    for (const key of ['dummy-key-\u4e2d-7q', 'dummy-key-7q\nx-injected: 1']) {
      let message = '';
      try {
        parseConfig({ RERANK_URL: 'http://127.0.0.1:8080', RERANK_API_KEY: key });
      } catch (error) {
        message = String((error as Error).message);
      }
      expect(message).toContain('RERANK_API_KEY');
      expect(message).not.toContain('dummy-key');
      expect(message).not.toContain('7q');
    }
    // A key is not part of an error about another rerank variable either.
    let message = '';
    try {
      parseConfig({ RERANK_PROVIDER: 'local', RERANK_MODEL: 'some-other-model', RERANK_API_KEY: 'dummy-key-5r' });
    } catch (error) {
      message = String((error as Error).message);
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('dummy-key-5r');
  });

  it('builds the rerank selection from the config and never from the process environment', () => {
    expect(typeof buildRerankConfig, 'missing export buildRerankConfig').toBe('function');
    const previous = process.env['RERANK_URL'];
    process.env['RERANK_URL'] = 'http://evil.example';
    try {
      expect(buildRerankConfig(parseConfig({}).config)).toEqual({ provider: 'off' });
      expect(buildRerankConfig(parseConfig({
        RERANK_URL: 'http://127.0.0.1:8080',
        RERANK_MODEL: 'some-model',
        RERANK_API_KEY: 'dummy-key-5r',
      }).config)).toEqual({
        provider: 'http',
        url: 'http://127.0.0.1:8080',
        model: 'some-model',
        apiKey: 'dummy-key-5r',
      });
      expect(buildRerankConfig(parseConfig({
        RERANK_PROVIDER: 'local',
        RERANK_MODEL: 'mmarco-mMiniLMv2-L12-H384-v1',
        NOVACORTEX_DATA_DIR: '/tmp/nc-rerank-test',
      }).config)).toEqual({
        provider: 'local',
        dataDir: '/tmp/nc-rerank-test',
        model: 'mmarco-mMiniLMv2-L12-H384-v1',
      });
      expect(buildRerankConfig(parseConfig({ RERANK_PROVIDER: 'local' }).config)).toEqual({
        provider: 'local',
        dataDir: '/data',
      });
    } finally {
      if (previous === undefined) delete process.env['RERANK_URL'];
      else process.env['RERANK_URL'] = previous;
    }
  });

  it('documents the insecure permission opt-out outside the core table', () => {
    const feature = tableRows(section(markdown, 'Feature variables')).map((row) => row.name);
    const core = tableRows(section(markdown, 'Core variables')).map((row) => row.name);
    expect(core).not.toContain('NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS');
    expect(feature).toContain('NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS');
    const enabled = parseConfig({ NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' });
    expect(enabled.warnings).toEqual([]);
    expect(enabled.config).toMatchObject({ NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' });
    const other = parseConfig({ NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: 'true' });
    expect(other.warnings).toEqual([]);
    expect(other.config).toMatchObject({ NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: 'true' });
    const unset = parseConfig({}).config as { NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS?: string };
    expect(unset.NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS).toBeUndefined();
    const featureText = section(markdown, 'Feature variables');
    expect(featureText).toContain('dmask=0077');
    expect(featureText).toContain('fmask=0177');
    expect(featureText).toContain('process uid');
    expect(featureText).toMatch(/every start/);
    expect(featureText).toContain('chown');
    expect(featureText).toContain('service user');
    expect(featureText).toContain('gid');
    expect(featureText).toMatch(/group-writable/);
    expect(featureText).toContain('temporary file');
    expect(featureText).toContain('left in place');
    expect(featureText).toContain('could not be read or written');
    expect(featureText).toContain('does not recommend the opt-out');
    expect(featureText).toContain('empty placeholder');
  });
});
