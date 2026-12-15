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
const SECRET_FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;
const GROUP_OR_WORLD_WRITE = 0o022;
const INSECURE_SECRET_PERMS = 'NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS';
const REMEDY = 'Mount the data volume so mode bits are stored (for example fmask=0177,dmask=0077).';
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

function discardTemporary(temporary: string): void {
  try {
    unlinkSync(temporary);
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error;
  }
}

function fileExists(file: string): boolean {
  try {
    accessSync(file, constants.F_OK);
    return true;
  } catch {
    return false;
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
  } catch {
    return { mode: { ok: false, found: 'unverifiable' }, owner: 'unverifiable' };
  }
}

function tightenAndRead(
  file: string,
  mode: number,
  acceptable: (bits: number) => boolean,
  ctx: SecretModeContext,
): StatView {
  const first = readStat(file, acceptable);
  if (first.owner !== 'ok' && !ctx.allowInsecure) return first;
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

function permissionText(label: string, detail: string, expected: string, ctx: SecretModeContext): string {
  if (ctx.allowInsecure) {
    return `WARNING: ${label} is ${detail}, expected ${expected}. ${REMEDY} Startup continues because ${INSECURE_SECRET_PERMS}=1.`;
  }
  const ignored = ctx.ignoredOptOut
    ? ` ${INSECURE_SECRET_PERMS} is ignored because the value is not 1.`
    : '';
  return `refusing to start: ${label} is ${detail}, expected ${expected}. ${REMEDY} Set ${INSECURE_SECRET_PERMS}=1 to continue.${ignored}`;
}

// The shell runs in the Linux container. POSIX mode and uid are checked on
// every host. A missing uid is unverifiable, so startup stops unless the
// opt-out is exactly 1.
function enforceView(label: string, view: StatView, expectedMode: string, ctx: SecretModeContext): void {
  const detail = viewDetail(view);
  if (!detail) return;
  const message = permissionText(label, detail, expectedPhrase(view, expectedMode), ctx);
  if (ctx.allowInsecure) {
    ctx.lines.push(message);
    return;
  }
  throw new Error(message);
}

function enforceSecretFile(file: string, ctx: SecretModeContext, created: boolean): void {
  const view = tightenAndRead(file, SECRET_FILE_MODE, fileModeOk, ctx);
  try {
    enforceView(secretFileLabel(ctx.dataDir, file), view, '0600', ctx);
  } catch (error) {
    if (created) discardTemporary(file);
    throw error;
  }
}

function writePrivate(file: string, contents: string, ctx: SecretModeContext): void {
  const temporary = temporaryPath(file);
  const created = !fileExists(file);
  try {
    writeFileSync(temporary, contents, { encoding: 'utf8', mode: SECRET_FILE_MODE, flag: 'wx' });
    chmodSync(temporary, SECRET_FILE_MODE);
    renameSync(temporary, file);
    enforceSecretFile(file, ctx, created);
  } catch (error) {
    discardTemporary(temporary);
    if (created) discardTemporary(file);
    throw error;
  }
}

function claimByReplace(temporary: string, file: string, ctx: SecretModeContext): boolean {
  try {
    writeFileSync(file, '', { encoding: 'utf8', mode: SECRET_FILE_MODE, flag: 'wx' });
    chmodSync(file, SECRET_FILE_MODE);
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') return false;
    throw error;
  }
  try {
    renameSync(temporary, file);
    enforceSecretFile(file, ctx, true);
    return true;
  } catch (error) {
    discardTemporary(file);
    throw error;
  }
}

function claimNewFile(file: string, contents: string, ctx: SecretModeContext): boolean {
  const temporary = temporaryPath(file);
  let created = false;
  try {
    writeFileSync(temporary, contents, { encoding: 'utf8', mode: SECRET_FILE_MODE, flag: 'wx' });
    chmodSync(temporary, SECRET_FILE_MODE);
    try {
      linkSync(temporary, file);
      created = true;
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'EEXIST') return false;
      if (code !== undefined && UNSUPPORTED_LINK.has(code)) return claimByReplace(temporary, file, ctx);
      throw error;
    }
    enforceSecretFile(file, ctx, true);
    created = false;
    return true;
  } catch (error) {
    if (created) discardTemporary(file);
    throw error;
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
      if (error instanceof Error && error.message.startsWith('refusing to start:')) throw error;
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
  ctx: SecretModeContext,
): { value: string; created: boolean } {
  const existing = readExisting(file, read);
  if (existing !== undefined) return { value: existing, created: false };
  const created = create();
  if (!claimNewFile(file, created.body, ctx)) return { value: readWinner(file, read), created: false };
  return { value: created.value, created: true };
}

function prepareDataDir(dataDir: string, ctx: SecretModeContext): void {
  mkdirSync(dataDir, { recursive: true });
  const view = tightenAndRead(dataDir, DIRECTORY_MODE, directoryModeOk, ctx);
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
  enforceSecretFile(file, ctx, false);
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
  enforceSecretFile(file, ctx, false);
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
