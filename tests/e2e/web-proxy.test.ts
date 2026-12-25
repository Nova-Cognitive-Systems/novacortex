/**
 * Web Proxy E2E Tests
 * The shell serves the web UI and answers /api/v1/* itself, on one origin.
 *
 * Runs against the shell with the web UI that tests/globalSetup.ts starts
 * (WEB_URL). A missing UI fails the file in beforeAll: no test passes
 * without asserting.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { requireWebUi, webToken } from '../helpers/web.js';

let WEB_URL = '';

beforeAll(async () => {
  WEB_URL = await requireWebUi();
});

async function webApi<T = unknown>(path: string, options?: RequestInit): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...options?.headers as Record<string, string>,
  };
  headers['Authorization'] = `Bearer ${webToken()}`;
  const res = await fetch(`${WEB_URL}/api/v1${path}`, { ...options, headers });
  const data = res.status === 204 ? undefined : await res.json();
  return { status: res.status, data: data as T };
}

describe('Web Proxy Route', () => {
  it('proxies /api/v1/health to backend', async () => {
    const { status, data } = await webApi<{ status: string }>('/health');
    expect(status).toBe(200);
    expect(data.status).toBe('healthy');
  });

  it('proxies /api/v1/stats to backend', async () => {
    const { status, data } = await webApi<{ total: number }>('/stats');
    expect(status).toBe(200);
    expect(typeof data.total).toBe('number');
  });

  it('proxies /api/v1/memories GET to backend', async () => {
    const { status, data } = await webApi<{ data: unknown[]; count: number }>('/memories');
    expect(status).toBe(200);
    expect(Array.isArray(data.data)).toBe(true);
  });

  it('proxies /api/v1/memories POST to backend', async () => {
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
    const { status, data } = await webApi<{ data: string[] }>('/namespaces');
    expect(status).toBe(200);
    expect(Array.isArray(data.data)).toBe(true);
  });
});

describe('Web Pages', () => {
  const pages = ['/', '/memories', '/graph', '/knowledge', '/namespaces', '/settings', '/agents', '/processor'];

  for (const page of pages) {
    it(`GET ${page} returns 200`, async () => {
      const res = await fetch(`${WEB_URL}${page}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('<!DOCTYPE html');
    });
  }
});
