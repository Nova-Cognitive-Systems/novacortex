/**
 * Mode and owner checks for the data directory and the secret files, and the
 * start refusals they produce.
 */
import { accessSync, chmodSync, constants, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

export const SECRET_FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;
const GROUP_OR_WORLD_WRITE = 0o022;
const INSECURE_SECRET_PERMS = 'NOVACORTEX_ALLOW_INSECURE_SECRET_PERMS';
const MODE_REMEDY = 'Mount the data volume so mode bits are stored (for example fmask=0177,dmask=0077).';
const OWNER_REMEDY = 'Give the data directory and the secret files to the service user with chown, or mount the volume with that uid and gid.';
export const OPT_OUT_WARNING = `WARNING: ${INSECURE_SECRET_PERMS}=1 is set. Insecure secret permissions are allowed. This warning is logged on every start.`;

export interface SecretModeContext {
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

export interface StatView {
  mode: ModeStatus;
  owner: OwnerStatus;
}

export function errnoCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

export function secretModeContext(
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

export function secretFileLabel(dataDir: string, file: string): string {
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

export function fileModeOk(bits: number): boolean {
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

export function readStat(file: string, acceptable: (bits: number) => boolean): StatView {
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

export function rethrowFs(error: unknown, label: string): never {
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
export function enforceView(label: string, view: StatView, expectedMode: string, ctx: SecretModeContext): void {
  const detail = viewDetail(view);
  if (!detail) return;
  const message = permissionText(label, view, expectedMode, ctx);
  if (ctx.allowInsecure) {
    ctx.lines.push(message);
    return;
  }
  throw new Error(message);
}

export function enforceSecretFile(file: string, ctx: SecretModeContext): void {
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

export function prepareDataDir(dataDir: string, ctx: SecretModeContext): void {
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
