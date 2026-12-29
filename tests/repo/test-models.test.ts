import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_DOWNLOAD_ENV, isModelHost, modelDownloadOff, refuseModelHost } from '../helpers/model-network.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = path.join(repoRoot, 'scripts/ci/test-models.mjs');

interface TestModels {
  PIN_SOURCES: string[];
  EMBEDDING_DIR: string;
  RERANK_DIR: string;
  modelPins(repo?: string): string[];
  cacheKey(repo?: string): string;
  cachePaths(tmp?: string): { embedding: string; rerank: string };
}

async function testModels(): Promise<TestModels> {
  return await import(pathToFileURL(SCRIPT).href) as TestModels;
}

const PIN_A = 'a'.repeat(64);
const PIN_B = 'b'.repeat(64);
const PIN_C = 'c'.repeat(64);
const dirs: string[] = [];

/** A directory with the two pin sources; `rerank` undefined leaves the second one out. */
function pinRepo(embedding: string[], rerank?: string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'test-models-'));
  dirs.push(dir);
  const write = (rel: string, pins: string[]) => {
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, pins.map((pin) => `  { relativePath: 'x', sha256: '${pin}', bytes: 1 },\n`).join(''));
  };
  write('packages/core/src/services/embedding-local.ts', embedding);
  if (rerank) write('packages/core/src/services/recall/rerank-local.ts', rerank);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('cache key of the test model files', () => {
  it('is the same for the same pins in another order and with a pin named twice', async () => {
    const models = await testModels();
    const first = models.cacheKey(pinRepo([PIN_A, PIN_B], [PIN_C]));
    const second = models.cacheKey(pinRepo([PIN_B, PIN_A, PIN_A], [PIN_C]));
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).toBe(first);
  });

  it('changes when a pin of the embedding model or of a rerank model changes', async () => {
    const models = await testModels();
    const base = models.cacheKey(pinRepo([PIN_A], [PIN_B]));
    expect(models.cacheKey(pinRepo([PIN_C], [PIN_B]))).not.toBe(base);
    expect(models.cacheKey(pinRepo([PIN_A], [PIN_C]))).not.toBe(base);
    expect(models.cacheKey(pinRepo([PIN_A], [PIN_B, PIN_C]))).not.toBe(base);
  });

  it('works for a tree without the rerank source and fails for a tree without a pin', async () => {
    const models = await testModels();
    expect(models.cacheKey(pinRepo([PIN_A]))).toMatch(/^[0-9a-f]{32}$/);
    expect(models.cacheKey(pinRepo([PIN_A]))).not.toBe(models.cacheKey(pinRepo([PIN_A], [PIN_B])));
    expect(() => models.cacheKey(pinRepo([]))).toThrow(/no model pins/);
  });

  it('reads every pin of this repository', async () => {
    const models = await testModels();
    const pins = models.modelPins();
    let expected = 0;
    for (const source of models.PIN_SOURCES) {
      const file = path.join(repoRoot, source);
      if (!existsSync(file)) continue;
      const found = readFileSync(file, 'utf8').match(/sha256/g) ?? [];
      expect(found.length, source).toBeGreaterThan(0);
      expected += found.length;
    }
    expect(pins.length).toBeGreaterThan(0);
    expect(pins.length).toBeLessThanOrEqual(expected);
    const core = readFileSync(path.join(repoRoot, 'packages/core/src/services/embedding-local.ts'), 'utf8');
    for (const match of core.matchAll(/sha256: '([0-9a-f]{64})'/g)) expect(pins).toContain(match[1]);
  });

  it('names the directories that the test files read', async () => {
    const models = await testModels();
    const embedding = readFileSync(path.join(repoRoot, 'tests/core/embedding-local.test.ts'), 'utf8');
    expect(embedding).toContain(`path.join(tmpdir(), '${models.EMBEDDING_DIR}')`);
    const rerankTest = path.join(repoRoot, 'tests/core/rerank-local.test.ts');
    if (existsSync(rerankTest)) {
      expect(readFileSync(rerankTest, 'utf8')).toContain(`path.join(tmpdir(), '${models.RERANK_DIR}')`);
    }
    expect(models.cachePaths('/somewhere')).toEqual({
      embedding: `/somewhere/${models.EMBEDDING_DIR}`,
      rerank: `/somewhere/${models.RERANK_DIR}`,
    });
  });

  it('prints key and paths as lines for GITHUB_OUTPUT', async () => {
    const models = await testModels();
    const repo = pinRepo([PIN_A], [PIN_B]);
    const result = spawnSync(process.execPath, [SCRIPT, 'key', '--repo', repo], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    const paths = models.cachePaths();
    expect(result.stdout).toBe(`key=${models.cacheKey(repo)}\nembedding=${paths.embedding}\nrerank=${paths.rerank}\n`);
  });

  it('exits 2 without a command and 1 when fetch finds no build', () => {
    expect(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status).toBe(2);
    const result = spawnSync(process.execPath, [SCRIPT, 'fetch', '--repo', pinRepo([PIN_A])], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/build packages\/core first/);
  });
});

describe('model download gate of the tests', () => {
  it('knows the model host and its subdomains only', () => {
    for (const host of ['huggingface.co', 'HuggingFace.co', 'cdn-lfs.huggingface.co', 'cdn-lfs.hf.co', 'cas-bridge.xethub.hf.co']) {
      expect(isModelHost(host), host).toBe(true);
    }
    for (const host of ['127.0.0.1', 'localhost', 'nothuggingface.co', 'huggingface.co.example.org', 'api.openai.com', '']) {
      expect(isModelHost(host), host).toBe(false);
    }
  });

  it('is on for the value off only', () => {
    expect(modelDownloadOff({ [MODEL_DOWNLOAD_ENV]: 'off' })).toBe(true);
    expect(modelDownloadOff({ [MODEL_DOWNLOAD_ENV]: ' OFF ' })).toBe(true);
    expect(modelDownloadOff({})).toBe(false);
    expect(modelDownloadOff({ [MODEL_DOWNLOAD_ENV]: '' })).toBe(false);
    expect(modelDownloadOff({ [MODEL_DOWNLOAD_ENV]: 'on' })).toBe(false);
  });

  it('refuses a request to the model host without calling the network', async () => {
    const inner = vi.fn(async () => new Response('ok'));
    const guarded = refuseModelHost(inner as unknown as typeof fetch);
    const url = 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/config.json';
    await expect(guarded(url)).rejects.toThrow(/must not download model files.*test-models\.mjs fetch/);
    await expect(guarded(new URL(url))).rejects.toThrow(MODEL_DOWNLOAD_ENV);
    await expect(guarded(new Request(url))).rejects.toThrow(MODEL_DOWNLOAD_ENV);
    await expect(guarded('https://cdn-lfs.hf.co/some/file', { signal: AbortSignal.timeout(1000) })).rejects.toThrow(MODEL_DOWNLOAD_ENV);
    expect(inner).not.toHaveBeenCalled();
  });

  it('passes every other request on with its arguments', async () => {
    const inner = vi.fn(async () => new Response('ok'));
    const guarded = refuseModelHost(inner as unknown as typeof fetch);
    const init = { method: 'POST', body: '{}' };
    const response = await guarded('http://127.0.0.1:1/embeddings', init);
    expect(await response.text()).toBe('ok');
    expect(inner).toHaveBeenCalledWith('http://127.0.0.1:1/embeddings', init);
    await guarded('not a url');
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('is installed for every test file, and active in a run with the variable set to off', async () => {
    const config = readFileSync(path.join(repoRoot, 'tests/vitest.config.ts'), 'utf8');
    expect(config).toContain("setupFiles: ['tests/model-network.setup.ts']");
    const setup = readFileSync(path.join(repoRoot, 'tests/model-network.setup.ts'), 'utf8');
    expect(setup).toContain('if (modelDownloadOff()) globalThis.fetch = refuseModelHost(globalThis.fetch);');
    if (modelDownloadOff()) {
      await expect(fetch('https://huggingface.co/api/models')).rejects.toThrow(MODEL_DOWNLOAD_ENV);
    }
  });
});
