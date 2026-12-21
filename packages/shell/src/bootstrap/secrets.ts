import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fstatSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  OPT_OUT_WARNING,
  SECRET_FILE_MODE,
  enforceSecretFile,
  enforceView,
  errnoCode,
  fileModeOk,
  prepareDataDir,
  readStat,
  rethrowFs,
  secretFileLabel,
  secretModeContext,
  type SecretModeContext,
  type StatView,
} from './secret-permissions.js';

const TOKEN_PATTERN = /^nc_pat_[A-Za-z0-9_-]{16,}$/;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UNSUPPORTED_LINK = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);
const WINNER_READ_MS = 1_000;
export interface BootstrapResult {
  secret: string;
  adminToken: string;
  lines: string[];
}

function temporaryPath(file: string): string {
  return `${file}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
}

interface PlaceholderMark {
  dev: number;
  ino: number;
  size: number;
}

function discardTemporary(temporary: string): void {
  try {
    unlinkSync(temporary);
  } catch {
    // Only this process's temp name is removed. A failure must not replace the
    // caller's error or include a path.
  }
}

function filePresent(file: string): boolean {
  try {
    statSync(file);
    return true;
  } catch {
    return false;
  }
}

function discardOwnPlaceholder(file: string, mark: PlaceholderMark): void {
  if (mark.size !== 0) return;
  try {
    const current = statSync(file);
    if (current.dev !== mark.dev || current.ino !== mark.ino || current.size !== 0) return;
    unlinkSync(file);
  } catch {
    // A different file, or a file this process cannot see, stays in place.
  }
}

function discardClaimedPlaceholder(file: string, mark: PlaceholderMark | undefined): void {
  try {
    if (mark) {
      discardOwnPlaceholder(file, mark);
      return;
    }
    // The exclusive create succeeded before the file could be identified.
    // Remove it only while it is still empty.
    if (statSync(file).size !== 0) return;
    unlinkSync(file);
  } catch {
    // Unlink stays in its own try so it cannot replace the first error.
  }
}

function isStartupRefusal(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('refusing to start:');
}

function unfinishedStart(label: string): Error {
  return new Error(`refusing to start: ${label} is empty because an earlier first start did not finish`);
}

function fileLength(file: string, label: string): number | undefined {
  try {
    return statSync(file).size;
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return undefined;
    if (errnoCode(error) === 'EPERM' || errnoCode(error) === 'EACCES') rethrowFs(error, label);
    // EIO and other stat failures stay on the read path, which reports an
    // unverifiable mode instead of the raw error.
    return undefined;
  }
}

function writeVerifiedTemp(file: string, contents: string, ctx: SecretModeContext): string {
  const temporary = temporaryPath(file);
  const label = secretFileLabel(ctx.dataDir, file);
  try {
    writeFileSync(temporary, contents, { encoding: 'utf8', mode: SECRET_FILE_MODE, flag: 'wx' });
    const fd = openSync(temporary, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    discardTemporary(temporary);
    rethrowFs(error, label);
  }
  let chmodRejected = false;
  try {
    chmodSync(temporary, SECRET_FILE_MODE);
  } catch {
    chmodRejected = true;
  }
  let view: StatView;
  try {
    view = readStat(temporary, fileModeOk);
  } catch (error) {
    discardTemporary(temporary);
    rethrowFs(error, label);
  }
  const checked: StatView = chmodRejected && !ctx.allowInsecure && view.mode.ok && view.owner === 'ok'
    ? { mode: { ok: false, found: 'unverifiable' }, owner: view.owner }
    : view;
  try {
    enforceView(label, checked, '0600', ctx);
  } catch (error) {
    discardTemporary(temporary);
    throw error;
  }
  return temporary;
}

function replaceExclusive(temporary: string, file: string, label: string): boolean {
  let fd: number | undefined;
  let claimed = false;
  let mark: PlaceholderMark | undefined;
  try {
    fd = openSync(file, 'wx', SECRET_FILE_MODE);
    claimed = true;
    const info = fstatSync(fd);
    mark = { dev: info.dev, ino: info.ino, size: info.size };
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, file);
    return true;
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Closing the claim must not replace the first error.
      }
    }
    if (claimed) discardClaimedPlaceholder(file, mark);
    discardTemporary(temporary);
    // The final name appeared while this process was claiming it. Read that
    // file instead of refusing with a permission remedy.
    if (!claimed && (errnoCode(error) === 'EEXIST' || filePresent(file))) return false;
    rethrowFs(error, label);
  }
}

function claimExclusive(temporary: string, file: string, ctx: SecretModeContext): boolean {
  const label = secretFileLabel(ctx.dataDir, file);
  try {
    linkSync(temporary, file);
  } catch (error) {
    const code = errnoCode(error);
    if (code === 'EEXIST') {
      discardTemporary(temporary);
      return false;
    }
    if (code !== undefined && UNSUPPORTED_LINK.has(code)) {
      return replaceExclusive(temporary, file, label);
    }
    discardTemporary(temporary);
    if (filePresent(file)) return false;
    rethrowFs(error, label);
  }
  discardTemporary(temporary);
  return true;
}

function writePrivate(file: string, contents: string, ctx: SecretModeContext): void {
  const temporary = writeVerifiedTemp(file, contents, ctx);
  try {
    renameSync(temporary, file);
  } catch (error) {
    discardTemporary(temporary);
    rethrowFs(error, secretFileLabel(ctx.dataDir, file));
  }
}

function claimNewFile(file: string, contents: string, ctx: SecretModeContext): boolean {
  const temporary = writeVerifiedTemp(file, contents, ctx);
  return claimExclusive(temporary, file, ctx);
}

function readWinner(file: string, read: (file: string) => string, ctx: SecretModeContext): string {
  const label = secretFileLabel(ctx.dataDir, file);
  const deadline = Date.now() + WINNER_READ_MS;
  let failure: unknown;
  const attempt = (): string | undefined => {
    let length: number | undefined;
    try {
      length = statSync(file).size;
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') {
        failure = error;
        return undefined;
      }
      if (errnoCode(error) === 'EPERM' || errnoCode(error) === 'EACCES') rethrowFs(error, label);
      // Let read() turn any other stat failure into an unverifiable mode.
      length = undefined;
    }
    // An empty file is the winner's placeholder, not a corrupt secret. Do not
    // read it: a read would report invalid JSON and would repeat permission
    // warnings on every poll.
    if (length === 0) {
      failure = unfinishedStart(label);
      return undefined;
    }
    try {
      return read(file);
    } catch (error) {
      if (isStartupRefusal(error)) throw error;
      failure = error;
      return undefined;
    }
  };
  for (;;) {
    const value = attempt();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  const value = attempt();
  if (value !== undefined) return value;
  try {
    if (statSync(file).size === 0) throw unfinishedStart(label);
  } catch (error) {
    if (isStartupRefusal(error)) throw error;
  }
  rethrowFs(failure, label);
}

function readExisting(file: string, read: (file: string) => string, ctx: SecretModeContext): string | undefined {
  const label = secretFileLabel(ctx.dataDir, file);
  const once = (): string | undefined => {
    try {
      return read(file);
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return undefined;
      if (isStartupRefusal(error)) throw error;
      // A placeholder can appear, or be replaced, between the length check and
      // this read. An empty file is not a finished secret. A non-empty file is
      // read again once, in case the failed read saw the placeholder.
      if (fileLength(file, label) === 0) return undefined;
      throw error;
    }
  };
  try {
    return once();
  } catch (error) {
    if (isStartupRefusal(error)) throw error;
    try {
      return once();
    } catch (retryError) {
      if (isStartupRefusal(retryError)) throw retryError;
      rethrowFs(retryError, label);
    }
  }
}

function loadOrCreate(
  file: string,
  read: (file: string) => string,
  create: () => { value: string; body: string },
  ctx: SecretModeContext,
): { value: string; created: boolean } {
  const label = secretFileLabel(ctx.dataDir, file);
  // A zero-length file is a lost claim: another first start has created the
  // placeholder and has not renamed the secret into place yet.
  if (fileLength(file, label) === 0) return { value: readWinner(file, read, ctx), created: false };
  const existing = readExisting(file, read, ctx);
  if (existing !== undefined) return { value: existing, created: false };
  const created = create();
  if (!claimNewFile(file, created.body, ctx)) return { value: readWinner(file, read, ctx), created: false };
  return { value: created.value, created: true };
}

function readSecret(file: string, ctx: SecretModeContext): string {
  const raw = readFileSync(file, 'utf8');
  enforceSecretFile(file, ctx);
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

function readToken(file: string, ctx: SecretModeContext): string {
  const token = readFileSync(file, 'utf8').trim();
  enforceSecretFile(file, ctx);
  if (!TOKEN_PATTERN.test(token)) {
    throw new Error('admin-token is not a valid token');
  }
  return token;
}

export function bootstrapSecrets(
  dataDir: string,
  adminTokenFromEnv?: string,
  env: Record<string, string | undefined> = process.env,
): BootstrapResult {
  const provided = adminTokenFromEnv?.trim() ?? '';
  if (provided.length > 0 && !TOKEN_PATTERN.test(provided)) {
    throw new Error('NOVACORTEX_ADMIN_TOKEN is not a valid admin token');
  }

  const lines: string[] = [];
  const ctx = secretModeContext(dataDir, env, lines);
  if (ctx.allowInsecure) lines.push(OPT_OUT_WARNING);
  prepareDataDir(dataDir, ctx);
  const secretsPath = path.join(dataDir, 'secrets.json');
  const tokenPath = path.join(dataDir, 'admin-token');

  const secret = loadOrCreate(secretsPath, (file) => readSecret(file, ctx), () => {
    const value = randomBytes(32).toString('base64url');
    return { value, body: `${JSON.stringify({ secret: value })}\n` };
  }, ctx).value;

  let adminToken: string;
  if (provided.length > 0) {
    adminToken = provided;
    writePrivate(tokenPath, `${adminToken}\n`, ctx);
    lines.push('admin token taken from the environment');
  } else {
    const created = loadOrCreate(tokenPath, (file) => readToken(file, ctx), () => {
      const value = `nc_pat_${randomBytes(24).toString('base64url')}`;
      return { value, body: `${value}\n` };
    }, ctx);
    adminToken = created.value;
    if (created.created) lines.push(`admin token: ${adminToken}`);
  }

  return { secret, adminToken, lines };
}
