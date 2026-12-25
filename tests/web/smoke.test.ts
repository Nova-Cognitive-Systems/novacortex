/**
 * Web UI smoke: same-origin login flow and memories list (K.12 / C-14).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { isWebUiAvailable, stopDedicatedWebTestShell, webApiToken, webTestUrl } from '../helpers/web-test-runtime.js';

let WEB_URL = webTestUrl();
let webAvailable = false;

beforeAll(async () => {
  webAvailable = await isWebUiAvailable();
  WEB_URL = webTestUrl();
});

afterAll(async () => {
  await stopDedicatedWebTestShell();
});

describe('web smoke', () => {
  it('serves the app root as HTML', async () => {
    expect(webAvailable).toBe(true);
    const res = await fetch(`${WEB_URL}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<!DOCTYPE html');
    expect(html).toMatch(/NovaCortex/i);
  });

  it('login page loads and mentions the admin-token path', async () => {
    expect(webAvailable).toBe(true);
    const res = await fetch(`${WEB_URL}/login`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<!DOCTYPE html');
    expect(html).toMatch(/NovaCortex/i);
    expect(html).toContain('/data/admin-token');
  });

  it('stores a memory and lists it via same-origin /api/v1 with the admin token', async () => {
    expect(webAvailable).toBe(true);
    expect(webApiToken()).toBeTruthy();

    const marker = `web-smoke-${Date.now()}`;
    const created = await fetch(`${WEB_URL}/api/v1/memories`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${webApiToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        content: marker,
        memoryType: 'working',
        namespace: 'default',
        salience: 5,
      }),
    });
    expect(created.status).toBe(201);

    const whoami = await fetch(`${WEB_URL}/api/v1/auth/whoami`, {
      headers: { Authorization: `Bearer ${webApiToken()}` },
    });
    expect(whoami.status).toBe(200);

    const list = await fetch(`${WEB_URL}/api/v1/memories?namespace=default&limit=50`, {
      headers: { Authorization: `Bearer ${webApiToken()}` },
    });
    expect(list.status).toBe(200);
    const payload = await list.json() as { data: Array<{ content?: string }> };
    expect(payload.data.some((row) => row.content === marker)).toBe(true);
  });

  it('serves the /memories app shell used by the client-side list after login', async () => {
    expect(webAvailable).toBe(true);
    const page = await fetch(`${WEB_URL}/memories`);
    expect(page.status).toBe(200);
    const memoriesHtml = await page.text();
    expect(memoriesHtml).toContain('<!DOCTYPE html');
    expect(memoriesHtml).toMatch(/memories\/page/);
    expect(memoriesHtml).toContain('href="/memories"');
  });
});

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