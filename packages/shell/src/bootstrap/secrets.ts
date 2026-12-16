import { randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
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
const SECRET_FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;
const GROUP_OR_WORLD_WRITE = 0o022;
const INSECURE_SECRET_PERMS = 'NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS';
const MODE_REMEDY = 'Mount the data volume so mode bits are stored (for example fmask=0177,dmask=0077).';
const OWNER_REMEDY = 'Give the data directory and the secret files to the service user with chown, or mount the volume with that uid and gid.';
const OPT_OUT_WARNING = `WARNING: ${INSECURE_SECRET_PERMS}=1 is set. Insecure secret permissions are allowed. This warning is logged on every start.`;

interface SecretModeContext {
  dataDir: string;
  allowInsecure: boolean;
  ignoredOptOut: boolean;
  lines: string[];
}

interface ModeStatus {
  ok: boolean;
  found: string;
}

type OwnerStatus = 'ok' | 'other-user' | 'unverifiable';

interface StatView {
  mode: ModeStatus;
  owner: OwnerStatus;
}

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

function secretModeContext(
  dataDir: string,
  env: Record<string, string | undefined>,
  lines: string[],
): SecretModeContext {
  const value = env[INSECURE_SECRET_PERMS];
  if (value === undefined) {
    return { dataDir, allowInsecure: false, ignoredOptOut: false, lines };
  }
  if (value === '1') {
    return { dataDir, allowInsecure: true, ignoredOptOut: false, lines };
  }
  lines.push(`${INSECURE_SECRET_PERMS} is ignored because the value is not 1`);
  return { dataDir, allowInsecure: false, ignoredOptOut: true, lines };
}

function secretFileLabel(dataDir: string, file: string): string {
  const relative = path.relative(dataDir, file);
  if (relative === 'secrets.json' || relative === 'admin-token') return relative;
  const base = path.basename(file);
  if (base === 'secrets.json' || base === 'admin-token') return base;
  return 'secret-file';
}

function modeStatus(mode: unknown, acceptable: (bits: number) => boolean): ModeStatus {
  if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0) {
    return { ok: false, found: 'unverifiable' };
  }
  const bits = mode & 0o777;
  const found = `0${bits.toString(8).padStart(3, '0')}`;
  return { ok: acceptable(bits), found };
}

function fileModeOk(bits: number): boolean {
  return bits === SECRET_FILE_MODE;
}

function directoryModeOk(bits: number): boolean {
  return (bits & GROUP_OR_WORLD_WRITE) === 0;
}

function processUid(): number | undefined {
  return typeof process.getuid === 'function' ? process.getuid() : undefined;
}

function ownerOf(uid: number | undefined): OwnerStatus {
  const self = processUid();
  if (self === undefined || uid === undefined) return 'unverifiable';
  if (uid !== self) return 'other-user';
  return 'ok';
}

function readStat(file: string, acceptable: (bits: number) => boolean): StatView {
  try {
    const info = statSync(file);
    const uid = typeof info.uid === 'number' ? info.uid : undefined;
    return { mode: modeStatus(info.mode, acceptable), owner: ownerOf(uid) };
  } catch (error) {
    const code = errnoCode(error);
    // A missing or denied stat is not a mode-bit result. Callers retry a lost
    // race or refuse without offering the opt-out.
    if (code === 'ENOENT' || code === 'EPERM' || code === 'EACCES') throw error;
    return { mode: { ok: false, found: 'unverifiable' }, owner: 'unverifiable' };
  }
}

function tightenAndRead(
  file: string,
  mode: number,
  acceptable: (bits: number) => boolean,
): StatView {
  const first = readStat(file, acceptable);
  // A directory or file owned by someone else, or whose owner cannot be read,
  // is left untouched. chmod would change a tree this process does not own.
  if (first.owner !== 'ok') return first;
  try {
    chmodSync(file, mode);
  } catch {
    // A later stat decides. Opt-out must not surface the raw chmod error.
  }
  return readStat(file, acceptable);
}

function viewDetail(view: StatView): string | undefined {
  const parts: string[] = [];
  if (!view.mode.ok) parts.push(`mode ${view.mode.found}`);
  if (view.owner === 'other-user') parts.push('owned by another user');
  if (view.owner === 'unverifiable') parts.push('owner unverifiable');
  if (parts.length === 0) return undefined;
  return parts.join(', ');
}

function expectedPhrase(view: StatView, modeName: string): string {
  const modeBad = !view.mode.ok;
  const ownerBad = view.owner !== 'ok';
  if (modeBad && ownerBad) return `${modeName} and the process uid`;
  if (ownerBad) return 'the process uid';
  return modeName;
}

function remedyFor(view: StatView): string {
  const parts: string[] = [];
  if (!view.mode.ok) parts.push(MODE_REMEDY);
  if (view.owner !== 'ok') parts.push(OWNER_REMEDY);
  return parts.join(' ');
}

function permissionText(label: string, view: StatView, expectedMode: string, ctx: SecretModeContext): string {
  const detail = viewDetail(view) ?? 'unverifiable';
  const expected = expectedPhrase(view, expectedMode);
  const remedy = remedyFor(view);
  if (ctx.allowInsecure) {
    return `WARNING: ${label} is ${detail}, expected ${expected}. ${remedy} Startup continues because ${INSECURE_SECRET_PERMS}=1.`;
  }
  const ignored = ctx.ignoredOptOut
    ? ` ${INSECURE_SECRET_PERMS} is ignored because the value is not 1.`
    : '';
  return `refusing to start: ${label} is ${detail}, expected ${expected}. ${remedy} Set ${INSECURE_SECRET_PERMS}=1 to continue.${ignored}`;
}

function fsRefusal(label: string): Error {
  return new Error(`refusing to start: ${label} could not be read or written`);
}

function rethrowFs(error: unknown, label: string): never {
  if (error instanceof Error && error.message.startsWith('refusing to start:')) throw error;
  const code = errnoCode(error);
  if (code === 'ENOENT' || code === 'EPERM' || code === 'EACCES') {
    throw fsRefusal(label);
  }
  throw error;
}

// The shell runs in the Linux container. POSIX mode and uid are checked on
// every host. A missing uid is unverifiable, so startup stops unless the
// opt-out is exactly 1.
function enforceView(label: string, view: StatView, expectedMode: string, ctx: SecretModeContext): void {
  const detail = viewDetail(view);
  if (!detail) return;
  const message = permissionText(label, view, expectedMode, ctx);
  if (ctx.allowInsecure) {
    ctx.lines.push(message);
    return;
  }
  throw new Error(message);
}

function enforceSecretFile(file: string, ctx: SecretModeContext): void {
  const label = secretFileLabel(ctx.dataDir, file);
  let view: StatView;
  try {
    view = tightenAndRead(file, SECRET_FILE_MODE, fileModeOk);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') throw error;
    rethrowFs(error, label);
  }
  enforceView(label, view, '0600', ctx);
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

function prepareDataDir(dataDir: string, ctx: SecretModeContext): void {
  try {
    mkdirSync(dataDir, { recursive: true });
  } catch (error) {
    rethrowFs(error, 'data directory');
  }
  let view: StatView;
  try {
    view = tightenAndRead(dataDir, DIRECTORY_MODE, directoryModeOk);
  } catch (error) {
    rethrowFs(error, 'data directory');
  }
  enforceView('data directory', view, 'no group or world write', ctx);
  if (view.owner === 'ok') return;
  try {
    accessSync(dataDir, constants.W_OK | constants.X_OK);
  } catch {
    throw new Error('data directory is not writable');
  }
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
