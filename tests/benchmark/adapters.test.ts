import { describe, expect, it } from 'vitest';
import { legacySearch, legacyIngestChunks, legacyWaitForEmbeddings } from '../../scripts/benchmark/adapters/legacy.mjs';
import { shellSearch, shellIngestChunks } from '../../scripts/benchmark/adapters/shell.mjs';
import { createFakeBenchmarkServer } from './fixtures/support/fake-benchmark-server';

describe('benchmark adapters (P0.6)', () => {
  it('legacy and shell adapters return the same search result shape for the fixture', async () => {
    const server = await createFakeBenchmarkServer();
    const chunks = [
      { noteId: 'syn-n01', chunkIndex: 0, text: 'alloy frames assembly' },
      { noteId: 'syn-n02', chunkIndex: 0, text: 'metric torque beta' },
    ];
    const opts = { namespace: 'ns-adapters', limit: 5 };

    const token = 'test-token';
    await legacyIngestChunks(server.legacyBaseUrl, token, chunks, opts);
    await shellIngestChunks(server.shellBaseUrlPrefixed, token, chunks, opts);

    const q = 'alloy frames';
    const legacy = await legacySearch(server.legacyBaseUrl, token, q, opts);
    const shell = await shellSearch(server.shellBaseUrlPrefixed, token, q, opts);

    expect(legacy.mode).toBe(shell.mode);
    expect(legacy.rankedNoteIds).toEqual(shell.rankedNoteIds);
    expect(legacy.rankedChunks).toEqual(shell.rankedChunks);
    expect(legacy).toMatchObject({
      mode: expect.any(String),
      rankedNoteIds: expect.any(Array),
      latencyMs: expect.any(Number),
    });
    expect(legacy.rankedNoteIds.length).toBeGreaterThan(0);
    expect(legacy.rankedNoteIds[0]).toBe('syn-n01');

    await server.close();
  });

  it('legacy adapter does not require a shell deployment', async () => {
    const server = await createFakeBenchmarkServer();
    const token = 'test-token';
    await legacyIngestChunks(
      server.legacyBaseUrl,
      token,
      [{ noteId: 'syn-n02', chunkIndex: 0, text: 'metric torque beta table' }],
      { namespace: 'ns-legacy-only' }
    );
    const onlyLegacy = await legacySearch(server.legacyBaseUrl, token, 'torque', {
      namespace: 'ns-legacy-only',
      limit: 3,
    });
    expect(onlyLegacy.rankedNoteIds).toContain('syn-n02');
    await server.close();
  });

  it('shell adapter uses the base URL as given without inserting /api/v1', async () => {
    const server = await createFakeBenchmarkServer();
    const token = 'test-token';
    const chunks = [{ noteId: 'syn-n01', chunkIndex: 0, text: 'alloy frames catalog' }];
    await shellIngestChunks(server.shellBaseUrl, token, chunks, { namespace: 'ns-shell-root' });
    const result = await shellSearch(server.shellBaseUrl, token, 'alloy', {
      namespace: 'ns-shell-root',
      limit: 5,
    });
    expect(result.rankedNoteIds[0]).toBe('syn-n01');
    await server.close();
  });

  it('shell strict listener rejects /api/v1 paths when the base URL has no prefix', async () => {
    const server = await createFakeBenchmarkServer();
    const token = 'test-token';
    const root = server.shellBaseUrl.replace(/\/+$/, '');
    const res = await fetch(`${root}/api/v1/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'alloy', namespace: 'ns-x', limit: 3 }),
    });
    expect(res.status).toBe(404);
    await server.close();
  });

  it('does not finish embed wait until stored vectors exist, not only after generate returns', async () => {
    const server = await createFakeBenchmarkServer();
    const token = 'test-token';
    const ns = 'ns-embed-wait';
    const ingested = await legacyIngestChunks(server.legacyBaseUrl, token, [
      { noteId: 'syn-n01', chunkIndex: 0, text: 'alloy metal frames' },
    ], { namespace: ns });
    await fetch(`${server.legacyBaseUrl}/memories/embeddings/generate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    const before = await legacySearch(server.legacyBaseUrl, token, 'alloy', { namespace: ns, limit: 3 });
    expect(before.mode).toBe('substring');
    const mode = await legacyWaitForEmbeddings(server.legacyBaseUrl, token, ns, ingested);
    expect(mode).toBe('fixture-lexical');
    const after = await legacySearch(server.legacyBaseUrl, token, 'alloy', { namespace: ns, limit: 3 });
    expect(after.mode).toBe('fixture-lexical');
    await server.close();
  });
});