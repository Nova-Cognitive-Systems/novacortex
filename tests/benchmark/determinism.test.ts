import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { modelSnapshotForRun, stratifiedSubset } from '../../scripts/benchmark/longmemeval/run.mjs';
import { runVault } from '../../scripts/benchmark/vault/run.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const questionsPath = join(fixtures, 'questions.json');
const vaultPath = join(fixtures, 'vault');
const manifestPath = join(fixtures, 'manifest.json');

function hitsOf(result: { questions: { id: string; type: string; hit5: boolean; rank: number | null }[] }) {
  return result.questions.map((q) => ({ id: q.id, type: q.type, hit5: q.hit5, rank: q.rank }));
}

const runOptions = {
  questionsPath,
  vaultPath,
  manifestPath,
  namespace: 'fixture',
  tier: 'mini' as const,
  target: 'local' as const,
};

describe('mini fixture determinism', () => {
  it('two runs on the synthetic mini corpus give identical hits', async () => {
    const first = await runVault(runOptions);
    const second = await runVault(runOptions);
    expect(first.corpus.notes).toBe(10);
    expect(first.questions).toHaveLength(5);
    expect(first.enriched).toBe(false);
    expect((await runVault({ ...runOptions, enriched: true })).enriched).toBe(true);
    expect(hitsOf(first)).toEqual(hitsOf(second));
    expect(first.summary).toEqual(second.summary);
  });

  it('two CLI runs on the same fixture write identical hits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-det-'));
    const outs = [join(dir, 'a.json'), join(dir, 'b.json')];
    for (const out of outs) {
      const proc = spawnSync(
        process.execPath,
        [
          join(repoRoot, 'scripts/benchmark/vault/run.mjs'),
          '--questions',
          questionsPath,
          '--vault',
          vaultPath,
          '--manifest',
          manifestPath,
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
    }
    const loaded = outs.map((out) => JSON.parse(readFileSync(out, 'utf8')));
    expect(hitsOf(loaded[0])).toEqual(hitsOf(loaded[1]));
    expect(loaded[0].summary).toEqual(loaded[1].summary);
  });

  it('a stratified LongMemEval subset is stable for one seed', () => {
    const questions = [];
    for (const type of ['alpha', 'beta', 'gamma']) {
      for (let index = 0; index < 10; index++) questions.push({ question_id: `${type}-${index}`, question_type: type });
    }
    const first = stratifiedSubset(questions, 6, '7').map((question) => question.question_id);
    const second = stratifiedSubset(questions, 6, '7').map((question) => question.question_id);
    const other = stratifiedSubset(questions, 6, '8').map((question) => question.question_id);
    expect(first).toEqual(second);
    expect(first).toHaveLength(6);
    expect(new Set(first.map((id) => id.split('-')[0]))).toEqual(new Set(['alpha', 'beta', 'gamma']));
    expect(other).not.toEqual(first);
    expect(stratifiedSubset(questions, 40, '7')).toHaveLength(questions.length);
  });

  it('package.json exposes the benchmark scripts', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['bench:vault']).toContain('scripts/benchmark/vault/run.mjs');
    expect(pkg.scripts['bench:lme']).toContain('scripts/benchmark/longmemeval/run.mjs');
    expect(pkg.scripts['bench:compare']).toContain('scripts/benchmark/compare.mjs');
  });
});

describe('model snapshot', () => {
  it('records a snapshot date only when one is passed', () => {
    expect(modelSnapshotForRun(undefined)).toBeNull();
    expect(modelSnapshotForRun('2026-07-06')).toBe('2026-07-06');
  });
});
