import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';

const REPO = path.resolve(import.meta.dirname, '../..');
const BOOTSTRAP_PATH = path.join(REPO, 'packages/shell/src/bootstrap/secrets.ts');

const VALID_TOKEN_A = `nc_pat_${'A'.repeat(32)}`;
const VALID_TOKEN_B = `nc_pat_${'B'.repeat(32)}`;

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

  it('uses a provided admin token on first start without logging the value', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const logs: string[] = [];
    const first = mod.ensureBootstrapSecrets(dataDir, {
      adminToken: VALID_TOKEN_A,
      log: (line) => logs.push(line),
    });
    expect(first.adminToken).toBe(VALID_TOKEN_A);
    expect(first.created).toBe(true);
    expect(readFileSync(first.adminTokenPath, 'utf8').trim()).toBe(VALID_TOKEN_A);
    const logText = logs.join('\n');
    expect(logText).not.toContain(VALID_TOKEN_A);
    expect(logText).toMatch(/NOVACORTEX_ADMIN_TOKEN|not shown/i);
  });

  it('rotates the admin token when the env value changes after first start', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const first = mod.ensureBootstrapSecrets(dataDir, { adminToken: VALID_TOKEN_A });
    const secretsBefore = readFileSync(first.secretsPath, 'utf8');
    const second = mod.ensureBootstrapSecrets(dataDir, { adminToken: VALID_TOKEN_B });
    expect(second.adminToken).toBe(VALID_TOKEN_B);
    expect(readFileSync(second.adminTokenPath, 'utf8').trim()).toBe(VALID_TOKEN_B);
    expect(readFileSync(second.secretsPath, 'utf8')).toBe(secretsBefore);
    expect(second.created).toBe(false);
  });

  it('does not rotate secrets.json when only admin-token is missing', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const first = mod.ensureBootstrapSecrets(dataDir);
    const secretsBefore = readFileSync(first.secretsPath, 'utf8');
    rmSync(first.adminTokenPath);
    const second = mod.ensureBootstrapSecrets(dataDir, { adminToken: VALID_TOKEN_B });
    expect(readFileSync(second.secretsPath, 'utf8')).toBe(secretsBefore);
    expect(second.adminToken).toBe(VALID_TOKEN_B);
  });

  it('rejects an empty admin-token file', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const first = mod.ensureBootstrapSecrets(dataDir);
    writeFileSync(first.adminTokenPath, '', { mode: 0o600 });
    expect(() => mod.ensureBootstrapSecrets(dataDir)).toThrow();
  });

  it('rejects an invalid secrets.json payload', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const first = mod.ensureBootstrapSecrets(dataDir);
    writeFileSync(first.secretsPath, '{}\n', { mode: 0o600 });
    expect(() => mod.ensureBootstrapSecrets(dataDir)).toThrow();
  });

  it('tightens permissions on existing secret files', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const first = mod.ensureBootstrapSecrets(dataDir);
    chmodSync(first.secretsPath, 0o644);
    chmodSync(first.adminTokenPath, 0o644);
    mod.ensureBootstrapSecrets(dataDir);
    expect(statSync(first.secretsPath).mode & 0o777).toBe(0o600);
    expect(statSync(first.adminTokenPath).mode & 0o777).toBe(0o600);
  });

  it('places the generated admin token in the file and exactly once in the start log', async () => {
    const mod = await loadBootstrap();
    const dataDir = freshDataDir();
    const logs: string[] = [];
    const { adminToken, adminTokenPath } = mod.ensureBootstrapSecrets(dataDir, {
      log: (line) => logs.push(line),
    });

    expect(adminToken).toMatch(/^nc_pat_[A-Za-z0-9_-]{32,}$/);
    expect(readFileSync(adminTokenPath, 'utf8').trim()).toBe(adminToken);
    const logText = logs.join('\n');
    expect(logText).toContain(adminToken);
    expect(logText.split(adminToken).length - 1).toBe(1);
  });
});