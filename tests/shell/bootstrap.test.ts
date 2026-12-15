import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapSecrets } from '../../packages/shell/src/bootstrap/secrets.js';
import { createApp } from '../../packages/shell/src/http/app.js';

const require = createRequire(import.meta.url);
const nodeFs = require('node:fs') as typeof import('node:fs');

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

function restoreFs(original: {
  appendFileSync: typeof nodeFs.appendFileSync;
  copyFileSync: typeof nodeFs.copyFileSync;
  linkSync: typeof nodeFs.linkSync;
  openSync: typeof nodeFs.openSync;
  renameSync: typeof nodeFs.renameSync;
  writeFileSync: typeof nodeFs.writeFileSync;
}): void {
  nodeFs.appendFileSync = original.appendFileSync;
  nodeFs.copyFileSync = original.copyFileSync;
  nodeFs.linkSync = original.linkSync;
  nodeFs.openSync = original.openSync;
  nodeFs.renameSync = original.renameSync;
  nodeFs.writeFileSync = original.writeFileSync;
  syncBuiltinESMExports();
}

function trackCreates<T>(dir: string, created: string[], run: () => T): T {
  const note = (file: unknown) => {
    if (typeof file !== 'string') return;
    const resolved = path.resolve(file);
    if (resolved !== dir && !resolved.startsWith(`${dir}${path.sep}`)) return;
    created.push(path.basename(resolved));
  };
  const original = {
    appendFileSync: nodeFs.appendFileSync,
    copyFileSync: nodeFs.copyFileSync,
    linkSync: nodeFs.linkSync,
    openSync: nodeFs.openSync,
    renameSync: nodeFs.renameSync,
    writeFileSync: nodeFs.writeFileSync,
  };
  nodeFs.writeFileSync = ((file, data, options) => {
    note(file);
    return original.writeFileSync(file, data, options);
  }) as typeof nodeFs.writeFileSync;
  nodeFs.appendFileSync = ((file, data, options) => {
    note(file);
    return original.appendFileSync(file, data, options);
  }) as typeof nodeFs.appendFileSync;
  nodeFs.copyFileSync = ((source, destination, mode) => {
    note(destination);
    return original.copyFileSync(source, destination, mode);
  }) as typeof nodeFs.copyFileSync;
  nodeFs.linkSync = ((existing, destination) => {
    note(destination);
    return original.linkSync(existing, destination);
  }) as typeof nodeFs.linkSync;
  nodeFs.renameSync = ((oldPath, newPath) => {
    note(newPath);
    return original.renameSync(oldPath, newPath);
  }) as typeof nodeFs.renameSync;
  nodeFs.openSync = ((file, flags, mode) => {
    const flag = typeof flags === 'string' ? flags : '';
    if (flag.includes('w') || flag.includes('a') || flag.includes('x')) note(file);
    return original.openSync(file, flags, mode);
  }) as typeof nodeFs.openSync;
  syncBuiltinESMExports();
  try {
    return run();
  } finally {
    restoreFs(original);
  }
}

function withLinkError<T>(code: string, run: () => T): T {
  const original = nodeFs.linkSync;
  nodeFs.linkSync = (() => {
    const error = new Error(`${code}: operation not permitted, link`) as NodeJS.ErrnoException;
    error.code = code;
    throw error;
  }) as typeof nodeFs.linkSync;
  syncBuiltinESMExports();
  try {
    return run();
  } finally {
    nodeFs.linkSync = original;
    syncBuiltinESMExports();
  }
}

type SecretStatKind = 'wide' | 'unverifiable' | 'throw';

function isSecretFile(file: unknown): boolean {
  if (typeof file !== 'string') return false;
  const base = path.basename(file);
  return base === 'secrets.json' || base === 'admin-token';
}

function withSecretStat<T>(kind: SecretStatKind, run: () => T): T {
  const originalStat = nodeFs.statSync;
  const originalChmod = nodeFs.chmodSync;
  if (kind === 'wide') {
    nodeFs.chmodSync = (() => undefined) as typeof nodeFs.chmodSync;
  }
  nodeFs.statSync = ((file: unknown, options?: unknown) => {
    if (isSecretFile(file) && kind === 'throw') {
      const error = new Error('EIO: stat failed') as NodeJS.ErrnoException;
      error.code = 'EIO';
      throw error;
    }
    const info = options === undefined
      ? originalStat(file as never)
      : originalStat(file as never, options as never);
    if (!isSecretFile(file)) return info;
    const reported = kind === 'wide' ? ((info.mode & ~0o777) | 0o777) : undefined;
    return new Proxy(info, {
      get(target, prop, receiver) {
        if (prop === 'mode') return reported;
        return Reflect.get(target, prop, receiver);
      },
    });
  }) as typeof nodeFs.statSync;
  syncBuiltinESMExports();
  try {
    return run();
  } finally {
    nodeFs.statSync = originalStat;
    nodeFs.chmodSync = originalChmod;
    syncBuiltinESMExports();
  }
}

function captureFailure(run: () => void): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

function failTempWrite(run: () => void): void {
  const original = nodeFs.writeFileSync;
  nodeFs.writeFileSync = ((file, data, options) => {
    if (typeof file === 'string' && file.endsWith('.tmp')) {
      original(file, '', options);
      const error = new Error('ENOSPC: no space left on device, write') as NodeJS.ErrnoException;
      error.code = 'ENOSPC';
      throw error;
    }
    return original(file, data, options);
  }) as typeof nodeFs.writeFileSync;
  syncBuiltinESMExports();
  try {
    run();
  } finally {
    nodeFs.writeFileSync = original;
    syncBuiltinESMExports();
  }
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

  it('does not create a file when the secret and the token already exist', () => {
    const dir = tempDir();
    const first = bootstrapSecrets(dir);
    const created: string[] = [];
    const second = trackCreates(dir, created, () => bootstrapSecrets(dir));
    expect(second.secret).toBe(first.secret);
    expect(second.adminToken).toBe(first.adminToken);
    expect(second.lines.join('\n')).not.toContain(first.adminToken);
    expect(created).toEqual([]);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('removes the temporary secret file when the write fails', () => {
    const dir = tempDir();
    expect(() => failTempWrite(() => bootstrapSecrets(dir))).toThrow(/ENOSPC/);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
    expect(readdirSync(dir)).not.toContain('secrets.json');
  });

  it('removes the temporary token file when writing the environment token fails', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    expect(() => failTempWrite(() => bootstrapSecrets(dir, ENV_TOKEN))).toThrow(/ENOSPC/);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
    expect(readdirSync(dir)).not.toContain('admin-token');
    expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(secret);
  });

  it('creates the secret and the token when hard links are refused', () => {
    for (const code of ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']) {
      const dir = tempDir();
      const first = withLinkError(code, () => bootstrapSecrets(dir));
      const secretsPath = path.join(dir, 'secrets.json');
      const tokenPath = path.join(dir, 'admin-token');
      expect(JSON.parse(readFileSync(secretsPath, 'utf8')).secret).toBe(first.secret);
      expect(readFileSync(tokenPath, 'utf8').trim()).toBe(first.adminToken);
      expect(statSync(secretsPath).mode & 0o777).toBe(0o600);
      expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
      expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
      const second = withLinkError(code, () => bootstrapSecrets(dir));
      expect(second.secret).toBe(first.secret);
      expect(second.adminToken).toBe(first.adminToken);
      expect(second.lines.join('\n')).not.toContain(first.adminToken);
    }

    const dir = tempDir();
    const started = withLinkError('EPERM', () => bootstrapSecrets(dir, ENV_TOKEN));
    expect(started.adminToken).toBe(ENV_TOKEN);
    expect(readFileSync(path.join(dir, 'admin-token'), 'utf8')).toContain(ENV_TOKEN);
    expect(started.lines.join('\n')).not.toContain(ENV_TOKEN);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });
});

describe('secret file mode', () => {
  it('refuses to start when chmod does not leave a secret file at 0600', () => {
    const dir = tempDir();
    const message = captureFailure(() => withSecretStat('wide', () => bootstrapSecrets(dir)));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('secrets.json');
    expect(message).toContain('0777');
    expect(message).toContain('0600');
    expect(message).toContain('NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS');
    expect(message).not.toContain(dir);
    const stored = JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret as string;
    expect(stored.length).toBeGreaterThan(0);
    expect(message).not.toContain(stored);
  });

  it('refuses to start when the secret file mode cannot be verified', () => {
    for (const kind of ['unverifiable', 'throw'] as const) {
      const dir = tempDir();
      const secret = randomBytes(32).toString('base64url');
      writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o644 });
      writeFileSync(path.join(dir, 'admin-token'), `${FILE_TOKEN}\n`, { mode: 0o644 });
      const message = captureFailure(() => withSecretStat(kind, () => bootstrapSecrets(dir)));
      expect(message, kind).toMatch(/refusing to start/);
      expect(message, kind).toContain('unverifiable');
      expect(message, kind).toContain('secrets.json');
      expect(message, kind).not.toContain(secret);
      expect(message, kind).not.toContain(FILE_TOKEN);
      expect(message, kind).not.toContain(dir);
      expect(message, kind).not.toContain('EIO');
    }
  });

  it('warns and starts when NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS is 1', () => {
    const dir = tempDir();
    const env = { NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' };
    const started = withSecretStat('wide', () => bootstrapSecrets(dir, undefined, env));
    const warnings = started.lines.filter((line) => line.startsWith('WARNING:'));
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.some((line) => line.includes('secrets.json') && line.includes('0777'))).toBe(true);
    expect(warnings.some((line) => line.includes('admin-token') && line.includes('0777'))).toBe(true);
    for (const line of warnings) {
      expect(line).not.toContain(started.secret);
      expect(line).not.toContain(started.adminToken);
      expect(line).not.toContain(dir);
    }
    const again = withSecretStat('wide', () => bootstrapSecrets(dir, undefined, env));
    expect(again.secret).toBe(started.secret);
    expect(again.adminToken).toBe(started.adminToken);
    const againWarnings = again.lines.filter((line) => line.startsWith('WARNING:'));
    expect(againWarnings.some((line) => line.includes('secrets.json'))).toBe(true);
    expect(again.lines.join('\n')).not.toContain(again.adminToken);
    expect(again.lines.join('\n')).not.toContain(again.secret);

    const healthy = tempDir();
    const quiet = bootstrapSecrets(healthy, undefined, env);
    expect(quiet.lines.some((line) => line.startsWith('WARNING:') || line.includes('ignored'))).toBe(false);
  });

  it('ignores every NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS value other than 1', () => {
    for (const value of ['true', 'yes', '0', ' 1', '']) {
      const dir = tempDir();
      const message = captureFailure(() => withSecretStat('wide', () => bootstrapSecrets(dir, undefined, {
        NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: value,
      })));
      expect(message, JSON.stringify(value)).toMatch(/refusing to start/);
      expect(message, JSON.stringify(value)).toMatch(/ignored/);
      expect(message, JSON.stringify(value)).not.toContain(dir);
      if (value === 'true' || value === 'yes') {
        expect(message, JSON.stringify(value)).not.toContain(value);
      }
    }

    const dir = tempDir();
    const started = bootstrapSecrets(dir, undefined, {
      NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: 'yes',
    });
    const ignore = started.lines.find((line) => line.includes('ignored')) ?? '';
    expect(ignore).toContain('NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS');
    expect(ignore).toMatch(/ignored/);
    expect(ignore).not.toContain('yes');
    expect(ignore).not.toContain(started.secret);
    expect(ignore).not.toContain(started.adminToken);
    expect(started.lines.some((line) => line.startsWith('WARNING:'))).toBe(false);
  });

  it('keeps secret contents out of a permission failure', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o644 });
    writeFileSync(path.join(dir, 'admin-token'), `${FILE_TOKEN}\n`, { mode: 0o644 });
    const message = captureFailure(() => withSecretStat('wide', () => bootstrapSecrets(dir, undefined, {
      NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: secret,
    })));
    expect(message).toMatch(/refusing to start/);
    expect(message).toMatch(/ignored/);
    expect(message).toContain('secrets.json');
    expect(message).not.toContain(secret);
    expect(message).not.toContain(FILE_TOKEN);
    expect(message).not.toContain(dir);
  });
});

// Keep in step with SHUTDOWN_GRACE_MS in packages/shell/src/main.ts.
const SHUTDOWN_GRACE_MS = 1_000;
const SHUTDOWN_MARGIN_MS = 2_500;
const SHUTDOWN_FIXTURE_TOKEN = 'nc_pat_shutdown-fixture1';
const RACE_PEERS = 2;
const RACE_ROUNDS = 8;

const shellEntry = path.join(repoRoot, 'packages/shell/dist/main.js');
const secretsEntry = path.join(repoRoot, 'packages/shell/dist/bootstrap/secrets.js');
const tscEntry = path.join(repoRoot, 'node_modules/typescript/lib/tsc.js');

function buildShell(): void {
  execFileSync(process.execPath, [tscEntry, '-p', 'packages/shell/tsconfig.json', '--pretty', 'false'], {
    cwd: repoRoot,
    stdio: 'pipe',
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function waitUntilHealthy(port: number): Promise<void> {
  const deadline = Date.now() + 3_000;
  const once = (): Promise<void> => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path: '/health', agent: false }, (res) => {
      res.resume();
      res.on('end', () => {
        if (res.statusCode === 200) resolve();
        else reject(new Error(`status ${res.statusCode ?? 0}`));
      });
    });
    req.once('error', reject);
    req.end();
  });
  return (async () => {
    let last = 'not started';
    while (Date.now() < deadline) {
      try {
        await once();
        return;
      } catch (error) {
        last = error instanceof Error ? error.message : 'error';
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    throw new Error(`server did not become healthy: ${last}`);
  })();
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<{ code: number | null; signal: NodeJS.Signals | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { code: number | null; signal: NodeJS.Signals | null; timedOut: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ code: null, signal: 'SIGKILL', timedOut: true });
    }, timeoutMs);
    child.once('close', (code, signal) => finish({ code, signal, timedOut: false }));
  });
}

describe('shutdown deadline', () => {
  beforeAll(buildShell);

  it('exits 0 within the grace period when a request is half open, and a second SIGTERM does not throw', async () => {
    const dataDir = tempDir();
    const port = await freePort();
    const child = spawn(process.execPath, [shellEntry, 'serve'], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '',
        NOVACORTEX_DATA_DIR: dataDir,
        NOVACORTEX_PORT: String(port),
        NOVACORTEX_ADMIN_TOKEN: SHUTDOWN_FIXTURE_TOKEN,
      },
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    let socket: net.Socket | undefined;
    try {
      await waitUntilHealthy(port);
      socket = await new Promise((resolve, reject) => {
        const opened = net.connect(port, '127.0.0.1', () => {
          opened.write('GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\n');
          resolve(opened);
        });
        opened.once('error', reject);
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const deadline = SHUTDOWN_GRACE_MS + SHUTDOWN_MARGIN_MS;
      const started = Date.now();
      const exited = waitForExit(child, deadline);
      child.kill('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 40));
      child.kill('SIGTERM');
      const outcome = await exited;
      const elapsed = Date.now() - started;
      expect(outcome.timedOut, 'shutdown exceeded the grace period').toBe(false);
      expect(outcome.signal).toBeNull();
      expect(outcome.code).toBe(0);
      expect(elapsed).toBeGreaterThanOrEqual(SHUTDOWN_GRACE_MS - 250);
      expect(elapsed).toBeLessThan(deadline);
      expect(/ERR_SERVER_NOT_RUNNING|uncaught|Uncaught/i.test(stderr)).toBe(false);
    } finally {
      socket?.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });
});

const RACE_PRELOAD = `
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

const peers = Number(process.env.NC_RACE_PEERS || '0');
const barrierDir = process.env.NC_RACE_BARRIER || '';
const methods = ['accessSync', 'appendFileSync', 'copyFileSync', 'existsSync', 'linkSync', 'lstatSync', 'openSync', 'readFileSync', 'renameSync', 'statSync', 'writeFileSync'];
if (peers > 1 && barrierDir) {
  const originals = {};
  const seen = new Set();
  const targetName = (args) => {
    let found = '';
    const limit = Math.min(args.length, 2);
    for (let index = 0; index < limit; index += 1) {
      const value = args[index];
      if (typeof value !== 'string' || value.includes('\\n') || value.length > 4096) continue;
      const name = path.basename(value);
      if (name === 'secrets.json' || name === 'admin-token') found = name;
    }
    return found;
  };
  for (const method of methods) originals[method] = fs[method];
  for (const method of methods) {
    fs[method] = function (...args) {
      const name = targetName(args);
      if (!name || seen.has(name)) return originals[method].apply(this, args);
      seen.add(name);
      const id = String(process.pid) + '.' + Math.random().toString(16).slice(2);
      fs.mkdirSync(barrierDir, { recursive: true });
      const count = (prefix) => fs.readdirSync(barrierDir).filter((entry) => entry.startsWith(prefix)).length;
      fs.writeFileSync(path.join(barrierDir, 'arrive.' + name + '.' + id), '1');
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && count('arrive.' + name + '.') < peers) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
      }
      let thrown;
      let result;
      try {
        result = originals[method].apply(this, args);
      } catch (error) {
        thrown = error;
      }
      fs.writeFileSync(path.join(barrierDir, 'seen.' + name + '.' + id), '1');
      while (Date.now() < deadline && count('seen.' + name + '.') < peers) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
      }
      if (thrown) throw thrown;
      return result;
    };
  }
  if (process.env.NC_LINK_ERROR) {
    const code = process.env.NC_LINK_ERROR;
    fs.linkSync = function () {
      const error = new Error(code + ': operation not permitted, link');
      error.code = code;
      throw error;
    };
  }
  syncBuiltinESMExports();
}
`;

interface RaceReport {
  secret: string;
  adminToken: string;
  generated: number;
}

function parseRaceReport(stdout: string): RaceReport | null {
  try {
    const parsed = JSON.parse(stdout) as Partial<RaceReport>;
    if (typeof parsed.secret !== 'string' || typeof parsed.adminToken !== 'string' || typeof parsed.generated !== 'number') {
      return null;
    }
    return { secret: parsed.secret, adminToken: parsed.adminToken, generated: parsed.generated };
  } catch {
    return null;
  }
}

describe('concurrent first start', () => {
  beforeAll(buildShell);

  it('keeps one secret and one token for parallel first starts, and prints a generated token once', async () => {
    const dir = tempDir();
    const dataDir = path.join(dir, 'data');
    const barrierDir = path.join(dir, 'barrier');
    const preload = path.join(dir, 'preload.mjs');
    const runner = path.join(dir, 'runner.mjs');
    writeFileSync(preload, RACE_PRELOAD);
    writeFileSync(runner, `
      import { bootstrapSecrets } from ${JSON.stringify(secretsEntry)};
      const result = bootstrapSecrets(process.env.NC_DATA_DIR);
      const generated = result.lines.filter((line) => line.startsWith('admin token:')).length;
      process.stdout.write(JSON.stringify({ secret: result.secret, adminToken: result.adminToken, generated }));
    `);

    const startPeer = (): Promise<{ code: number | null; report: RaceReport | null; stderr: string }> => new Promise((resolve) => {
      const child = spawn(process.execPath, ['--import', preload, runner], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH ?? '',
          NC_DATA_DIR: dataDir,
          NC_RACE_PEERS: String(RACE_PEERS),
          NC_RACE_BARRIER: barrierDir,
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.once('close', (code) => resolve({ code, report: parseRaceReport(stdout), stderr }));
    });

    let failures = 0;
    let detail = '';
    for (let round = 0; round < RACE_ROUNDS; round += 1) {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(barrierDir, { recursive: true, force: true });
      mkdirSync(dataDir, { mode: 0o700 });
      mkdirSync(barrierDir);
      const peers = await Promise.all(Array.from({ length: RACE_PEERS }, () => startPeer()));
      const reports = peers.map((peer) => peer.report);
      const secretsPath = path.join(dataDir, 'secrets.json');
      const tokenPath = path.join(dataDir, 'admin-token');
      const marks = readdirSync(barrierDir);
      const secretsArrived = marks.filter((entry) => entry.startsWith('arrive.secrets.json.')).length;
      const tokensArrived = marks.filter((entry) => entry.startsWith('arrive.admin-token.')).length;
      let agreed = false;
      let generated = -1;
      let modesOk = false;
      if (peers.every((peer) => peer.code === 0) && reports.every((report) => report !== null)) {
        const fileSecret = JSON.parse(readFileSync(secretsPath, 'utf8')).secret as string;
        const fileToken = readFileSync(tokenPath, 'utf8').trim();
        agreed = reports.every((report) => report?.secret === fileSecret && report.adminToken === fileToken);
        generated = reports.reduce((sum, report) => sum + (report?.generated ?? 0), 0);
        modesOk = (statSync(secretsPath).mode & 0o777) === 0o600 && (statSync(tokenPath).mode & 0o777) === 0o600;
      }
      if (!agreed || generated !== 1 || !modesOk || secretsArrived < RACE_PEERS || tokensArrived < RACE_PEERS) {
        failures += 1;
        if (!detail) {
          detail = `round ${round}: secretsArrived=${secretsArrived} tokensArrived=${tokensArrived} stderr=${peers.map((peer) => peer.stderr).join(' | ')}`;
        }
      }
    }
    expect(failures, detail || 'parallel first starts did not share one file-backed secret and token').toBe(0);
  });

  it('keeps one secret when hard links are refused', async () => {
    const dir = tempDir();
    const dataDir = path.join(dir, 'data');
    const barrierDir = path.join(dir, 'barrier');
    const preload = path.join(dir, 'preload.mjs');
    const runner = path.join(dir, 'runner.mjs');
    writeFileSync(preload, RACE_PRELOAD);
    writeFileSync(runner, `
      import { bootstrapSecrets } from ${JSON.stringify(secretsEntry)};
      const result = bootstrapSecrets(process.env.NC_DATA_DIR);
      const generated = result.lines.filter((line) => line.startsWith('admin token:')).length;
      process.stdout.write(JSON.stringify({ secret: result.secret, adminToken: result.adminToken, generated }));
    `);
    mkdirSync(dataDir, { mode: 0o700 });
    mkdirSync(barrierDir);
    const peers = await Promise.all(Array.from({ length: RACE_PEERS }, () => new Promise<{ code: number | null; report: RaceReport | null; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, ['--import', preload, runner], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH ?? '',
          NC_DATA_DIR: dataDir,
          NC_RACE_PEERS: String(RACE_PEERS),
          NC_RACE_BARRIER: barrierDir,
          NC_LINK_ERROR: 'EPERM',
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.once('close', (code) => resolve({ code, report: parseRaceReport(stdout), stderr }));
    })));
    const detail = peers.map((peer) => peer.stderr).join(' | ');
    expect(peers.every((peer) => peer.code === 0), detail).toBe(true);
    const secretsPath = path.join(dataDir, 'secrets.json');
    const tokenPath = path.join(dataDir, 'admin-token');
    const fileSecret = JSON.parse(readFileSync(secretsPath, 'utf8')).secret as string;
    const fileToken = readFileSync(tokenPath, 'utf8').trim();
    expect(peers.every((peer) => peer.report?.secret === fileSecret && peer.report.adminToken === fileToken)).toBe(true);
    expect(peers.reduce((sum, peer) => sum + (peer.report?.generated ?? 0), 0)).toBe(1);
    expect(statSync(secretsPath).mode & 0o777).toBe(0o600);
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
    expect(readdirSync(dataDir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });
});
