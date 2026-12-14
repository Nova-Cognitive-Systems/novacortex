import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const compareScript = join(repoRoot, 'scripts/benchmark/compare.mjs');

interface Summary {
  F: number;
  P: number;
  T: number;
  Z: number;
  total: number;
}

function report(summary: Summary) {
  return {
    schema: 1,
    tier: 'mini',
    gitSha: 'fixture',
    embedding: { model: 'harness-hash-v1', dim: 64 },
    corpus: { notes: 10, chunks: 10, sensitivityMax: 1 },
    questions: [{ id: 'q1', type: 'F', hit5: true, rank: 1, latencyMs: 1 }],
    summary,
    latency: { p50: 1, p95: 2 },
  };
}

function runCompare(
  result: unknown,
  baseline: unknown,
  extra: string[] = [],
): { status: number | null; stdout: string; stderr: string } {
  const dir = mkdtempSync(join(tmpdir(), 'bench-compare-'));
  const args = [compareScript];
  if (result !== undefined) {
    const resultPath = join(dir, 'result.json');
    writeFileSync(resultPath, typeof result === 'string' ? result : JSON.stringify(result));
    args.push('--result', resultPath);
  }
  if (baseline !== undefined) {
    const baselinePath = join(dir, 'baseline.json');
    writeFileSync(baselinePath, typeof baseline === 'string' ? baseline : JSON.stringify(baseline));
    args.push('--baseline', baselinePath);
  }
  args.push(...extra);
  const proc = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { status: proc.status, stdout: proc.stdout ?? '', stderr: proc.stderr ?? '' };
}

const held = report({ F: 2, P: 1, T: 1, Z: 1, total: 5 });

describe('compare exit codes', () => {
  it('exits 0 when the baseline holds and no target is set', () => {
    const proc = runCompare(held, held);
    expect(proc.status).toBe(0);
  });

  it('exits 0 when the baseline holds and the targets are reached', () => {
    const proc = runCompare(held, held, ['--target-total', '5', '--target-z', '1']);
    expect(proc.status).toBe(0);
  });

  it('exits 10 when total hits drop', () => {
    const proc = runCompare(report({ F: 1, P: 1, T: 1, Z: 1, total: 4 }), held);
    expect(proc.status).toBe(10);
  });

  it('exits 10 when a question type loses more than 1 hit', () => {
    const baseline = report({ F: 4, P: 0, T: 0, Z: 0, total: 4 });
    const result = report({ F: 2, P: 2, T: 0, Z: 0, total: 4 });
    const proc = runCompare(result, baseline);
    expect(proc.status).toBe(10);
  });

  it('exits 10 when a regression and a missed target both apply', () => {
    const proc = runCompare(report({ F: 1, P: 1, T: 1, Z: 1, total: 4 }), held, ['--target-total', '9']);
    expect(proc.status).toBe(10);
  });

  it('exits 0 when a question type loses exactly 1 hit and the total holds', () => {
    const baseline = report({ F: 2, P: 0, T: 0, Z: 0, total: 2 });
    const result = report({ F: 1, P: 1, T: 0, Z: 0, total: 2 });
    const proc = runCompare(result, baseline);
    expect(proc.status).toBe(0);
  });

  it('exits 11 when there is no regression but the total target is missed', () => {
    const proc = runCompare(held, held, ['--target-total', '10']);
    expect(proc.status).toBe(11);
  });

  it('exits 11 when there is no regression but the Z target is missed', () => {
    const proc = runCompare(held, held, ['--target-z', '3']);
    expect(proc.status).toBe(11);
  });

  it('exits 20 when a result file is missing', () => {
    const proc = spawnSync(
      process.execPath,
      [compareScript, '--result', join(tmpdir(), 'missing-bench-result.json'), '--baseline', join(tmpdir(), 'missing-bench-baseline.json')],
      { encoding: 'utf8' },
    );
    expect(proc.status).toBe(20);
  });

  it('exits 20 when the result JSON is invalid', () => {
    const proc = runCompare('{', held);
    expect(proc.status).toBe(20);
  });

  it('exits 20 when the result schema is not usable', () => {
    const proc = runCompare({ schema: 1 }, held);
    expect(proc.status).toBe(20);
  });
});
