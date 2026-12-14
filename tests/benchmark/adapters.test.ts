import { describe, expect, it } from 'vitest';
import { legacySearch, legacyIngestChunks } from '../../scripts/benchmark/adapters/legacy.mjs';
import { shellSearch, shellIngestChunks } from '../../scripts/benchmark/adapters/shell.mjs';
import { createFakeBenchmarkServer } from './helpers/fake-benchmark-server';

describe('benchmark adapters (P0.6)', () => {
  it('legacy and shell adapters return the same search result shape for the fixture', async () => {
    const server = await createFakeBenchmarkServer();
    const chunks = [
      { noteId: 'syn-n01', chunkIndex: 0, text: 'alloy frames assembly' },
      { noteId: 'syn-n02', chunkIndex: 0, text: 'metric torque beta' },
    ];
    const opts = { namespace: 'ns-adapters', limit: 5 };

    await legacyIngestChunks(server.legacyBaseUrl, 'tok', chunks, opts);
    await shellIngestChunks(server.shellBaseUrl, 'tok', chunks, opts);

    const q = 'alloy frames';
    const legacy = await legacySearch(server.legacyBaseUrl, 'tok', q, opts);
    const shell = await shellSearch(server.shellBaseUrl, 'tok', q, opts);

    expect(legacy).toEqual(shell);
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
    const onlyLegacy = await legacySearch(server.legacyBaseUrl, 'tok', 'torque', {
      namespace: 'ns-legacy-only',
      limit: 3,
    });
    expect(onlyLegacy.rankedNoteIds).toContain('syn-n02');
    await server.close();
  });
});