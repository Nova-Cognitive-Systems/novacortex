/**
 * CORS is closed unless CORS_ORIGINS names the browser origin.
 * An empty allowlist must not emit Access-Control-Allow-Origin.
 */
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../packages/shell/src/http/app.js';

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

describe('CORS', () => {
  const saved = process.env['CORS_ORIGINS'];

  afterEach(() => {
    if (saved === undefined) delete process.env['CORS_ORIGINS'];
    else process.env['CORS_ORIGINS'] = saved;
  });

  it('omits Access-Control-Allow-Origin when CORS_ORIGINS is unset', async () => {
    delete process.env['CORS_ORIGINS'];
    const port = await listen(createApp());
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: 'https://allowed.example' },
    });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('allows only origins listed in CORS_ORIGINS', async () => {
    process.env['CORS_ORIGINS'] = 'https://allowed.example';
    const port = await listen(createApp());
    const allowed = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: 'https://allowed.example' },
    });
    const other = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Origin: 'https://other.example' },
    });
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://allowed.example');
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });
});
