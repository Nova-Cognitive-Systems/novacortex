import { randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const TOKEN_PATTERN = /^nc_pat_[A-Za-z0-9_-]{16,}$/;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UNSUPPORTED_LINK = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);
const WINNER_READ_MS = 1_000;

export interface BootstrapResult {
  secret: string;
  adminToken: string;
  lines: string[];
}

function errnoCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function temporaryPath(file: string): string {
  return `${file}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
}

function discardTemporary(temporary: string): void {
  try {
    unlinkSync(temporary);
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error;
  }
}

function writePrivate(file: string, contents: string): void {
  const temporary = temporaryPath(file);
  try {
    writeFileSync(temporary, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    chmodSync(temporary, 0o600);
    renameSync(temporary, file);
    chmodSync(file, 0o600);
  } catch (error) {
    discardTemporary(temporary);
    throw error;
  }
}

function claimByReplace(temporary: string, file: string): boolean {
  try {
    writeFileSync(file, '', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    chmodSync(file, 0o600);
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') return false;
    throw error;
  }
  try {
    renameSync(temporary, file);
  } catch (error) {
    discardTemporary(file);
    throw error;
  }
  chmodSync(file, 0o600);
  return true;
}

function claimNewFile(file: string, contents: string): boolean {
  const temporary = temporaryPath(file);
  try {
    writeFileSync(temporary, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    chmodSync(temporary, 0o600);
    try {
      linkSync(temporary, file);
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'EEXIST') return false;
      if (code !== undefined && UNSUPPORTED_LINK.has(code)) return claimByReplace(temporary, file);
      throw error;
    }
    chmodSync(file, 0o600);
    return true;
  } finally {
    discardTemporary(temporary);
  }
}

function readWinner(file: string, read: (file: string) => string): string {
  const deadline = Date.now() + WINNER_READ_MS;
  let failure: unknown;
  for (;;) {
    try {
      return read(file);
    } catch (error) {
      failure = error;
      if (Date.now() >= deadline) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  throw failure;
}

function readExisting(file: string, read: (file: string) => string): string | undefined {
  try {
    return read(file);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

function loadOrCreate(
  file: string,
  read: (file: string) => string,
  create: () => { value: string; body: string },
): { value: string; created: boolean } {
  const existing = readExisting(file, read);
  if (existing !== undefined) return { value: existing, created: false };
  const created = create();
  if (!claimNewFile(file, created.body)) return { value: readWinner(file, read), created: false };
  return { value: created.value, created: true };
}

function prepareDataDir(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true });
  const info = statSync(dataDir);
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (uid === undefined || info.uid === uid) {
    chmodSync(dataDir, 0o700);
    return;
  }
  try {
    accessSync(dataDir, constants.W_OK | constants.X_OK);
  } catch {
    throw new Error('data directory is not writable');
  }
}

function readSecret(file: string): string {
  const raw = readFileSync(file, 'utf8');
  chmodSync(file, 0o600);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('secrets.json is not valid JSON');
  }
  const secret = parsed && typeof parsed === 'object' && 'secret' in parsed
    ? (parsed as { secret: unknown }).secret
    : undefined;
  if (typeof secret !== 'string' || !SECRET_PATTERN.test(secret)) {
    throw new Error('secrets.json does not contain a valid secret');
  }
  return secret;
}

function readToken(file: string): string {
  const token = readFileSync(file, 'utf8').trim();
  chmodSync(file, 0o600);
  if (!TOKEN_PATTERN.test(token)) {
    throw new Error('admin-token is not a valid token');
  }
  return token;
}

export function bootstrapSecrets(dataDir: string, adminTokenFromEnv?: string): BootstrapResult {
  const provided = adminTokenFromEnv?.trim() ?? '';
  if (provided.length > 0 && !TOKEN_PATTERN.test(provided)) {
    throw new Error('NOVACORTEX_ADMIN_TOKEN is not a valid admin token');
  }

  prepareDataDir(dataDir);
  const secretsPath = path.join(dataDir, 'secrets.json');
  const tokenPath = path.join(dataDir, 'admin-token');
  const lines: string[] = [];

  const secret = loadOrCreate(secretsPath, readSecret, () => {
    const value = randomBytes(32).toString('base64url');
    return { value, body: `${JSON.stringify({ secret: value })}\n` };
  }).value;

  let adminToken: string;
  if (provided.length > 0) {
    adminToken = provided;
    writePrivate(tokenPath, `${adminToken}\n`);
    lines.push('admin token taken from the environment');
  } else {
    const created = loadOrCreate(tokenPath, readToken, () => {
      const value = `nc_pat_${randomBytes(24).toString('base64url')}`;
      return { value, body: `${value}\n` };
    });
    adminToken = created.value;
    if (created.created) lines.push(`admin token: ${adminToken}`);
  }

  return { secret, adminToken, lines };
}
