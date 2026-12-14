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

const QUESTION_MARKER = 'LEAK_MARKER_QUESTION_TEXT_do_not_log';
const NOTE_PATH_MARKER = 'LEAK_MARKER_NOTE_PATH_/vault/secret/path';

describe('benchmark no-leak (P0.6)', () => {
  it('result JSON and stdout contain no question text markers or note path markers', async () => {
    const server = await createFakeBenchmarkServer();
    const tmp = mkdtempSync(join(tmpdir(), 'bench-leak-'));
    const out = join(tmp, 'result.json');

    const env = {
      ...process.env,
      NOVACORTEX_URL: server.legacyBaseUrl,
      NOVACORTEX_TOKEN: 'test-token',
    };

    const run = spawnSync(
      process.execPath,
      [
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
        '--out',
        out,
      ],
      { encoding: 'utf8', env }
    );

    expect(run.status, run.stderr || run.stdout).toBe(0);

    const jsonText = readFileSync(out, 'utf8');
    const combined = `${jsonText}\n${run.stdout}\n${run.stderr}`;

    expect(combined).not.toContain(QUESTION_MARKER);
    expect(combined).not.toContain(NOTE_PATH_MARKER);

    await server.close();
  }, 60_000);
});