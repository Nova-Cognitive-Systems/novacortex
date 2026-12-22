/**
 * Web Proxy E2E Tests
 * Tests the Next.js UI served from the shell on the same origin as /api/v1 (K.12).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ensureWebProductionBuild } from '../helpers/ensure-web-build.js';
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
  webShell = await startShellServer({ license: 'enterprise', web: true });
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

async function webApi<T = unknown>(path: string, options?: RequestInit): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(apiToken() ? { Authorization: `Bearer ${apiToken()}` } : {}),
    ...(options?.headers as Record<string, string> | undefined),
  };
  const res = await fetch(`${WEB_URL}/api/v1${path}`, { ...options, headers });
  const text = await res.text();
  const data = text ? JSON.parse(text) as T : undefined as T;
  return { status: res.status, data };
}

describe('Web Proxy Route', () => {
  it('proxies /api/v1/health to backend', async () => {
    expect(webAvailable).toBe(true);
    const { status, data } = await webApi<{ status: string }>('/health');
    expect(status).toBe(200);
    expect(data.status).toBe('healthy');
  });

  it('proxies /api/v1/stats to backend', async () => {
    expect(webAvailable).toBe(true);
    const { status, data } = await webApi<{ total: number }>('/stats');
    expect(status).toBe(200);
    expect(typeof data.total).toBe('number');
  });

  it('proxies /api/v1/memories GET to backend', async () => {
    expect(webAvailable).toBe(true);
    const { status, data } = await webApi<{ data: unknown[]; count: number }>('/memories');
    expect(status).toBe(200);
    expect(Array.isArray(data.data)).toBe(true);
  });

  it('proxies /api/v1/memories POST to backend', async () => {
    expect(webAvailable).toBe(true);
    const { status, data } = await webApi<{ id: { id: string } }>('/memories', {
      method: 'POST',
      body: JSON.stringify({
        content: 'E2E proxy test memory',
        memoryType: 'working',
        namespace: 'test_e2e_proxy',
        salience: 3,
      }),
    });
    expect(status).toBe(201);
    expect(data.id.id).toBeTruthy();
  });

  it('proxies /api/v1/namespaces to backend', async () => {
    expect(webAvailable).toBe(true);
    const { status, data } = await webApi<{ data: string[] }>('/namespaces');
    expect(status).toBe(200);
    expect(Array.isArray(data.data)).toBe(true);
  });
});

describe('Web Pages', () => {
  const pages = ['/', '/memories', '/graph', '/knowledge', '/namespaces', '/settings', '/agents', '/processor'];

  for (const page of pages) {
    it(`GET ${page} returns 200`, async () => {
      expect(webAvailable).toBe(true);
      const res = await fetch(`${WEB_URL}${page}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('<!DOCTYPE html');
    });
  }
});