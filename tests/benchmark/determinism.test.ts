import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeBenchmarkServer } from './helpers/fake-benchmark-server';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(__dirname, 'fixtures/mini');
const RUN = join(process.cwd(), 'scripts/benchmark/vault/run.mjs');

describe('vault harness determinism (P0.6)', () => {
  it('two mini fixture runs yield identical per-question hits', async () => {
    const server = await createFakeBenchmarkServer();
    const tmp = mkdtempSync(join(tmpdir(), 'bench-det-'));
    const out1 = join(tmp, 'run1.json');
    const out2 = join(tmp, 'run2.json');
    const baseArgs = [
      RUN,
      '--questions',
      join(FIXTURE, 'questions.json'),
      '--vault',
      join(FIXTURE, 'corpus.json'),
      '--manifest',
      join(FIXTURE, 'manifest.json'),
      '--namespace',
      'bench-mini',
      '--tier',
      'mini',
      '--target',
      'legacy',
    ];

    const env = {
      ...process.env,
      NOVACORTEX_URL: server.legacyBaseUrl,
      NOVACORTEX_TOKEN: 'test-token',
    };

    const r1 = spawnSync(process.execPath, [...baseArgs, '--out', out1], { encoding: 'utf8', env });
    const r2 = spawnSync(process.execPath, [...baseArgs, '--out', out2], { encoding: 'utf8', env });

    expect(r1.status, r1.stderr || r1.stdout).toBe(0);
    expect(r2.status, r2.stderr || r2.stdout).toBe(0);

    const j1 = JSON.parse(readFileSync(out1, 'utf8'));
    const j2 = JSON.parse(readFileSync(out2, 'utf8'));

    const hits1 = j1.questions.map((q: { id: string; hit5: boolean }) => `${q.id}:${q.hit5}`).join(',');
    const hits2 = j2.questions.map((q: { id: string; hit5: boolean }) => `${q.id}:${q.hit5}`).join(',');
    expect(hits1).toBe(hits2);

    await server.close();
  }, 60_000);
});