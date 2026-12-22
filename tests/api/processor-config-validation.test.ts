import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

describe('processor config validation', () => {
  let server: ShellServer;
  let rest: RestClient;

  beforeAll(async () => {
    server = await startShellServer({ license: 'enterprise' });
    rest = restClient(server);
  });

  afterAll(async () => {
    await server.stop();
  });

  it('rejects invalid PUT /processor/schedule values with 400', async () => {
    const badTime = await rest('PUT', '/processor/schedule', {
      body: { scheduledTime: 'abc' },
    });
    const numericTime = await rest('PUT', '/processor/schedule', {
      body: { scheduledTime: 5 },
    });
    expect(badTime.status).toBe(400);
    expect(numericTime.status).toBe(400);
  });

  it('rejects PATCH /processor with unknown or invalid fields', async () => {
    const bogus = await rest('PATCH', '/processor', {
      body: { bogus: { a: 1 } },
    });
    const badInterval = await rest('PATCH', '/processor', {
      body: { decayProcessing: { runIntervalMinutes: 'x' } },
    });
    expect(bogus.status).toBe(400);
    expect(badInterval.status).toBe(400);
  });
});