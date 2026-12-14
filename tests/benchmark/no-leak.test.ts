import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runVault } from '../../scripts/benchmark/vault/run.mjs';

const MARKERS = ['QTEXT_MARKER_a91e', 'PATH_MARKER_b73c', 'BODY_MARKER_c44d'];
const QUESTION_KEYS = ['hit5', 'id', 'latencyMs', 'rank', 'type'];

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));

function assertNoMarkers(blob: string) {
  for (const marker of MARKERS) {
    expect(blob, marker).not.toContain(marker);
  }
}

describe('no leak of question text or note paths', () => {
  it('the library result and log omit fixture markers', async () => {
    const logs: string[] = [];
    const result = await runVault({
      questionsPath: join(fixtures, 'questions.json'),
      vaultPath: join(fixtures, 'vault'),
      manifestPath: join(fixtures, 'manifest.json'),
      namespace: 'fixture',
      tier: 'mini',
      target: 'local',
      log: (line: string) => logs.push(line),
    });
    assertNoMarkers(JSON.stringify(result));
    assertNoMarkers(logs.join('\n'));
    expect(result.questions).toHaveLength(5);
    for (const question of result.questions) {
      expect(Object.keys(question).sort()).toEqual(QUESTION_KEYS);
    }
  });

  it('CLI stdout, stderr and the output file omit fixture markers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-leak-'));
    const out = join(dir, 'out.json');
    const proc = spawnSync(
      process.execPath,
      [
        join(repoRoot, 'scripts/benchmark/vault/run.mjs'),
        '--questions',
        join(fixtures, 'questions.json'),
        '--vault',
        join(fixtures, 'vault'),
        '--manifest',
        join(fixtures, 'manifest.json'),
        '--namespace',
        'fixture',
        '--tier',
        'mini',
        '--target',
        'local',
        '--out',
        out,
      ],
      { encoding: 'utf8' },
    );
    expect(proc.status, proc.stderr).toBe(0);
    assertNoMarkers(`${proc.stdout}\n${proc.stderr}`);
    assertNoMarkers(readFileSync(out, 'utf8'));
  });
});
