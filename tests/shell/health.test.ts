import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(import.meta.dirname, '../..');
const APP_PATH = path.join(REPO, 'packages/shell/src/http/app.ts');

async function loadAppFactory() {
  if (!existsSync(APP_PATH)) {
    expect.fail('packages/shell/src/http/app.ts is not implemented yet');
  }
  return import(pathToFileURL(APP_PATH).href) as Promise<{
    createApp: () => import('express').Express;
  }>;
}

async function requestHealth(app: import('express').Express): Promise<{ status: number; body: unknown }> {
  const server: Server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  try {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    const body = await res.json();
    return { status: res.status, body };
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

describe('GET /health', () => {
  it('returns only status healthy without auth', async () => {
    const { createApp } = await loadAppFactory();
    const { status, body } = await requestHealth(createApp());
    expect(status).toBe(200);
    expect(body).toEqual({ status: 'healthy' });
    expect(Object.keys(body as object).sort()).toEqual(['status']);
  });
});