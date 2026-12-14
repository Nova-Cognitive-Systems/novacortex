import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const COMPARE = join(process.cwd(), 'scripts/benchmark/compare.mjs');

function writeJson(dir: string, name: string, data: unknown) {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(data, null, 2));
  return p;
}

function sampleResult(overrides: Record<string, unknown> = {}) {
  return {
    schema: 1,
    tier: 'mini',
    gitSha: 'abc',
    embedding: { model: 'fixture', dim: 8 },
    corpus: { notes: 10, chunks: 10, sensitivityMax: 0 },
    questions: [],
    summary: { F: 2, P: 1, T: 1, Z: 1, total: 5 },
    latency: { p50: 1, p95: 2 },
    ...overrides,
  };
}

describe('compare.mjs exit codes (P0.6)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-compare-'));

  it('exits 0 when baseline is held and targets are met', () => {
    const baseline = sampleResult();
    const result = sampleResult({ summary: { F: 2, P: 1, T: 1, Z: 1, total: 5 } });
    const basePath = writeJson(dir, 'base-pass.json', baseline);
    const resPath = writeJson(dir, 'res-pass.json', result);
    const run = spawnSync(process.execPath, [COMPARE, '--result', resPath, '--baseline', basePath], {
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
  });

  it('exits 10 on total hit regression', () => {
    const baseline = sampleResult({ summary: { F: 2, P: 1, T: 1, Z: 1, total: 5 } });
    const result = sampleResult({ summary: { F: 1, P: 1, T: 1, Z: 1, total: 4 } });
    const basePath = writeJson(dir, 'base-reg-total.json', baseline);
    const resPath = writeJson(dir, 'res-reg-total.json', result);
    const run = spawnSync(process.execPath, [COMPARE, '--result', resPath, '--baseline', basePath], {
      encoding: 'utf8',
    });
    expect(run.status).toBe(10);
  });

  it('exits 10 when a question type loses more than one hit', () => {
    const baseline = sampleResult({ summary: { F: 3, P: 1, T: 1, Z: 1, total: 6 } });
    const result = sampleResult({ summary: { F: 1, P: 1, T: 1, Z: 1, total: 4 } });
    const basePath = writeJson(dir, 'base-reg-type.json', baseline);
    const resPath = writeJson(dir, 'res-reg-type.json', result);
    const run = spawnSync(process.execPath, [COMPARE, '--result', resPath, '--baseline', basePath], {
      encoding: 'utf8',
    });
    expect(run.status).toBe(10);
  });

  it('exits 11 when there is no regression but --target-total is not reached', () => {
    const baseline = sampleResult({ summary: { F: 2, P: 1, T: 1, Z: 1, total: 5 } });
    const result = sampleResult({ summary: { F: 2, P: 1, T: 1, Z: 1, total: 5 } });
    const basePath = writeJson(dir, 'base-11.json', baseline);
    const resPath = writeJson(dir, 'res-11.json', result);
    const run = spawnSync(
      process.execPath,
      [COMPARE, '--result', resPath, '--baseline', basePath, '--target-total', '6'],
      { encoding: 'utf8' }
    );
    expect(run.status).toBe(11);
  });

  it('exits 20 on harness error (invalid schema)', () => {
    const baseline = sampleResult();
    const bad = { foo: 1 };
    const basePath = writeJson(dir, 'base-20.json', baseline);
    const resPath = writeJson(dir, 'res-20.json', bad);
    const run = spawnSync(process.execPath, [COMPARE, '--result', resPath, '--baseline', basePath], {
      encoding: 'utf8',
    });
    expect(run.status).toBe(20);
  });
});