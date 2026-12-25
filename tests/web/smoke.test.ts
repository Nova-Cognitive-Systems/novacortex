/**
 * Web UI smoke: same-origin login flow and memories list (K.12 / C-14).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { isWebUiAvailable, stopDedicatedWebTestShell, webTestUrl } from '../helpers/web-test-runtime.js';

let WEB_URL = webTestUrl();
const apiToken = () => process.env['API_TOKEN'] ?? process.env['NOVACORTEX_TEST_TOKEN'];

let webAvailable = false;

beforeAll(async () => {
  WEB_URL = webTestUrl();
  webAvailable = await isWebUiAvailable();
  WEB_URL = webTestUrl();
}, 120_000);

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