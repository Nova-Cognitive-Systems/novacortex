import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { packagesFor } from '../../scripts/port/gate.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const manifestPath = path.join(repoRoot, 'tests/port/manifest.json');
const gateScript = path.join(repoRoot, 'scripts/port/gate.mjs');

/**
 * Accepted Q-05 remap: migration → K.7, migrations → K.13, v11-features → K.8.
 * The sum stays 40. Status and needsLiveStack change in later tickets; the
 * file-to-module assignment does not.
 */
const MODULE_FILES: Record<string, string[]> = {
  'K.3': [
    'tests/core/connection-manager.test.ts',
    'tests/core/semantic-search.test.ts',
    'tests/core/hybrid-search.test.ts',
    'tests/core/hybrid-retrieval.test.ts',
    'tests/core/sparse-text.test.ts',
    'tests/core/temporal-read-path.test.ts',
  ],
  'K.4': [
    'tests/core/embedding-service.test.ts',
  ],
  'K.5': [
    'tests/core/memory-types.test.ts',
    'tests/core/env-config.test.ts',
    'tests/core/context-expansion.test.ts',
    'tests/core/decay-persistence.test.ts',
    'tests/core/intelligence-service.test.ts',
    'tests/core/llm-service.test.ts',
    'tests/core/rerank-service.test.ts',
  ],
  'K.6': [
    'tests/api/auth-middleware.test.ts',
    'tests/api/auth-routes.test.ts',
    'tests/api/token-service.test.ts',
    'tests/api/license.test.ts',
    'tests/api/tier-rate-limit.test.ts',
    'tests/api/security.test.ts',
  ],
  'K.7': [
    'tests/api/api-integration.test.ts',
    'tests/api/pmf-import-export.test.ts',
    'tests/api/v101-fixes.test.ts',
    'tests/api/v111-fixes.test.ts',
    'tests/api/migration.test.ts',
  ],
  'K.8': [
    'tests/api/ingest-route.test.ts',
    'tests/api/knowledge-upload.test.ts',
    'tests/api/webhooks.test.ts',
    'tests/api/v11-features.test.ts',
  ],
  'K.9': [
    'tests/mcp/tool-handler.test.ts',
  ],
  'K.11': [
    'tests/api/setup-flow.test.ts',
  ],
  'K.12': [
    'tests/e2e/web-proxy.test.ts',
  ],
  'K.13': [
    'tests/cli/e2e-cli-flow.test.ts',
    'tests/cli/http-client.test.ts',
    'tests/cli/profile-store.test.ts',
    'tests/sdk/sdk-js.test.ts',
    'tests/adapters/langgraph-store.test.ts',
    'tests/adapters/vercel-ai.test.ts',
    'tests/hook/claude-code-hook.test.ts',
    'tests/cli/migrations.test.ts',
  ],
};

const SUPPORT_FILES = [
  'tests/globalSetup.ts',
  'tests/helpers/fake-surreal.ts',
  'tests/helpers/test-server.ts',
  'tests/vitest.config.ts',
];

interface FileEntry {
  file: string;
  module: string;
  status: string;
  needsLiveStack: boolean;
}

interface ManifestModule {
  id: string;
  legacyPaths: string[];
  targetPaths: string[];
  files: FileEntry[];
}

interface Manifest {
  v132Files: string[];
  supportFiles: Array<{ file: string }>;
  modules: ManifestModule[];
  knownDeviations: Array<{ id?: string; file?: string; module?: string; reference?: string }>;
}

interface GateRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function loadManifest(): Manifest {
  expect(existsSync(manifestPath), 'tests/port/manifest.json is missing').toBe(true);
  return JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
}

function tagFiles(): string[] | null {
  const verify = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'v1.3.2^{commit}'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (verify.status !== 0) return null;
  const listed = spawnSync('git', ['ls-tree', '-r', '--name-only', 'v1.3.2', '--', 'tests/'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  expect(listed.status, listed.stderr).toBe(0);
  return listed.stdout.split('\n').filter(Boolean).sort();
}

function runGate(args: string[]): GateRun {
  const result = spawnSync(process.execPath, [gateScript, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: `${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}`,
  };
}

function writePortedFixture(source: string): { manifest: string; file: string } {
  const dir = mkdtempSync(path.join(repoRoot, 'tests/port/.scratch-'));
  scratch.push(dir);
  const file = path.join(dir, 'fixture.test.ts');
  writeFileSync(file, source);
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');
  const manifest = path.join(dir, 'manifest.json');
  writeFileSync(manifest, JSON.stringify({
    schema: 1,
    v132Files: [],
    supportFiles: [],
    modules: [{
      id: 'K.fixture',
      legacyPaths: [],
      targetPaths: [],
      files: [{
        file: relative,
        module: 'K.fixture',
        status: 'ported',
        needsLiveStack: false,
      }],
    }],
    knownDeviations: [],
  }));
  return { manifest, file: relative };
}

describe('port manifest', () => {
  it('covers every tracked tests/ file from v1.3.2 exactly once', () => {
    const manifest = loadManifest();
    const frozen = [...manifest.v132Files].sort();
    const fromTag = tagFiles();
    if (fromTag) expect(frozen).toEqual(fromTag);

    const testFiles = manifest.modules.flatMap((mod) => mod.files.map((entry) => entry.file));
    const supportFiles = manifest.supportFiles.map((entry) => entry.file);
    const recorded = [...testFiles, ...supportFiles];
    expect(new Set(recorded).size, 'duplicate manifest entries').toBe(recorded.length);
    expect([...recorded].sort()).toEqual(frozen);
    expect(testFiles.filter((file) => !file.endsWith('.test.ts'))).toEqual([]);
    expect(supportFiles.filter((file) => file.endsWith('.test.ts'))).toEqual([]);
    expect([...supportFiles].sort()).toEqual([...SUPPORT_FILES].sort());

    const assigned = new Map<string, string>();
    for (const mod of manifest.modules) {
      expect(Array.isArray(mod.legacyPaths)).toBe(true);
      expect(Array.isArray(mod.targetPaths)).toBe(true);
      for (const entry of mod.files) {
        expect(Object.keys(entry)).toEqual(['file', 'module', 'status', 'needsLiveStack']);
        expect(entry.module).toBe(mod.id);
        expect(['open', 'ported', 'deviating']).toContain(entry.status);
        expect(typeof entry.needsLiveStack).toBe('boolean');
        assigned.set(entry.file, mod.id);
      }
    }
    const expected = new Map<string, string>();
    for (const [moduleId, files] of Object.entries(MODULE_FILES)) {
      for (const file of files) expected.set(file, moduleId);
    }
    expect(assigned).toEqual(expected);
  });

  it('keeps one file entry per line with a stable key order', () => {
    expect(existsSync(manifestPath), 'tests/port/manifest.json is missing').toBe(true);
    const raw = readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(raw) as Manifest;
    for (const mod of manifest.modules) {
      for (const entry of mod.files) {
        const line = raw.split('\n').find((candidate) => candidate.includes(`"file":"${entry.file}"`));
        expect(line, entry.file).toBeTruthy();
        expect(line?.replace(/,$/, '')).toBe(
          `        {"file":"${entry.file}","module":"${entry.module}","status":"${entry.status}","needsLiveStack":${entry.needsLiveStack}}`,
        );
      }
    }
  });

  it('records the accepted KD-1 deviation', () => {
    const manifest = loadManifest();
    const kd1 = manifest.knownDeviations.find((entry) => entry.id === 'KD-1');
    expect(kd1?.file).toBe('tests/mcp/tool-handler.test.ts');
    expect(kd1?.module).toBe('K.9');
    expect(kd1?.reference).toBe('Q-07');
  });
});

describe('port gate', () => {
  it('builds packages/core for a test that imports it by its package name', () => {
    const { name } = JSON.parse(readFileSync(path.join(repoRoot, 'packages/core/package.json'), 'utf8')) as { name: string };
    const dir = mkdtempSync(path.join(tmpdir(), 'port-gate-packages-'));
    scratch.push(dir);
    const file = path.join(dir, 'import.test.ts');
    writeFileSync(file, `import '${name}';\n`);
    expect(packagesFor(repoRoot, [file], false)).toEqual(['packages/core']);
  });

  it('returns exit 1 for a dummy module with one red test', () => {
    const fixture = writePortedFixture(`import { expect, it } from 'vitest';

it('is red', () => {
  expect(1).toBe(2);
});
`);
    const result = runGate(['--module', 'K.fixture', '--manifest', fixture.manifest, '--base', 'HEAD']);
    expect(result.status, result.stderr || result.stdout).toBe(1);
    expect(result.stdout).toMatch(/port-gate: tests red/);
  }, 120_000);

  it('returns exit 1 when a ported test is skipped at run time', () => {
    const fixture = writePortedFixture(`import { describe, expect, it } from 'vitest';

const SKIP = true;

describe.skipIf(SKIP)('skipped at run time', () => {
  it('would assert', () => {
    expect(1).toBe(1);
  });
});
`);
    const result = runGate(['--module', 'K.fixture', '--manifest', fixture.manifest, '--base', 'HEAD']);
    expect(result.status, result.stderr || result.stdout).toBe(1);
    expect(result.stdout).toMatch(/port-gate: tests red/);
  }, 120_000);

  it('returns exit 0 for a module with no ported files', () => {
    const result = runGate(['--module', 'K.10', '--base', 'HEAD']);
    expect(result.status, result.stderr || result.stdout).toBe(0);
  });

  it('reports coverage by status when called with --all', () => {
    const result = runGate(['--all', '--base', 'HEAD']);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toMatch(/\bopen\b/);
    expect(result.stdout).toMatch(/\bported\b/);
    expect(result.stdout).toMatch(/\bdeviating\b/);
  });
});

describe('shell server helper', () => {
  it('is started from the shell package and keeps the REST prefix in one constant', async () => {
    const helper = path.join(repoRoot, 'tests/helpers/shell-server.ts');
    expect(existsSync(helper), 'tests/helpers/shell-server.ts is missing').toBe(true);
    const imported = await import('../helpers/shell-server.ts');
    expect(imported.REST_PREFIX).toBe('/api/v1');
    const started = await imported.startShellServer();
    try {
      expect(started.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(started.adminToken.length).toBeGreaterThan(0);
      expect(started.restPrefix).toBe('/api/v1');
      const health = await fetch(`${started.baseUrl}/health`);
      expect(await health.text()).toBe('{"status":"healthy"}');
      const rest = await fetch(`${started.baseUrl}${started.restPrefix}`);
      expect(rest.status).toBeLessThan(500);
      await started.restart();
      const again = await fetch(`${started.baseUrl}/health`);
      expect(again.status).toBe(200);
    } finally {
      await started.stop();
    }
  });
});
