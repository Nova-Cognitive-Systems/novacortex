import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';

const REPO = path.resolve(import.meta.dirname, '../..');
const BOOTSTRAP_PATH = path.join(REPO, 'packages/shell/src/bootstrap/secrets.ts');

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function freshDataDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'nc-shell-data-'));
  tempDirs.push(dir);
  return dir;
}

async function loadBootstrap() {
  if (!existsSync(BOOTSTRAP_PATH)) {
    expect.fail('packages/shell/src/bootstrap/secrets.ts is not implemented yet');
  }
  return import(pathToFileURL(BOOTSTRAP_PATH).href) as Promise<{
    ensureBootstrapSecrets: (
      dataDir: string,
      options?: { log?: (line: string) => void; adminToken?: string },
    ) => {
      adminToken: string;
      secretsPath: string;
      adminTokenPath: string;
      created: boolean;
    };
  }>;
}

describe('shell bootstrap secrets', () => {
  it('persists the same secrets on two starts', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const logs: string[] = [];
    const first = mod.ensureBootstrapSecrets(dataDir, { log: (line) => logs.push(line) });
    const second = mod.ensureBootstrapSecrets(dataDir, { log: (line) => logs.push(line) });

    expect(second.adminToken).toBe(first.adminToken);
    expect(readFileSync(first.secretsPath, 'utf8')).toBe(readFileSync(second.secretsPath, 'utf8'));
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
  });

  it('writes secrets files with mode 0600', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const { secretsPath, adminTokenPath } = mod.ensureBootstrapSecrets(dataDir);

    for (const file of [secretsPath, adminTokenPath]) {
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, 'utf8').length).toBeGreaterThan(0);
      const statMode = statSync(file).mode & 0o777;
      expect(statMode).toBe(0o600);
    }
  });

  it('uses a provided admin token on first start instead of generating one', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const preset = 'nc_pat_from_env_config_value';
    const logs: string[] = [];
    const first = mod.ensureBootstrapSecrets(dataDir, {
      adminToken: preset,
      log: (line) => logs.push(line),
    });
    expect(first.adminToken).toBe(preset);
    expect(first.created).toBe(true);
    expect(readFileSync(first.adminTokenPath, 'utf8').trim()).toBe(preset);
    expect(logs.join('\n')).toContain(preset);
    const second = mod.ensureBootstrapSecrets(dataDir, { adminToken: 'nc_pat_other' });
    expect(second.adminToken).toBe(preset);
    expect(second.created).toBe(false);
  });

  it('places the admin token only in the file and the start log', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const logs: string[] = [];
    const { adminToken, adminTokenPath } = mod.ensureBootstrapSecrets(dataDir, {
      log: (line) => logs.push(line),
    });

    expect(adminToken).toMatch(/^nc_pat_[A-Za-z0-9_-]+$/);
    expect(readFileSync(adminTokenPath, 'utf8').trim()).toBe(adminToken);
    const logText = logs.join('\n');
    expect(logText).toContain(adminToken);
    expect(logText.split(adminToken).length - 1).toBe(1);
  });
});