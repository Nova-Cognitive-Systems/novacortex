import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapSecrets } from '../../packages/shell/src/bootstrap/secrets.js';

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

function isNamedSecret(file: unknown, name: string): boolean {
  if (typeof file !== 'string') return false;
  const base = path.basename(file);
  return base === name || base.startsWith(`${name}.`);
}

function isSecretFile(file: unknown): boolean {
  return isNamedSecret(file, 'secrets.json') || isNamedSecret(file, 'admin-token');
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

function octalMode(mode: number): string {
  return `0${mode.toString(8).padStart(3, '0')}`;
}

function secretBase(file: unknown): string {
  return typeof file === 'string' ? path.basename(file) : '';
}

function statInfo(
  original: typeof nodeFs.statSync,
  file: unknown,
  options?: unknown,
): ReturnType<typeof nodeFs.statSync> {
  return options === undefined
    ? original(file as never)
    : original(file as never, options as never);
}

function proxyStat(
  info: ReturnType<typeof nodeFs.statSync>,
  patch: { mode?: number; uid?: number },
): ReturnType<typeof nodeFs.statSync> {
  return new Proxy(info, {
    get(target, prop, receiver) {
      if (prop === 'mode' && patch.mode !== undefined) return (target.mode & ~0o777) | patch.mode;
      if (prop === 'uid' && patch.uid !== undefined) return patch.uid;
      return Reflect.get(target, prop, receiver);
    },
  });
}

function withPatchedStat<T>(
  match: (file: unknown) => { mode?: number; uid?: number; ignoreChmod?: boolean } | undefined,
  run: () => T,
): T {
  const originalStat = nodeFs.statSync;
  const originalChmod = nodeFs.chmodSync;
  nodeFs.chmodSync = ((file, mode) => {
    if (match(file)?.ignoreChmod) return undefined;
    return originalChmod(file, mode);
  }) as typeof nodeFs.chmodSync;
  nodeFs.statSync = ((file: unknown, options?: unknown) => {
    const info = statInfo(originalStat, file, options);
    const patch = match(file);
    if (!patch || (patch.mode === undefined && patch.uid === undefined)) return info;
    return proxyStat(info, patch);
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

function withReportedFileMode<T>(mode: number, run: () => T): T {
  return withPatchedStat((file) => (isSecretFile(file) ? { mode, ignoreChmod: true } : undefined), run);
}

function withOneFileMode<T>(name: string, mode: number, run: () => T): T {
  return withPatchedStat((file) => (isNamedSecret(file, name) ? { mode, ignoreChmod: true } : undefined), run);
}

function withFileUid<T>(name: string, uid: number, run: () => T): T {
  return withPatchedStat((file) => (isNamedSecret(file, name) ? { uid } : undefined), run);
}

function samePath(file: unknown, dir: string): boolean {
  return typeof file === 'string' && path.resolve(file) === path.resolve(dir);
}

function withDirectoryMode<T>(dir: string, mode: number, run: () => T): T {
  return withPatchedStat((file) => (samePath(file, dir) ? { mode, ignoreChmod: true } : undefined), run);
}

function withDirectoryUid<T>(dir: string, uid: number, run: () => T): T {
  return withPatchedStat((file) => (samePath(file, dir) ? { uid } : undefined), run);
}

function withRecordedDirectoryChmod<T>(dir: string, uid: number, run: () => T): { result: T; directoryChmods: number } {
  const originalStat = nodeFs.statSync;
  const originalChmod = nodeFs.chmodSync;
  let directoryChmods = 0;
  nodeFs.chmodSync = ((file, mode) => {
    if (samePath(file, dir)) directoryChmods += 1;
    return originalChmod(file, mode);
  }) as typeof nodeFs.chmodSync;
  nodeFs.statSync = ((file: unknown, options?: unknown) => {
    const info = statInfo(originalStat, file, options);
    if (samePath(file, dir)) return proxyStat(info, { uid });
    return info;
  }) as typeof nodeFs.statSync;
  syncBuiltinESMExports();
  try {
    return { result: run(), directoryChmods };
  } finally {
    nodeFs.statSync = originalStat;
    nodeFs.chmodSync = originalChmod;
    syncBuiltinESMExports();
  }
}

function withChmodRejected<T>(wideSecrets: boolean, run: () => T): T {
  const originalStat = nodeFs.statSync;
  const originalChmod = nodeFs.chmodSync;
  nodeFs.chmodSync = ((file) => {
    const error = new Error(`EPERM: operation not permitted, chmod '${String(file)}'`) as NodeJS.ErrnoException;
    error.code = 'EPERM';
    error.path = String(file);
    throw error;
  }) as typeof nodeFs.chmodSync;
  nodeFs.statSync = ((file: unknown, options?: unknown) => {
    const info = statInfo(originalStat, file, options);
    if (wideSecrets && isSecretFile(file)) return proxyStat(info, { mode: 0o777 });
    return info;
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

function plantPeerToken(dir: string, token: string, run: () => void): void {
  const original = nodeFs.writeFileSync;
  const tokenPath = path.join(dir, 'admin-token');
  nodeFs.writeFileSync = ((file, data, options) => {
    if (typeof file === 'string' && path.basename(file).startsWith('admin-token.') && file.endsWith('.tmp')) {
      original(tokenPath, `${token}\n`, { mode: 0o600 });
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

function otherUid(): number {
  const current = typeof process.getuid === 'function' ? process.getuid() : 0;
  return current + 1;
}

function withoutProcessUid<T>(run: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'getuid');
  Object.defineProperty(process, 'getuid', { configurable: true, writable: true, value: undefined });
  try {
    return run();
  } finally {
    if (descriptor) Object.defineProperty(process, 'getuid', descriptor);
  }
}

function captureWrittenSecret(run: () => void): { message: string; secret: string } {
  const original = nodeFs.writeFileSync;
  let secret = '';
  nodeFs.writeFileSync = ((file, data, options) => {
    if (typeof file === 'string' && file.includes(`${path.sep}secrets.json.`) && typeof data === 'string') {
      try {
        const parsed = JSON.parse(data) as { secret?: unknown };
        if (typeof parsed.secret === 'string') secret = parsed.secret;
      } catch {
        // Permission failures must not depend on the body parsing here.
      }
    }
    return original(file, data, options);
  }) as typeof nodeFs.writeFileSync;
  syncBuiltinESMExports();
  try {
    return { message: captureFailure(run), secret };
  } finally {
    nodeFs.writeFileSync = original;
    syncBuiltinESMExports();
  }
}

function withRejectedWinner<T>(dir: string, secret: string, run: () => T): T {
  const originalLink = nodeFs.linkSync;
  const originalStat = nodeFs.statSync;
  const originalRead = nodeFs.readFileSync;
  let planted = false;
  let reads = 0;
  nodeFs.linkSync = ((existing, destination) => {
    if (!planted && secretBase(destination) === 'secrets.json') {
      planted = true;
      writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
      const error = new Error('EEXIST: file already exists, link') as NodeJS.ErrnoException;
      error.code = 'EEXIST';
      throw error;
    }
    return originalLink(existing, destination);
  }) as typeof nodeFs.linkSync;
  nodeFs.readFileSync = ((file, options) => {
    const result = options === undefined
      ? originalRead(file as never)
      : originalRead(file as never, options as never);
    if (secretBase(file) === 'secrets.json') reads += 1;
    return result;
  }) as typeof nodeFs.readFileSync;
  nodeFs.statSync = ((file: unknown, options?: unknown) => {
    const info = statInfo(originalStat, file, options);
    if (secretBase(file) === 'secrets.json' && reads <= 1) return proxyStat(info, { mode: 0o777 });
    return info;
  }) as typeof nodeFs.statSync;
  syncBuiltinESMExports();
  try {
    return run();
  } finally {
    nodeFs.linkSync = originalLink;
    nodeFs.statSync = originalStat;
    nodeFs.readFileSync = originalRead;
    syncBuiltinESMExports();
  }
}

async function withWideStat<T>(run: () => Promise<T>): Promise<T> {
  const originalStat = nodeFs.statSync;
  const originalChmod = nodeFs.chmodSync;
  nodeFs.chmodSync = (() => undefined) as typeof nodeFs.chmodSync;
  nodeFs.statSync = ((file: unknown, options?: unknown) => {
    const info = statInfo(originalStat, file, options);
    if (!isSecretFile(file)) return info;
    return proxyStat(info, { mode: 0o777 });
  }) as typeof nodeFs.statSync;
  syncBuiltinESMExports();
  try {
    return await run();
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
    const { createApp } = await import('../../packages/shell/src/http/app.js');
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
    const { message, secret } = captureWrittenSecret(() => withSecretStat('wide', () => bootstrapSecrets(dir)));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('secrets.json');
    expect(message).toContain('0777');
    expect(message).toContain('0600');
    expect(message).toContain('fmask=0177');
    expect(message).toContain('dmask=0077');
    expect(message).toContain('NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS');
    expect(message).not.toContain(dir);
    expect(secret.length).toBeGreaterThan(0);
    expect(message).not.toContain(secret);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
    expect(existsSync(path.join(dir, 'admin-token'))).toBe(false);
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
      expect(message, kind).toContain('dmask=0077');
      expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(secret);
      expect(readFileSync(path.join(dir, 'admin-token'), 'utf8')).toContain(FILE_TOKEN);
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
    const quietWarnings = quiet.lines.filter((line) => line.startsWith('WARNING:'));
    expect(quietWarnings).toHaveLength(1);
    expect(quietWarnings[0]).toContain('NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS=1');
    expect(quietWarnings[0]).toContain('every start');
    expect(quietWarnings[0]).not.toContain(quiet.secret);
    expect(quietWarnings[0]).not.toContain(quiet.adminToken);
    expect(quietWarnings[0]).not.toContain(healthy);
    expect(quiet.lines.some((line) => line.includes('ignored'))).toBe(false);
    const againQuiet = bootstrapSecrets(healthy, undefined, env);
    expect(againQuiet.lines.filter((line) => line.startsWith('WARNING:'))).toHaveLength(1);
    expect(againQuiet.lines.join('\n')).not.toContain(againQuiet.adminToken);
    expect(againQuiet.lines.join('\n')).not.toContain(againQuiet.secret);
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

  it('refuses a data directory that stays group or world writable', () => {
    for (const mode of [0o777, 0o770, 0o707]) {
      const dir = tempDir();
      const message = captureFailure(() => withDirectoryMode(dir, mode, () => bootstrapSecrets(dir)));
      expect(message, octalMode(mode)).toMatch(/refusing to start/);
      expect(message, octalMode(mode)).toContain('data directory');
      expect(message, octalMode(mode)).toContain(octalMode(mode));
      expect(message, octalMode(mode)).toContain('dmask=0077');
      expect(message, octalMode(mode)).toContain('fmask=0177');
      expect(message, octalMode(mode)).not.toContain(dir);
      expect(existsSync(path.join(dir, 'secrets.json')), octalMode(mode)).toBe(false);
    }
  });

  it('accepts a data directory that is not group or world writable', () => {
    const dir = tempDir();
    const started = withDirectoryMode(dir, 0o755, () => bootstrapSecrets(dir));
    expect(started.secret.length).toBeGreaterThan(0);
    expect(started.lines.some((line) => line.includes('data directory'))).toBe(false);
    expect(statSync(path.join(dir, 'secrets.json')).mode & 0o777).toBe(0o600);
  });

  it('warns about a wide data directory when the opt-out is 1', () => {
    const dir = tempDir();
    const env = { NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' };
    const started = withDirectoryMode(dir, 0o777, () => bootstrapSecrets(dir, undefined, env));
    const directoryWarning = started.lines.find((line) => line.startsWith('WARNING:') && line.includes('data directory'));
    expect(directoryWarning).toBeTruthy();
    expect(directoryWarning).toContain('0777');
    expect(directoryWarning).toContain('dmask=0077');
    expect(directoryWarning).not.toContain(started.secret);
    expect(directoryWarning).not.toContain(started.adminToken);
    expect(directoryWarning).not.toContain(dir);
    const again = withDirectoryMode(dir, 0o777, () => bootstrapSecrets(dir, undefined, env));
    expect(again.secret).toBe(started.secret);
    expect(again.lines.some((line) => line.startsWith('WARNING:') && line.includes('data directory'))).toBe(true);
  });

  it('refuses secret modes other than 0600, including modes without group or other read', () => {
    for (const mode of [0o640, 0o620, 0o700]) {
      const dir = tempDir();
      const message = captureFailure(() => withReportedFileMode(mode, () => bootstrapSecrets(dir)));
      expect(message, octalMode(mode)).toMatch(/refusing to start/);
      expect(message, octalMode(mode)).toContain('secrets.json');
      expect(message, octalMode(mode)).toContain(octalMode(mode));
      expect(message, octalMode(mode)).toContain('0600');
    }
  });

  it('refuses an existing admin token that is not mode 0600', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    writeFileSync(path.join(dir, 'admin-token'), `${FILE_TOKEN}\n`, { mode: 0o600 });
    const message = captureFailure(() => withOneFileMode('admin-token', 0o777, () => bootstrapSecrets(dir)));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('admin-token');
    expect(message).toContain('0777');
    expect(message).not.toContain('secrets.json');
    expect(message).not.toContain(secret);
    expect(message).not.toContain(FILE_TOKEN);
    expect(readFileSync(path.join(dir, 'admin-token'), 'utf8')).toContain(FILE_TOKEN);
  });

  it('refuses a wide admin token written from the environment and removes that new file', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    const message = captureFailure(() => withOneFileMode('admin-token', 0o777, () => bootstrapSecrets(dir, ENV_TOKEN)));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('admin-token');
    expect(message).toContain('0777');
    expect(message).not.toContain(ENV_TOKEN);
    expect(message).not.toContain(secret);
    expect(existsSync(path.join(dir, 'admin-token'))).toBe(false);
    expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(secret);
  });

  it('refuses a wide secret when hard links are unavailable and removes it', () => {
    const dir = tempDir();
    const { message, secret } = captureWrittenSecret(() => (
      withLinkError('EPERM', () => withSecretStat('wide', () => bootstrapSecrets(dir)))
    ));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('secrets.json');
    expect(message).toContain('0777');
    expect(secret.length).toBeGreaterThan(0);
    expect(message).not.toContain(secret);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
  });

  it('does not retry a permission refusal while reading the winning secret file', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    const message = captureFailure(() => withRejectedWinner(dir, secret, () => bootstrapSecrets(dir)));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('secrets.json');
    expect(message).toContain('0777');
    expect(message).not.toContain(secret);
    expect(message).not.toContain(dir);
    expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(secret);
  });

  it('refuses a secret file owned by another uid', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    writeFileSync(path.join(dir, 'admin-token'), `${FILE_TOKEN}\n`, { mode: 0o600 });
    const message = captureFailure(() => withFileUid('secrets.json', otherUid(), () => bootstrapSecrets(dir)));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('secrets.json');
    expect(message).toContain('another user');
    expect(message).toContain('chown');
    expect(message).toContain('service user');
    expect(message).not.toContain('fmask=0177');
    expect(message).not.toContain(secret);
    expect(message).not.toContain(FILE_TOKEN);
    expect(message).not.toContain(dir);
    expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(secret);
  });

  it('warns and starts when an opted-out secret file is owned by another uid', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    writeFileSync(path.join(dir, 'admin-token'), `${FILE_TOKEN}\n`, { mode: 0o600 });
    const env = { NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' };
    const started = withFileUid('secrets.json', otherUid(), () => bootstrapSecrets(dir, undefined, env));
    const warning = started.lines.find((line) => line.startsWith('WARNING:') && line.includes('secrets.json'));
    expect(warning).toBeTruthy();
    expect(warning).toContain('another user');
    expect(warning).toContain('chown');
    expect(warning).not.toContain('fmask=0177');
    expect(warning).not.toContain(secret);
    expect(warning).not.toContain(dir);
    expect(started.secret).toBe(secret);
    expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(secret);
  });

  it('refuses a data directory owned by another uid', () => {
    const dir = tempDir();
    const message = captureFailure(() => withDirectoryUid(dir, otherUid(), () => bootstrapSecrets(dir)));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('data directory');
    expect(message).toContain('another user');
    expect(message).toContain('chown');
    expect(message).toContain('service user');
    expect(message).toContain('uid');
    expect(message).toContain('gid');
    expect(message).not.toContain('fmask=0177');
    expect(message).not.toContain('dmask=0077');
    expect(message).not.toContain(dir);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
  });

  it('warns and starts when an opted-out data directory is owned by another uid', () => {
    const dir = tempDir();
    const modeBefore = statSync(dir).mode;
    const env = { NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' };
    const started = withRecordedDirectoryChmod(dir, otherUid(), () => bootstrapSecrets(dir, undefined, env));
    const warning = started.result.lines.find((line) => line.startsWith('WARNING:') && line.includes('data directory'));
    expect(warning).toBeTruthy();
    expect(warning).toContain('another user');
    expect(warning).toContain('chown');
    expect(warning).not.toContain('fmask=0177');
    expect(warning).not.toContain(started.result.secret);
    expect(warning).not.toContain(dir);
    expect(started.directoryChmods).toBe(0);
    expect(statSync(dir).mode).toBe(modeBefore);
    expect(started.result.adminToken.startsWith('nc_pat_')).toBe(true);
  });

  it('refuses to start when the process uid cannot be read', () => {
    const dir = tempDir();
    const message = captureFailure(() => withoutProcessUid(() => bootstrapSecrets(dir)));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('unverifiable');
    expect(message).toContain('chown');
    expect(message).toContain('service user');
    expect(message).not.toContain('fmask=0177');
    expect(message).not.toContain('dmask=0077');
    expect(message).not.toContain(dir);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
  });

  it('warns and starts when the process uid cannot be read and the opt-out is 1', () => {
    const dir = tempDir();
    const env = { NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' };
    const started = withoutProcessUid(() => bootstrapSecrets(dir, undefined, env));
    const warning = started.lines.find((line) => line.startsWith('WARNING:') && line.includes('unverifiable'));
    expect(warning).toBeTruthy();
    expect(warning).not.toContain(started.secret);
    expect(warning).not.toContain(started.adminToken);
    expect(warning).not.toContain(dir);
    expect(started.adminToken.startsWith('nc_pat_')).toBe(true);
  });

  it('passes the opt-out from startShell env into secret bootstrap', async () => {
    const dir = tempDir();
    const lines: string[] = [];
    const previous = process.env.NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS;
    delete process.env.NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS;
    try {
      const running = await withWideStat(async () => {
        const { startShell } = await import('../../packages/shell/src/main.js');
        return startShell({
          mode: 'worker',
          env: {
            NOVACORTEX_DATA_DIR: dir,
            NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1',
          },
          log: (line) => lines.push(line),
        });
      });
      await running.close();
    } finally {
      if (previous === undefined) delete process.env.NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS;
      else process.env.NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS = previous;
    }
    const text = lines.join('\n');
    expect(text).toContain('WARNING:');
    expect(text).toContain('secrets.json');
    expect(text).toContain('0777');
    expect(text).not.toContain(dir);
  });

  it('does not chmod a data directory owned by another uid', () => {
    const dir = tempDir();
    const modeBefore = statSync(dir).mode;
    const refused = withRecordedDirectoryChmod(dir, otherUid(), () => captureFailure(() => bootstrapSecrets(dir)));
    expect(refused.result).toMatch(/refusing to start/);
    expect(refused.directoryChmods).toBe(0);
    expect(statSync(dir).mode).toBe(modeBefore);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
  });

  it('refuses a group-writable data directory owned by another uid and names both remedies', () => {
    const dir = tempDir();
    const message = captureFailure(() => withPatchedStat(
      (file) => (samePath(file, dir) ? { mode: 0o770, uid: otherUid(), ignoreChmod: true } : undefined),
      () => bootstrapSecrets(dir),
    ));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('data directory');
    expect(message).toContain('0770');
    expect(message).toContain('another user');
    expect(message).toContain('dmask=0077');
    expect(message).toContain('fmask=0177');
    expect(message).toContain('chown');
    expect(message).toContain('service user');
    expect(message).toContain('gid');
    expect(message).not.toContain(dir);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
  });

  it('keeps an existing admin token when the environment token is refused', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    const tokenPath = path.join(dir, 'admin-token');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    writeFileSync(tokenPath, `${FILE_TOKEN}\n`, { mode: 0o600 });
    const message = captureFailure(() => withOneFileMode('admin-token', 0o777, () => bootstrapSecrets(dir, ENV_TOKEN)));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('admin-token');
    expect(message).toContain('0777');
    expect(message).not.toContain(ENV_TOKEN);
    expect(message).not.toContain(secret);
    expect(message).not.toContain(dir);
    expect(message).not.toMatch(/EPERM|ENOENT/);
    expect(readFileSync(tokenPath, 'utf8')).toBe(`${FILE_TOKEN}\n`);
  });

  it('does not delete a final secret name when a new secret is refused', () => {
    const dir = tempDir();
    const unlinked: string[] = [];
    const original = nodeFs.unlinkSync;
    nodeFs.unlinkSync = ((file) => {
      unlinked.push(typeof file === 'string' ? path.basename(file) : '');
      return original(file);
    }) as typeof nodeFs.unlinkSync;
    syncBuiltinESMExports();
    try {
      const message = captureFailure(() => withSecretStat('wide', () => bootstrapSecrets(dir)));
      expect(message).toMatch(/refusing to start/);
      expect(message).not.toContain(dir);
    } finally {
      nodeFs.unlinkSync = original;
      syncBuiltinESMExports();
    }
    expect(unlinked.filter((name) => name === 'secrets.json' || name === 'admin-token')).toEqual([]);
    expect(unlinked.some((name) => name.includes('.tmp'))).toBe(true);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('does not delete an admin token another process created when this write fails', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    const peer = 'nc_pat_peer-token-value';
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    expect(() => plantPeerToken(dir, peer, () => bootstrapSecrets(dir, ENV_TOKEN))).toThrow(/ENOSPC/);
    expect(readFileSync(path.join(dir, 'admin-token'), 'utf8')).toContain(peer);
    expect(readFileSync(path.join(dir, 'admin-token'), 'utf8')).not.toContain(ENV_TOKEN);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
    expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(secret);
  });

  it('refuses a first start without a raw chmod error when chmod is rejected', () => {
    const dir = tempDir();
    const message = captureFailure(() => withChmodRejected(true, () => bootstrapSecrets(dir)));
    expect(message).toMatch(/refusing to start/);
    expect(message).not.toContain('EPERM');
    expect(message).not.toContain(dir);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);

    const privateDir = tempDir();
    const privateMessage = captureFailure(() => withChmodRejected(false, () => bootstrapSecrets(privateDir)));
    expect(privateMessage).toMatch(/refusing to start/);
    expect(privateMessage).not.toContain('EPERM');
    expect(privateMessage).not.toContain(privateDir);
    expect(existsSync(path.join(privateDir, 'secrets.json'))).toBe(false);
  });

  it('starts with a warning when chmod is rejected and the opt-out is 1', () => {
    const env = { NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' };
    for (const wide of [true, false]) {
      const dir = tempDir();
      const started = withChmodRejected(wide, () => bootstrapSecrets(dir, undefined, env));
      const text = started.lines.join('\n');
      const warnings = started.lines.filter((line) => line.startsWith('WARNING:'));
      expect(warnings.length, String(wide)).toBeGreaterThan(0);
      expect(text, String(wide)).not.toContain('EPERM');
      expect(text, String(wide)).not.toContain(dir);
      expect(text, String(wide)).not.toContain(started.secret);
      const tokenLines = started.lines.filter((line) => line.includes(started.adminToken));
      expect(tokenLines, String(wide)).toEqual([`admin token: ${started.adminToken}`]);
      expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(started.secret);
      expect(readFileSync(path.join(dir, 'admin-token'), 'utf8').trim()).toBe(started.adminToken);
      expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
    }
  });

  it('maps a raw read error to a refusal without the data directory', () => {
    const dir = tempDir();
    const original = nodeFs.readFileSync;
    nodeFs.readFileSync = ((file, options) => {
      if (typeof file === 'string' && path.basename(file) === 'secrets.json') {
        const error = new Error(`EPERM: operation not permitted, open '${file}'`) as NodeJS.ErrnoException;
        error.code = 'EPERM';
        error.path = file;
        throw error;
      }
      return options === undefined ? original(file as never) : original(file as never, options as never);
    }) as typeof nodeFs.readFileSync;
    syncBuiltinESMExports();
    let message = '';
    try {
      message = captureFailure(() => bootstrapSecrets(dir));
    } finally {
      nodeFs.readFileSync = original;
      syncBuiltinESMExports();
    }
    expect(message).toBe('refusing to start: secrets.json could not be read or written');
    expect(message).not.toContain('EPERM');
    expect(message).not.toContain('Startup continues');
    expect(message).not.toContain('Set NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS');
    expect(message).not.toContain(dir);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
  });

  it('refuses a denied read when the opt-out is 1 without telling the operator to continue', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    writeFileSync(path.join(dir, 'admin-token'), `${FILE_TOKEN}\n`, { mode: 0o600 });
    const original = nodeFs.readFileSync;
    nodeFs.readFileSync = ((file, options) => {
      if (typeof file === 'string' && path.basename(file) === 'secrets.json') {
        const error = new Error(`EACCES: permission denied, open '${file}'`) as NodeJS.ErrnoException;
        error.code = 'EACCES';
        error.path = file;
        throw error;
      }
      return options === undefined ? original(file as never) : original(file as never, options as never);
    }) as typeof nodeFs.readFileSync;
    syncBuiltinESMExports();
    const env = { NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' };
    let message = '';
    try {
      message = captureFailure(() => bootstrapSecrets(dir, undefined, env));
    } finally {
      nodeFs.readFileSync = original;
      syncBuiltinESMExports();
    }
    expect(message).toBe('refusing to start: secrets.json could not be read or written');
    expect(message.startsWith('WARNING:')).toBe(false);
    expect(message).not.toContain('Startup continues');
    expect(message).not.toContain('Set NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS');
    expect(message).not.toContain('fmask=0177');
    expect(message).not.toContain(dir);
    expect(message).not.toContain(secret);
    expect(message).not.toContain('EACCES');
    expect(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).toContain(secret);
  });

  it('refuses when the secret file cannot be stated and the opt-out is 1', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    writeFileSync(path.join(dir, 'admin-token'), `${FILE_TOKEN}\n`, { mode: 0o600 });
    const original = nodeFs.statSync;
    nodeFs.statSync = ((file: unknown, options?: unknown) => {
      if (typeof file === 'string' && path.basename(file) === 'secrets.json') {
        const error = new Error(`EACCES: permission denied, stat '${file}'`) as NodeJS.ErrnoException;
        error.code = 'EACCES';
        error.path = file;
        throw error;
      }
      return statInfo(original, file, options);
    }) as typeof nodeFs.statSync;
    syncBuiltinESMExports();
    const env = { NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' };
    let message = '';
    try {
      message = captureFailure(() => bootstrapSecrets(dir, undefined, env));
    } finally {
      nodeFs.statSync = original;
      syncBuiltinESMExports();
    }
    expect(message).toBe('refusing to start: secrets.json could not be read or written');
    expect(message.startsWith('WARNING:')).toBe(false);
    expect(message).not.toContain('Startup continues');
    expect(message).not.toContain(dir);
    expect(message).not.toContain(secret);
    expect(message).not.toContain('EACCES');
  });

  it('reads the secret another process published when the exclusive create loses the race', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    const body = `${JSON.stringify({ secret })}\n`;
    const originalOpen = nodeFs.openSync;
    nodeFs.openSync = ((file, flags, mode) => {
      if (typeof file === 'string' && path.basename(file) === 'secrets.json' && flags === 'wx') {
        writeFileSync(file, body, { mode: 0o600 });
        const error = new Error(`ENOENT: no such file or directory, open '${file}'`) as NodeJS.ErrnoException;
        error.code = 'ENOENT';
        error.path = file;
        throw error;
      }
      return originalOpen(file, flags, mode);
    }) as typeof nodeFs.openSync;
    syncBuiltinESMExports();
    let started: ReturnType<typeof bootstrapSecrets> | undefined;
    try {
      started = withLinkError('EPERM', () => bootstrapSecrets(dir));
    } finally {
      nodeFs.openSync = originalOpen;
      syncBuiltinESMExports();
    }
    expect(started?.secret).toBe(secret);
    const text = (started?.lines ?? []).join('\n');
    expect(text).not.toContain('Startup continues');
    expect(text).not.toContain('could not be read or written');
    expect(text).not.toContain(dir);
    expect(text).not.toMatch(/ENOENT|EPERM/);
    expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(secret);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('removes an empty placeholder when rename fails so the next start succeeds', () => {
    const dir = tempDir();
    const secretsPath = path.join(dir, 'secrets.json');
    const originalRename = nodeFs.renameSync;
    let failed = false;
    nodeFs.renameSync = ((from, to) => {
      if (!failed && typeof to === 'string' && path.basename(to) === 'secrets.json') {
        failed = true;
        const error = new Error('EIO: rename failed') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(from, to);
    }) as typeof nodeFs.renameSync;
    syncBuiltinESMExports();
    let message = '';
    try {
      message = captureFailure(() => withLinkError('EPERM', () => bootstrapSecrets(dir)));
    } finally {
      nodeFs.renameSync = originalRename;
      syncBuiltinESMExports();
    }
    expect(message).toMatch(/EIO/);
    expect(message).not.toContain(dir);
    expect(existsSync(secretsPath)).toBe(false);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
    const started = bootstrapSecrets(dir);
    expect(started.secret.length).toBeGreaterThan(0);
    expect(JSON.parse(readFileSync(secretsPath, 'utf8')).secret).toBe(started.secret);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('keeps a secret file that replaced the placeholder when rename fails', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    const body = `${JSON.stringify({ secret })}\n`;
    const secretsPath = path.join(dir, 'secrets.json');
    const originalRename = nodeFs.renameSync;
    let swapped = false;
    nodeFs.renameSync = ((from, to) => {
      if (!swapped && typeof to === 'string' && path.basename(to) === 'secrets.json') {
        swapped = true;
        nodeFs.unlinkSync(to);
        nodeFs.writeFileSync(to, body, { mode: 0o600 });
        const error = new Error('EIO: rename failed') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(from, to);
    }) as typeof nodeFs.renameSync;
    syncBuiltinESMExports();
    let message = '';
    try {
      message = captureFailure(() => withLinkError('EPERM', () => bootstrapSecrets(dir)));
    } finally {
      nodeFs.renameSync = originalRename;
      syncBuiltinESMExports();
    }
    expect(message).toMatch(/EIO/);
    expect(message).not.toContain(secret);
    expect(message).not.toContain(dir);
    expect(readFileSync(secretsPath, 'utf8')).toBe(body);
    const started = bootstrapSecrets(dir);
    expect(started.secret).toBe(secret);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('fsyncs the temporary secret before it is published', () => {
    const dir = tempDir();
    const synced: string[] = [];
    const originalOpen = nodeFs.openSync;
    const originalFsync = nodeFs.fsyncSync;
    const names = new Map<number, string>();
    nodeFs.openSync = ((file, flags, mode) => {
      const fd = originalOpen(file, flags, mode);
      if (typeof file === 'string' && file.endsWith('.tmp')) names.set(fd, path.basename(file));
      return fd;
    }) as typeof nodeFs.openSync;
    nodeFs.fsyncSync = ((fd: number) => {
      const name = names.get(fd);
      if (name) synced.push(name);
      return originalFsync(fd);
    }) as typeof nodeFs.fsyncSync;
    syncBuiltinESMExports();
    try {
      bootstrapSecrets(dir);
    } finally {
      nodeFs.openSync = originalOpen;
      nodeFs.fsyncSync = originalFsync;
      syncBuiltinESMExports();
    }
    expect(synced.some((name) => name.startsWith('secrets.json.') && name.endsWith('.tmp'))).toBe(true);
    expect(synced.some((name) => name.startsWith('admin-token.') && name.endsWith('.tmp'))).toBe(true);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('refuses a newly created secret owned by another uid', () => {
    const dir = tempDir();
    const message = captureFailure(() => withFileUid('secrets.json', otherUid(), () => bootstrapSecrets(dir)));
    expect(message).toMatch(/refusing to start/);
    expect(message).toContain('secrets.json');
    expect(message).toContain('another user');
    expect(message).toContain('chown');
    expect(message).toContain('service user');
    expect(message).not.toContain('fmask=0177');
    expect(message).not.toContain(dir);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('removes the temporary file when link loses to an existing secret', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    const body = `${JSON.stringify({ secret })}\n`;
    const original = nodeFs.linkSync;
    nodeFs.linkSync = ((existing, destination) => {
      if (typeof destination === 'string' && path.basename(destination) === 'secrets.json') {
        writeFileSync(destination, body, { mode: 0o600 });
        const error = new Error('EEXIST: file already exists, link') as NodeJS.ErrnoException;
        error.code = 'EEXIST';
        throw error;
      }
      return original(existing, destination);
    }) as typeof nodeFs.linkSync;
    syncBuiltinESMExports();
    try {
      const started = bootstrapSecrets(dir);
      expect(started.secret).toBe(secret);
      expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(secret);
      expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
    } finally {
      nodeFs.linkSync = original;
      syncBuiltinESMExports();
    }
  });

  it('waits for the secret when an empty placeholder is replaced before the deadline', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    const secretsPath = path.join(dir, 'secrets.json');
    writeFileSync(secretsPath, '', { mode: 0o600 });
    writeFileSync(path.join(dir, 'admin-token'), `${FILE_TOKEN}\n`, { mode: 0o600 });
    const originalStat = nodeFs.statSync;
    const originalWrite = nodeFs.writeFileSync;
    let seenEmpty = false;
    nodeFs.statSync = ((file: unknown, options?: unknown) => {
      const info = statInfo(originalStat, file, options);
      if (!seenEmpty && typeof file === 'string' && path.basename(file) === 'secrets.json' && info.size === 0) {
        seenEmpty = true;
        originalWrite(secretsPath, `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
      }
      return info;
    }) as typeof nodeFs.statSync;
    syncBuiltinESMExports();
    const startedAt = Date.now();
    try {
      const started = bootstrapSecrets(dir);
      expect(seenEmpty).toBe(true);
      expect(started.secret).toBe(secret);
      expect(started.adminToken).toBe(FILE_TOKEN);
      expect(Date.now() - startedAt).toBeLessThan(800);
      const text = started.lines.join('\n');
      expect(text).not.toContain(secret);
      expect(text).not.toContain(FILE_TOKEN);
      expect(text).not.toContain(dir);
    } finally {
      nodeFs.statSync = originalStat;
      syncBuiltinESMExports();
    }
  });

  it('waits for the admin token when an empty placeholder is replaced before the deadline', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    const tokenPath = path.join(dir, 'admin-token');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    writeFileSync(tokenPath, '', { mode: 0o600 });
    const originalStat = nodeFs.statSync;
    const originalWrite = nodeFs.writeFileSync;
    let seenEmpty = false;
    nodeFs.statSync = ((file: unknown, options?: unknown) => {
      const info = statInfo(originalStat, file, options);
      if (!seenEmpty && typeof file === 'string' && path.basename(file) === 'admin-token' && info.size === 0) {
        seenEmpty = true;
        originalWrite(tokenPath, `${FILE_TOKEN}\n`, { mode: 0o600 });
      }
      return info;
    }) as typeof nodeFs.statSync;
    syncBuiltinESMExports();
    const startedAt = Date.now();
    try {
      const started = bootstrapSecrets(dir);
      expect(seenEmpty).toBe(true);
      expect(started.secret).toBe(secret);
      expect(started.adminToken).toBe(FILE_TOKEN);
      expect(Date.now() - startedAt).toBeLessThan(800);
      const text = started.lines.join('\n');
      expect(text).not.toContain(secret);
      expect(text).not.toContain(FILE_TOKEN);
      expect(text).not.toContain(dir);
    } finally {
      nodeFs.statSync = originalStat;
      syncBuiltinESMExports();
    }
  });

  it('says an earlier first start did not finish when the secret placeholder stays empty', () => {
    const dir = tempDir();
    const secretsPath = path.join(dir, 'secrets.json');
    writeFileSync(secretsPath, '', { mode: 0o600 });
    const startedAt = Date.now();
    const message = captureFailure(() => bootstrapSecrets(dir));
    expect(message).toContain('secrets.json');
    expect(message).toContain('an earlier first start did not finish');
    expect(message).not.toContain('not valid JSON');
    expect(message).not.toContain('NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS');
    expect(message).not.toContain(dir);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(900);
    expect(statSync(secretsPath).size).toBe(0);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('says an earlier first start did not finish when the token placeholder stays empty', () => {
    const dir = tempDir();
    const secret = randomBytes(32).toString('base64url');
    const tokenPath = path.join(dir, 'admin-token');
    writeFileSync(path.join(dir, 'secrets.json'), `${JSON.stringify({ secret })}\n`, { mode: 0o600 });
    writeFileSync(tokenPath, '', { mode: 0o600 });
    const startedAt = Date.now();
    const message = captureFailure(() => bootstrapSecrets(dir));
    expect(message).toContain('admin-token');
    expect(message).toContain('an earlier first start did not finish');
    expect(message).not.toContain('not a valid token');
    expect(message).not.toContain(secret);
    expect(message).not.toContain(dir);
    expect(message).not.toContain('NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS');
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(900);
    expect(statSync(tokenPath).size).toBe(0);
    expect(JSON.parse(readFileSync(path.join(dir, 'secrets.json'), 'utf8')).secret).toBe(secret);
  });

  it('rejects a non-empty malformed secrets file without waiting', () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, 'secrets.json'), '{}\n', { mode: 0o600 });
    const startedAt = Date.now();
    const message = captureFailure(() => bootstrapSecrets(dir));
    expect(message).toMatch(/does not contain a valid secret/);
    expect(message).not.toContain('an earlier first start did not finish');
    expect(message).not.toContain('{}');
    expect(message).not.toContain(dir);
    expect(Date.now() - startedAt).toBeLessThan(800);
  });

  it('removes the empty placeholder when a step after the exclusive create fails', () => {
    const dir = tempDir();
    const originalFstat = nodeFs.fstatSync;
    nodeFs.fstatSync = (() => {
      const error = new Error('EIO: fstat failed') as NodeJS.ErrnoException;
      error.code = 'EIO';
      throw error;
    }) as typeof nodeFs.fstatSync;
    syncBuiltinESMExports();
    let message = '';
    try {
      message = captureFailure(() => withLinkError('EPERM', () => bootstrapSecrets(dir)));
    } finally {
      nodeFs.fstatSync = originalFstat;
      syncBuiltinESMExports();
    }
    expect(message).toMatch(/EIO/);
    expect(message).not.toMatch(/EBUSY/);
    expect(message).not.toContain(dir);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(false);
    expect(existsSync(path.join(dir, 'admin-token'))).toBe(false);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
  });

  it('keeps the first error when the empty placeholder cannot be removed', () => {
    const dir = tempDir();
    const originalRename = nodeFs.renameSync;
    const originalUnlink = nodeFs.unlinkSync;
    nodeFs.renameSync = ((from, to) => {
      if (typeof to === 'string' && path.basename(to) === 'secrets.json') {
        const error = new Error('EIO: rename failed') as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      }
      return originalRename(from, to);
    }) as typeof nodeFs.renameSync;
    nodeFs.unlinkSync = ((file) => {
      if (typeof file === 'string' && path.basename(file) === 'secrets.json') {
        const error = new Error('EBUSY: unlink failed') as NodeJS.ErrnoException;
        error.code = 'EBUSY';
        throw error;
      }
      return originalUnlink(file);
    }) as typeof nodeFs.unlinkSync;
    syncBuiltinESMExports();
    let message = '';
    try {
      message = captureFailure(() => withLinkError('EPERM', () => bootstrapSecrets(dir)));
    } finally {
      nodeFs.renameSync = originalRename;
      nodeFs.unlinkSync = originalUnlink;
      syncBuiltinESMExports();
    }
    expect(message).toMatch(/EIO/);
    expect(message).not.toMatch(/EBUSY/);
    expect(message).not.toContain(dir);
    expect(existsSync(path.join(dir, 'secrets.json'))).toBe(true);
    expect(statSync(path.join(dir, 'secrets.json')).size).toBe(0);
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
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

const RENAME_DELAY_PRELOAD = `
const delayMs = Number(process.env.NC_RENAME_DELAY_MS || '0');
if (delayMs > 0) {
  const markDir = process.env.NC_RACE_BARRIER || '';
  const originalStat = fs.statSync;
  fs.statSync = function (file, options) {
    const info = options === undefined ? originalStat(file) : originalStat(file, options);
    const base = typeof file === 'string' ? path.basename(file) : '';
    if (markDir && info && info.size === 0 && (base === 'secrets.json' || base === 'admin-token')) {
      try {
        fs.mkdirSync(markDir, { recursive: true });
        fs.appendFileSync(path.join(markDir, 'empty-stat.' + base), '1');
      } catch {
        // The marker must not change the start.
      }
    }
    return info;
  };
  const delayedRename = fs.renameSync;
  fs.renameSync = function (from, to) {
    const base = typeof to === 'string' ? path.basename(to) : '';
    if (base === 'secrets.json' || base === 'admin-token') {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
    return delayedRename.call(this, from, to);
  };
  syncBuiltinESMExports();
}
`;

const HOLD_PRELOAD = `
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

const holdDir = process.env.NC_HOLD_DIR || '';
const role = process.env.NC_ROLE || '';
if (holdDir) {
  fs.linkSync = function () {
    const error = new Error('EPERM: operation not permitted, link');
    error.code = 'EPERM';
    throw error;
  };
}
if (role === 'winner' && holdDir) {
  const originalOpen = fs.openSync;
  const originalRename = fs.renameSync;
  fs.openSync = function (file, flags, mode) {
    const fd = originalOpen(file, flags, mode);
    if (typeof file === 'string' && path.basename(file) === 'secrets.json' && flags === 'wx') {
      fs.writeFileSync(path.join(holdDir, 'placeholder-ready'), '1');
    }
    return fd;
  };
  fs.renameSync = function (from, to) {
    if (typeof to === 'string' && path.basename(to) === 'secrets.json') {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && !fs.existsSync(path.join(holdDir, 'release-rename'))) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
    return originalRename(from, to);
  };
}
if (role === 'reader' && holdDir) {
  const originalStat = fs.statSync;
  let noted = false;
  fs.statSync = function (file, options) {
    const info = options === undefined ? originalStat(file) : originalStat(file, options);
    if (!noted && typeof file === 'string' && path.basename(file) === 'secrets.json' && info.size === 0) {
      noted = true;
      fs.writeFileSync(path.join(holdDir, 'reader-saw-empty'), '1');
    }
    return info;
  };
}
syncBuiltinESMExports();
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

function waitForPath(file: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  return (async () => {
    while (Date.now() < deadline) {
      if (existsSync(file)) return true;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return existsSync(file);
  })();
}

interface HoldReport {
  ok: boolean;
  secret?: string;
  adminToken?: string;
  generated?: number;
  message?: string;
}

function parseHoldReport(stdout: string): HoldReport | null {
  try {
    const parsed = JSON.parse(stdout) as Partial<HoldReport>;
    if (typeof parsed.ok !== 'boolean') return null;
    return {
      ok: parsed.ok,
      secret: typeof parsed.secret === 'string' ? parsed.secret : undefined,
      adminToken: typeof parsed.adminToken === 'string' ? parsed.adminToken : undefined,
      generated: typeof parsed.generated === 'number' ? parsed.generated : undefined,
      message: typeof parsed.message === 'string' ? parsed.message : undefined,
    };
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
      const temps = readdirSync(dataDir).filter((name) => name.includes('.tmp'));
      if (!agreed || generated !== 1 || !modesOk || secretsArrived < RACE_PEERS || tokensArrived < RACE_PEERS || temps.length !== 0) {
        failures += 1;
        if (!detail) {
          detail = `round ${round}: secretsArrived=${secretsArrived} tokensArrived=${tokensArrived} temps=${temps.join(',')} stderr=${peers.map((peer) => peer.stderr).join(' | ')}`;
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

  it('keeps a shared secret on disk for mixed opt-out peers and does not leak a raw path', async () => {
    const dir = tempDir();
    const dataDir = path.join(dir, 'data');
    const preload = path.join(dir, 'preload.mjs');
    const runner = path.join(dir, 'runner.mjs');
    const keepName = 'keep-me.txt';
    writeFileSync(preload, `
      import fs from 'node:fs';
      import path from 'node:path';
      import { syncBuiltinESMExports } from 'node:module';
      const originalStat = fs.statSync;
      const secretName = (file) => {
        if (typeof file !== 'string') return false;
        const base = path.basename(file);
        return base === 'secrets.json' || base === 'admin-token'
          || base.startsWith('secrets.json.') || base.startsWith('admin-token.');
      };
      fs.chmodSync = (file) => {
        const error = new Error("EPERM: operation not permitted, chmod '" + file + "'");
        error.code = 'EPERM';
        error.path = String(file);
        throw error;
      };
      fs.statSync = function (file, options) {
        const info = options === undefined ? originalStat(file) : originalStat(file, options);
        if (!secretName(file)) return info;
        return new Proxy(info, {
          get(target, prop, receiver) {
            if (prop === 'mode') return (target.mode & ~0o777) | 0o777;
            return Reflect.get(target, prop, receiver);
          },
        });
      };
      syncBuiltinESMExports();
    `);
    writeFileSync(runner, `
      import { bootstrapSecrets } from ${JSON.stringify(secretsEntry)};
      const env = process.env.NC_OPT_OUT === '1' ? { NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS: '1' } : {};
      try {
        const result = bootstrapSecrets(process.env.NC_DATA_DIR, undefined, env);
        process.stdout.write(JSON.stringify({
          ok: true,
          secret: result.secret,
          adminToken: result.adminToken,
          lines: result.lines,
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stdout.write(JSON.stringify({ ok: false, message }));
      }
    `);

    const startPeer = (optOut: boolean): Promise<{ code: number | null; stdout: string; stderr: string }> => new Promise((resolve) => {
      const child = spawn(process.execPath, ['--import', preload, runner], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH ?? '',
          NC_DATA_DIR: dataDir,
          NC_OPT_OUT: optOut ? '1' : '0',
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
      child.once('close', (code) => resolve({ code, stdout, stderr }));
    });

    let failures = 0;
    let detail = '';
    for (let round = 0; round < 4; round += 1) {
      rmSync(dataDir, { recursive: true, force: true });
      mkdirSync(dataDir, { mode: 0o700 });
      writeFileSync(path.join(dataDir, keepName), 'peer-file', { mode: 0o600 });
      const peers = await Promise.all([
        startPeer(true),
        startPeer(true),
        startPeer(false),
        startPeer(false),
      ]);
      const secretsPath = path.join(dataDir, 'secrets.json');
      const tokenPath = path.join(dataDir, 'admin-token');
      let roundOk = readFileSync(path.join(dataDir, keepName), 'utf8') === 'peer-file';
      let fileSecret = '';
      let fileToken = '';
      if (existsSync(secretsPath) && existsSync(tokenPath)) {
        fileSecret = JSON.parse(readFileSync(secretsPath, 'utf8')).secret as string;
        fileToken = readFileSync(tokenPath, 'utf8').trim();
      }
      for (const peer of peers) {
        let report: { ok?: boolean; secret?: string; adminToken?: string; lines?: string[]; message?: string } = {};
        try {
          report = JSON.parse(peer.stdout) as typeof report;
        } catch {
          roundOk = false;
        }
        const text = `${peer.stderr}\n${report.message ?? ''}\n${(report.lines ?? []).join('\n')}`;
        if (text.includes(dataDir) || /EPERM|ENOENT/.test(text)) roundOk = false;
        if (report.ok) {
          if (!fileSecret || report.secret !== fileSecret || report.adminToken !== fileToken) roundOk = false;
        }
      }
      if (!peers.some((peer) => peer.stdout.includes('"ok":true'))) roundOk = false;
      if (readdirSync(dataDir).some((name) => name.includes('.tmp'))) roundOk = false;
      if (!roundOk) {
        failures += 1;
        if (!detail) detail = `round ${round}: ${peers.map((peer) => peer.stderr || peer.stdout).join(' | ')}`;
      }
    }
    expect(failures, detail || 'mixed opt-out peers leaked a path or held a secret that was not on disk').toBe(0);
  });

  it('keeps one secret when the winner rename is delayed and hard links are refused', async () => {
    const dir = tempDir();
    const dataDir = path.join(dir, 'data');
    const barrierDir = path.join(dir, 'barrier');
    const preload = path.join(dir, 'preload.mjs');
    const runner = path.join(dir, 'runner.mjs');
    writeFileSync(preload, RACE_PRELOAD + RENAME_DELAY_PRELOAD);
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
          NC_RENAME_DELAY_MS: '150',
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
      const timer = setTimeout(() => child.kill('SIGKILL'), 8_000);
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve({ code, report: parseRaceReport(stdout), stderr });
      });
    })));
    const detail = peers.map((peer) => `code=${peer.code ?? 'null'} stderr=${peer.stderr}`).join(' | ');
    expect(peers.every((peer) => peer.code === 0), detail).toBe(true);
    const secretsPath = path.join(dataDir, 'secrets.json');
    const tokenPath = path.join(dataDir, 'admin-token');
    const fileSecret = JSON.parse(readFileSync(secretsPath, 'utf8')).secret as string;
    const fileToken = readFileSync(tokenPath, 'utf8').trim();
    expect(peers.every((peer) => peer.report?.secret === fileSecret && peer.report.adminToken === fileToken)).toBe(true);
    expect(peers.reduce((sum, peer) => sum + (peer.report?.generated ?? 0), 0)).toBe(1);
    expect(existsSync(path.join(barrierDir, 'empty-stat.secrets.json'))).toBe(true);
    expect(statSync(secretsPath).mode & 0o777).toBe(0o600);
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
    expect(readdirSync(dataDir).filter((name) => name.includes('.tmp'))).toEqual([]);
    expect(detail).not.toContain(dataDir);
  });

  it('waits when another process reads the empty placeholder while rename is held', async () => {
    const dir = tempDir();
    const dataDir = path.join(dir, 'data');
    const holdDir = path.join(dir, 'hold');
    mkdirSync(dataDir, { mode: 0o700 });
    mkdirSync(holdDir);
    const preload = path.join(dir, 'preload.mjs');
    const runner = path.join(dir, 'runner.mjs');
    writeFileSync(preload, HOLD_PRELOAD);
    writeFileSync(runner, `
      import { bootstrapSecrets } from ${JSON.stringify(secretsEntry)};
      try {
        const result = bootstrapSecrets(process.env.NC_DATA_DIR);
        const generated = result.lines.filter((line) => line.startsWith('admin token:')).length;
        process.stdout.write(JSON.stringify({ ok: true, secret: result.secret, adminToken: result.adminToken, generated }));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'error';
        process.stdout.write(JSON.stringify({ ok: false, message }));
        process.exitCode = 1;
      }
    `);
    const children: ChildProcess[] = [];
    const start = (role: string): Promise<{ code: number | null; stdout: string; stderr: string }> => new Promise((resolve) => {
      const child = spawn(process.execPath, ['--import', preload, runner], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH ?? '',
          NC_DATA_DIR: dataDir,
          NC_HOLD_DIR: holdDir,
          NC_ROLE: role,
        },
      });
      children.push(child);
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), 8_000);
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
    const ready = path.join(holdDir, 'placeholder-ready');
    const saw = path.join(holdDir, 'reader-saw-empty');
    const release = path.join(holdDir, 'release-rename');
    try {
      const winner = start('winner');
      const sawReady = await waitForPath(ready, 3_000);
      const reader = start('reader');
      const sawEmpty = await waitForPath(saw, 3_000);
      writeFileSync(release, '1');
      const [winnerResult, readerResult] = await Promise.all([winner, reader]);
      const winnerReport = parseHoldReport(winnerResult.stdout);
      const readerReport = parseHoldReport(readerResult.stdout);
      const secretsPath = path.join(dataDir, 'secrets.json');
      const tokenPath = path.join(dataDir, 'admin-token');
      expect(sawReady, 'winner did not publish the empty placeholder').toBe(true);
      expect(sawEmpty, 'reader did not observe the empty placeholder').toBe(true);
      expect(winnerResult.code, winnerResult.stderr).toBe(0);
      expect(readerResult.code, readerReport?.message ?? readerResult.stderr).toBe(0);
      expect(winnerReport?.ok).toBe(true);
      expect(readerReport?.ok).toBe(true);
      expect(readerReport?.secret === winnerReport?.secret && readerReport?.adminToken === winnerReport?.adminToken).toBe(true);
      expect((winnerReport?.generated ?? 0) + (readerReport?.generated ?? 0)).toBe(1);
      expect(winnerResult.stderr.includes(dataDir)).toBe(false);
      expect(readerResult.stderr.includes(dataDir)).toBe(false);
      expect((winnerReport?.message ?? '').includes(dataDir)).toBe(false);
      expect((readerReport?.message ?? '').includes(dataDir)).toBe(false);
      const fileSecret = JSON.parse(readFileSync(secretsPath, 'utf8')).secret as string;
      const fileToken = readFileSync(tokenPath, 'utf8').trim();
      expect(winnerReport?.secret === fileSecret && winnerReport?.adminToken === fileToken).toBe(true);
      expect(statSync(secretsPath).mode & 0o777).toBe(0o600);
      expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
      expect(readdirSync(dataDir).filter((name) => name.includes('.tmp'))).toEqual([]);
    } finally {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    }
  });
});
