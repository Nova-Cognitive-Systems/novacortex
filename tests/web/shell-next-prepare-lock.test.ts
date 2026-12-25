import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('shell-next-prepare-lock', () => {
  it('serializes concurrent prepare work per web directory', async () => {
    const { withNextPrepareLock } = await import('../../packages/web/shell-next-prepare-lock.js');
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-lock-'));
  try {
    let active = 0;
    let peak = 0;
    const work = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 80));
      active -= 1;
    };
    await Promise.all([
      withNextPrepareLock(dir, work),
      withNextPrepareLock(dir, work),
    ]);
    expect(peak).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  });

  it('hostId in owner.json does not embed the pid', async () => {
    const { withNextPrepareLock } = await import('../../packages/web/shell-next-prepare-lock.js');
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-lock-owner-'));
    try {
      await withNextPrepareLock(dir, async () => {
        const ownerPath = path.join(dir, '.next/.nc-prepare-lock/owner.json');
        const { readFile } = await import('node:fs/promises');
        const payload = JSON.parse(await readFile(ownerPath, 'utf8')) as { hostId?: string; pid?: number };
        expect(payload.pid).toBe(process.pid);
        expect(payload.hostId).not.toContain(String(process.pid));
        expect(payload.hostId).not.toContain(':');
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});