/**
 * Public /health is exactly {status}. A memories:read token may add counters.
 * Neither form contains a namespace name, including one supplied on the request.
 */
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../packages/shell/src/http/app.js';
import { tokenService } from '../../packages/shell/src/http/middleware/auth.js';
import { TokenService } from '../../packages/shell/src/services/token-service.js';
import { FakeSurreal } from '../helpers/fake-surreal.js';

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  }
});

async function listen(app: ReturnType<typeof createApp>): Promise<number> {
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  return address.port;
}

async function mint(template: 'admin-readonly' | 'knowledge-ingest'): Promise<string> {
  const fake = new FakeSurreal();
  const svc = new TokenService(fake);
  await svc.connect({ url: '', user: '', pass: '', namespace: '', database: '' });
  for (const key of Object.getOwnPropertyNames(Object.getPrototypeOf(svc))) {
    if (key === 'constructor') continue;
    const fn = (svc as unknown as Record<string, unknown>)[key];
    if (typeof fn === 'function') {
      (tokenService as unknown as Record<string, unknown>)[key] = fn.bind(svc);
    }
  }
  const created = await svc.create({ template, name: template });
  return created.token;
}

describe('GET /health privacy', () => {
  it('returns only status and no namespace name without a token', async () => {
    const port = await listen(createApp());
    const response = await fetch(`http://127.0.0.1:${port}/health?namespace=hidden-tenant`, {
      headers: { 'X-Namespace': 'hidden-tenant' },
    });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).toBe('{"status":"healthy"}');
    expect(text).not.toContain('hidden-tenant');
    expect(text.toLowerCase()).not.toContain('namespace');
  });

  it('adds counters for memories:read and still omits namespace names', async () => {
    const token = await mint('admin-readonly');
    const port = await listen(createApp({
      statsFor: async () => ({ totalMemories: 2 }),
    }));
    const response = await fetch(`http://127.0.0.1:${port}/health?namespace=hidden-tenant`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Namespace': 'hidden-tenant',
      },
    });
    const text = await response.text();
    const body = JSON.parse(text) as { status: string; stats: { totalMemories: number } };
    expect(response.status).toBe(200);
    expect(body.status).toBe('healthy');
    expect(body.stats.totalMemories).toBe(2);
    expect(Object.keys(body).sort()).toEqual(['stats', 'status']);
    expect(Object.keys(body.stats)).toEqual(['totalMemories']);
    expect(text).not.toContain('hidden-tenant');
    expect(text.toLowerCase()).not.toContain('namespace');
  });

  it('adds rerankAmxDenied for memories:read when a reranker is configured', async () => {
    const token = await mint('admin-readonly');
    const port = await listen(createApp({
      statsFor: async () => ({ totalMemories: 2 }),
      memory: {
        service: {
          getRerankProvider: () => ({ stats: () => ({ amxDenied: true }) }),
        },
      } as never,
    }));
    const anonymous = await fetch(`http://127.0.0.1:${port}/health`);
    expect(await anonymous.text()).toBe('{"status":"healthy"}');

    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = JSON.parse(await response.text()) as { stats: { totalMemories: number; rerankAmxDenied?: boolean } };
    expect(response.status).toBe(200);
    expect(body.stats.totalMemories).toBe(2);
    expect(body.stats.rerankAmxDenied).toBe(true);
  });

  it('keeps the public body when the token lacks memories:read', async () => {
    const token = await mint('knowledge-ingest');
    const port = await listen(createApp({
      statsFor: async () => ({ totalMemories: 2 }),
    }));
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(await response.text()).toBe('{"status":"healthy"}');
  });
});
