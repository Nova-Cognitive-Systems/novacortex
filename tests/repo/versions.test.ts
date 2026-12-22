import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import { SDK_VERSION } from '../../packages/sdk-js/src/version.js';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const EXPECTED = '2.0.0';

function readJson(relativePath: string): { version: string } {
  const raw = readFileSync(path.join(repoRoot, relativePath), 'utf8');
  return JSON.parse(raw) as { version: string };
}

function pythonVersion(): string {
  const raw = readFileSync(path.join(repoRoot, 'packages/sdk-python/pyproject.toml'), 'utf8');
  const match = raw.match(/^version\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error('could not read Python package version');
  return match[1]!;
}

const K13_PACKAGES = [
  'packages/cli/package.json',
  'packages/sdk-js/package.json',
  'packages/langgraph/package.json',
  'packages/vercel-ai/package.json',
  'packages/claude-code-hook/package.json',
] as const;

describe('K.13 client package versions', () => {
  it('npm client packages are exactly 2.0.0', () => {
    for (const file of K13_PACKAGES) {
      expect(readJson(file).version, file).toBe(EXPECTED);
    }
  });

  it('Python SDK is exactly 2.0.0', () => {
    expect(pythonVersion()).toBe(EXPECTED);
  });

  it('SDK_VERSION constant matches package.json without node:fs', () => {
    expect(SDK_VERSION).toBe(EXPECTED);
    expect(readJson('packages/sdk-js/package.json').version).toBe(SDK_VERSION);
  });

  it('sdk-js version module bundles for browser targets', async () => {
    const result = await esbuild.build({
      entryPoints: [path.join(repoRoot, 'packages/sdk-js/src/version.ts')],
      bundle: true,
      platform: 'browser',
      format: 'esm',
      write: false,
    });
    const text = result.outputFiles[0]?.text ?? '';
    expect(text).toContain(EXPECTED);
    expect(text).not.toMatch(/node:fs|readFileSync|import\.meta\.url/);
  });
});