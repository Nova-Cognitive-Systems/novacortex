import { randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const TOKEN_PATTERN = /^nc_pat_[A-Za-z0-9_-]{16,}$/;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface BootstrapResult {
  secret: string;
  adminToken: string;
  lines: string[];
}

function writePrivate(file: string, contents: string): void {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, contents, { encoding: 'utf8', mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, file);
  chmodSync(file, 0o600);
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

  const secret = existsSync(secretsPath)
    ? readSecret(secretsPath)
    : (() => {
      const generated = randomBytes(32).toString('base64url');
      writePrivate(secretsPath, `${JSON.stringify({ secret: generated })}\n`);
      return generated;
    })();

  let adminToken: string;
  if (provided.length > 0) {
    adminToken = provided;
    writePrivate(tokenPath, `${adminToken}\n`);
    lines.push('admin token taken from the environment');
  } else if (existsSync(tokenPath)) {
    adminToken = readToken(tokenPath);
  } else {
    adminToken = `nc_pat_${randomBytes(24).toString('base64url')}`;
    writePrivate(tokenPath, `${adminToken}\n`);
    lines.push(`admin token: ${adminToken}`);
  }

  return { secret, adminToken, lines };
}
