/**
 * Web UI smoke: same-origin login flow and memories list (K.12 / C-14).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ensureWebProductionBuild } from '../e2e/web-proxy.test.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

function resolveWebUrl(): string {
  if (process.env['WEB_URL']) return process.env['WEB_URL'];
  const base = process.env['NOVACORTEX_BASE_URL'] ?? process.env['API_URL'];
  if (base) return base.replace(/\/$/, '').replace(/\/api\/v1\/?$/, '');
  const rest = process.env['NOVACORTEX_TEST_REST_URL'] ?? process.env['NOVACORTEX_REST_URL'];
  if (rest) return rest.replace(/\/api\/v1\/?$/, '');
  return 'http://localhost:3000';
}

let WEB_URL = resolveWebUrl();
let webShell: ShellServer | undefined;

const apiToken = () => process.env['API_TOKEN'] ?? process.env['NOVACORTEX_TEST_TOKEN'];

let webAvailable = false;

beforeAll(async () => {
  ensureWebProductionBuild();
  webShell = await startShellServer({
    license: 'enterprise',
    env: { NOVACORTEX_SERVE_WEB: '1', NODE_ENV: 'production' },
  });
  process.env['NOVACORTEX_BASE_URL'] = webShell.baseUrl;
  process.env['API_URL'] = webShell.restUrl;
  process.env['API_TOKEN'] = webShell.adminToken;
  WEB_URL = webShell.baseUrl;
  try {
    const res = await fetch(`${WEB_URL}/`, { signal: AbortSignal.timeout(15_000) });
    webAvailable = res.ok || res.status < 500;
  } catch {
    webAvailable = false;
  }
}, 120_000);

afterAll(async () => {
  await webShell?.stop();
  webShell = undefined;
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
    expect(apiToken()).toBeTruthy();

    const marker = `web-smoke-${Date.now()}`;
    const created = await fetch(`${WEB_URL}/api/v1/memories`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken()}`,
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
      headers: { Authorization: `Bearer ${apiToken()}` },
    });
    expect(whoami.status).toBe(200);

    const list = await fetch(`${WEB_URL}/api/v1/memories?namespace=default&limit=50`, {
      headers: { Authorization: `Bearer ${apiToken()}` },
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
