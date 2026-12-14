import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapSecrets } from '../../packages/shell/src/bootstrap/secrets.js';
import { createApp } from '../../packages/shell/src/http/app.js';

const ENV_TOKEN = 'nc_pat_env-token-value1';
const ROTATED_TOKEN = 'nc_pat_rot-token-value1';
const FILE_TOKEN = 'nc_pat_file-token-value1';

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

  it('uses an environment token on first start and does not print that token', () => {
    const dir = tempDir();
    chmodSync(dir, 0o755);
    const started = bootstrapSecrets(dir, ENV_TOKEN);
    expect(started.adminToken).toBe(ENV_TOKEN);
    expect(readFileSync(path.join(dir, 'admin-token'), 'utf8')).toContain(ENV_TOKEN);
    expect(started.lines.join('\n')).not.toContain(ENV_TOKEN);
    expect(started.lines.join('\n')).toMatch(/environment/);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readdirSync(dir).some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('replaces an existing token when the environment sets a new one', () => {
    const dir = tempDir();
    const first = bootstrapSecrets(dir);
    const second = bootstrapSecrets(dir, ROTATED_TOKEN);
    const tokenPath = path.join(dir, 'admin-token');
    expect(second.secret).toBe(first.secret);
    expect(second.adminToken).toBe(ROTATED_TOKEN);
    expect(second.adminToken).not.toBe(first.adminToken);
    expect(readFileSync(tokenPath, 'utf8').trim()).toBe(ROTATED_TOKEN);
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
    expect(second.lines.join('\n')).not.toContain(ROTATED_TOKEN);
    expect(second.lines.join('\n')).toMatch(/environment/);
  });

  it('rejects a short or wrongly shaped environment token', () => {
    const dir = tempDir();
    expect(() => bootstrapSecrets(dir, 'x')).toThrow(/not a valid admin token/);
    expect(() => bootstrapSecrets(dir, 'nc_pat_short')).toThrow(/not a valid admin token/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('rejects an empty token file and a secrets file without a secret', () => {
    const dir = tempDir();
    const secretsPath = path.join(dir, 'secrets.json');
    const tokenPath = path.join(dir, 'admin-token');
    writeFileSync(secretsPath, `${JSON.stringify({ secret: randomBytes(32).toString('base64url') })}\n`);
    writeFileSync(tokenPath, '\n');
    expect(() => bootstrapSecrets(dir)).toThrow(/admin-token is not a valid token/);

    writeFileSync(secretsPath, '{}\n');
    writeFileSync(tokenPath, `${FILE_TOKEN}\n`);
    let message = '';
    try {
      bootstrapSecrets(dir);
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toMatch(/does not contain a valid secret/);
    expect(message).not.toContain('{}');
  });

  it('rejects malformed secrets without quoting the file', () => {
    const dir = tempDir();
    const payload = 'zzzz-not-json';
    writeFileSync(path.join(dir, 'secrets.json'), payload);
    let message = '';
    try {
      bootstrapSecrets(dir);
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toMatch(/not valid JSON/);
    expect(message).not.toContain(payload);
  });

  it('tightens existing secret files to 0600', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    const secretsPath = path.join(dir, 'secrets.json');
    const tokenPath = path.join(dir, 'admin-token');
    writeFileSync(secretsPath, `${JSON.stringify({ secret })}\n`, { mode: 0o644 });
    writeFileSync(tokenPath, `${FILE_TOKEN}\n`, { mode: 0o644 });
    const started = bootstrapSecrets(dir);
    expect(started.secret).toBe(secret);
    expect(started.adminToken).toBe(FILE_TOKEN);
    expect(statSync(secretsPath).mode & 0o777).toBe(0o600);
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
  });
});
