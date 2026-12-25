/** Source for `shell-next-prepare-lock.js` (regenerate with `npm run build:prepare-lock` in packages/web). */
import { randomBytes } from 'node:crypto';
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';

const HEARTBEAT_STALE_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 300_000;

interface LockOwner {
  pid?: number;
  bootId?: string;
  hostId?: string;
  pidNs?: string;
  token?: string;
  startedAt?: number;
  heartbeatAt?: number;
  expiresAt?: number;
}

let cachedBootId: string | undefined;
let cachedHostId: string | undefined;
let cachedPidNs: string | undefined;

function machineBootId(): string {
  if (cachedBootId !== undefined) return cachedBootId;
  try {
    const raw = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').replace(/-/g, '').slice(0, 16).toLowerCase();
    if (/^[0-9a-f]{16}$/.test(raw)) {
      cachedBootId = raw;
      return raw;
    }
  } catch {
    // Fall through when the kernel boot id is unreadable.
  }
  cachedBootId = randomBytes(8).toString('hex');
  return cachedBootId;
}

function hostId(): string {
  if (cachedHostId !== undefined) return cachedHostId;
  cachedHostId = process.env['HOSTNAME'] ?? 'unknown';
  return cachedHostId;
}

function pidNamespace(): string {
  if (cachedPidNs !== undefined) return cachedPidNs;
  try {
    cachedPidNs = readlinkSync('/proc/self/ns/pid');
  } catch {
    cachedPidNs = '';
  }
  return cachedPidNs;
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function sameMachine(parsed: LockOwner): boolean {
  return typeof parsed.hostId !== 'string' || parsed.hostId.length === 0 || parsed.hostId === hostId();
}

function samePidNamespace(parsed: LockOwner): boolean {
  const local = pidNamespace();
  if (!local) return true;
  if (typeof parsed.pidNs !== 'string' || parsed.pidNs.length === 0) return true;
  return parsed.pidNs === local;
}

function lockGeneration(parsed: LockOwner | null): string {
  if (!parsed) return 'missing';
  if (typeof parsed.token === 'string' && parsed.token.length > 0) return `token:${parsed.token}`;
  return [
    'legacy',
    parsed.pid ?? '',
    parsed.bootId ?? '',
    parsed.hostId ?? '',
    parsed.pidNs ?? '',
    parsed.heartbeatAt ?? '',
    parsed.startedAt ?? '',
  ].join(':');
}

function retryableLockError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTEMPTY';
}

async function readOwner(lockDir: string): Promise<LockOwner | null> {
  try {
    return JSON.parse(await readFile(path.join(lockDir, 'owner.json'), 'utf8')) as LockOwner;
  } catch {
    return null;
  }
}

async function lockIsStale(lock: string, now: number): Promise<boolean> {
  const ownerPath = path.join(lock, 'owner.json');
  try {
    const parsed = JSON.parse(await readFile(ownerPath, 'utf8')) as LockOwner;
    const local = sameMachine(parsed) && samePidNamespace(parsed);
    if (local && typeof parsed.bootId === 'string' && parsed.bootId !== machineBootId()) return true;
    if (local && typeof parsed.pid === 'number' && parsed.pid === process.pid && parsed.bootId && parsed.bootId !== machineBootId()) {
      return true;
    }
    if (local && typeof parsed.pid === 'number' && !pidAlive(parsed.pid)) return true;
    const heartbeat = typeof parsed.heartbeatAt === 'number'
      ? parsed.heartbeatAt
      : (typeof parsed.startedAt === 'number' ? parsed.startedAt : 0);
    if (now - heartbeat > HEARTBEAT_STALE_MS) return true;
    if (typeof parsed.expiresAt === 'number' && now > parsed.expiresAt) return true;
    return false;
  } catch {
    try {
      const info = await stat(ownerPath);
      return now - info.mtimeMs > HEARTBEAT_STALE_MS;
    } catch {
      try {
        const info = await stat(lock);
        return now - info.mtimeMs > HEARTBEAT_STALE_MS;
      } catch {
        return false;
      }
    }
  }
}

function lockHeld(current: LockOwner | null, token: string): boolean {
  return current !== null && current.token === token;
}

async function publishLockDirectory(parentDir: string, dest: string, payload: LockOwner): Promise<boolean> {
  try {
    await stat(dest);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const stage = path.join(parentDir, `${path.basename(dest)}.stage.${randomBytes(6).toString('hex')}`);
  await mkdir(stage);
  try {
    await writeFile(path.join(stage, 'owner.json'), JSON.stringify(payload));
    try {
      await rename(stage, dest);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'ENOTEMPTY' || code === 'EISDIR') return false;
      throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function retireStaleLock(target: string, judged: string, nowMs: number): Promise<boolean> {
  const current = lockGeneration(await readOwner(target));
  if (current !== judged || !(await lockIsStale(target, nowMs))) return false;
  const tomb = `${target}.${randomBytes(6).toString('hex')}.tomb`;
  try {
    await rename(target, tomb);
  } catch (error) {
    if (retryableLockError(error)) return false;
    throw error;
  }
  const moved = lockGeneration(await readOwner(tomb));
  if (moved !== judged || !(await lockIsStale(tomb, nowMs))) {
    try {
      await rename(tomb, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'ENOENT') throw error;
    }
    return false;
  }
  await rm(tomb, { recursive: true, force: true });
  return true;
}

async function writeOwnerHeartbeat(ownerPath: string, owner: LockOwner, token: string): Promise<boolean> {
  try {
    const current = JSON.parse(await readFile(ownerPath, 'utf8')) as LockOwner;
    if (current.token !== token) return false;
    await writeFile(ownerPath, JSON.stringify(owner));
    return true;
  } catch {
    return false;
  }
}

async function releaseIfHeld(lockDir: string, token: string): Promise<void> {
  const owner = await readOwner(lockDir);
  if (!lockHeld(owner, token)) return;
  const tomb = `${lockDir}.${randomBytes(6).toString('hex')}.tomb`;
  try {
    await rename(lockDir, tomb);
    await rm(tomb, { recursive: true, force: true });
  } catch {
  }
}

/** Exclusive Next.js prepare lock (same acquisition pattern as embedding model download). */
export async function withNextPrepareLock<T>(
  webDir: string,
  run: () => Promise<T>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const parentDir = path.join(webDir, '.next');
  const lockDir = path.join(parentDir, '.nc-prepare-lock');
  const deadline = Date.now() + timeoutMs;
  const token = randomBytes(8).toString('hex');
  const startedAt = Date.now();
  const expiresAt = startedAt + timeoutMs;
  const owner = (heartbeatAt: number): LockOwner => ({
    pid: process.pid,
    bootId: machineBootId(),
    hostId: hostId(),
    pidNs: pidNamespace(),
    token,
    startedAt,
    heartbeatAt,
    expiresAt,
  });

  let publishedOnce = false;
  for (;;) {
    if (Date.now() > deadline) throw new Error('timed out waiting for Next.js prepare lock');
    if (publishedOnce && lockHeld(await readOwner(lockDir), token)) break;
    let published = false;
    try {
      await mkdir(parentDir, { recursive: true });
      published = await publishLockDirectory(parentDir, lockDir, owner(Date.now()));
    } catch (error) {
      if (!retryableLockError(error)) throw error;
      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
      continue;
    }
    if (published) {
      publishedOnce = true;
      if (lockHeld(await readOwner(lockDir), token)) break;
      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
      continue;
    }
    try {
      await stat(lockDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
        continue;
      }
      throw error;
    }
    const judgedAt = Date.now();
    const judged = lockGeneration(await readOwner(lockDir));
    if (!(await lockIsStale(lockDir, judgedAt))) {
      await new Promise((resolve) => {
        setTimeout(resolve, 200);
      });
      continue;
    }
    await retireStaleLock(lockDir, judged, judgedAt);
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }

  const ownerPath = path.join(lockDir, 'owner.json');
  const beat = setInterval(() => {
    void writeOwnerHeartbeat(ownerPath, owner(Date.now()), token).then((held) => {
      if (!held) clearInterval(beat);
    });
  }, 1000);
  beat.unref();
  try {
    return await run();
  } finally {
    clearInterval(beat);
    await releaseIfHeld(lockDir, token);
  }
}


