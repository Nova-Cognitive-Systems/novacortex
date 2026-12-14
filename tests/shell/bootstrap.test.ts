import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapSecrets } from '../../packages/shell/src/bootstrap/secrets.js';
import { createApp } from '../../packages/shell/src/http/app.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'nc-shell-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('first-start secrets', () => {
  it('keeps the same secret across two starts and writes files as 0600', () => {
    const dir = tempDir();
    const first = bootstrapSecrets(dir);
    const second = bootstrapSecrets(dir);

    expect(first.secret).toBe(second.secret);
    expect(first.secret.length).toBeGreaterThanOrEqual(16);
    expect(first.adminToken).toBe(second.adminToken);
    expect(first.adminToken.startsWith('nc_pat_')).toBe(true);

    const secretsPath = path.join(dir, 'secrets.json');
    const tokenPath = path.join(dir, 'admin-token');
    expect(statSync(secretsPath).mode & 0o777).toBe(0o600);
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600);

    const secrets = readFileSync(secretsPath, 'utf8');
    const tokenFile = readFileSync(tokenPath, 'utf8');
    expect(JSON.parse(secrets).secret).toBe(first.secret);
    expect(secrets).not.toContain(first.adminToken);
    expect(tokenFile).toContain(first.adminToken);
    expect(first.lines.join('\n')).toContain(first.adminToken);
    expect(second.lines.join('\n')).not.toContain(first.adminToken);
    expect(path.resolve(secretsPath).startsWith(repoRoot)).toBe(false);
  });

  it('puts the admin token only in the token file and the first start log', async () => {
    const dir = tempDir();
    const started = bootstrapSecrets(dir);
    const app = createApp();
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('missing port');
      const response = await fetch(`http://127.0.0.1:${address.port}/health`);
      const body = await response.text();
      expect(body).not.toContain(started.adminToken);
      expect(body).not.toContain(started.secret);
      expect(body).toBe('{"status":"healthy"}');
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
