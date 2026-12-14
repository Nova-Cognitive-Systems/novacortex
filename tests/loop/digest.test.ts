import { describe, it, expect } from 'vitest';
import { buildDigest, assembleDigestData } from '../../scripts/loop/digest.mjs';

const SHA1 = '1111111111111111111111111111111111111111';
const SHA2 = '2222222222222222222222222222222222222222';
const SHA3 = '3333333333333333333333333333333333333333';

describe('digest', () => {
  it('includes all sections, commit SHAs, and stays within 70 lines', () => {
    const md = buildDigest({
      batch: 'B1-test',
      date: '2026-12-14',
      prs: [
        {
          ticket: 'P0.8',
          size: 'M',
          rounds: 1,
          fast: 'approve',
          deep: 'approve',
          second: 'approve',
          ci: 'pass',
          sha: SHA1,
          link: 'https://example.com/pr/1',
          summary: 'Loop CI scaffold',
          riskFlags: 'security-relevant',
        },
        {
          ticket: 'P0.6',
          size: 'M',
          rounds: 2,
          fast: 'approve',
          deep: 'approve',
          second: 'na',
          ci: 'pass',
          sha: SHA2,
          link: 'https://example.com/pr/2',
          summary: 'Benchmark harness',
          riskFlags: 'none',
        },
        {
          ticket: 'K.1',
          size: 'M',
          rounds: 1,
          fast: 'approve',
          deep: 'approve',
          second: 'na',
          ci: 'pass',
          sha: SHA3,
          link: 'https://example.com/pr/3',
          summary: 'Build repair',
          riskFlags: 'none',
        },
      ],
      metrics: {
        baselineName: 'B-old',
        base: { total: 30, F: 8, P: 7, T: 8, Z: 7, p95: 120 },
        now: { total: 30, F: 8, P: 7, T: 8, Z: 7, p95: 118 },
        delta: { total: 0, F: 0, P: 0, T: 0, Z: 0, p95: -2 },
        portGate: { ported: 0, deviating: 0, open: 40 },
        regression: 'na (not built yet)',
      },
      openItems: [],
      sample: 'P0.8',
      missedBlockers: 'none',
      gateStatus: 'Sprint 1 calibration',
      separateApprovals: 'none',
    });

    const lines = md.split('\n');
    expect(lines.length).toBeLessThanOrEqual(70);
    expect(md).toContain(SHA1);
    expect(md).toContain(SHA2);
    expect(md).toContain(SHA3);
    expect(md).toContain('## PRs');
    expect(md).toContain('## Summary of changes');
    expect(md).toContain('## Metrics');
    expect(md).toContain('## Risk flags');
    expect(md).toContain('## Escalated and open items');
    expect(md).toContain('## Sample');
    expect(md).toContain('## Approval forms');
  });

  it('uses ticket size from the brief and lists non-approve verdicts as open items', () => {
    const data = assembleDigestData({
      batch: 'B1',
      repoRoot: process.cwd(),
      reports: [
        {
          ticket: 'K.2',
          headSha: SHA2,
          checks: [{ name: 'build', status: 'pass' }],
        },
      ],
      verdicts: [
        {
          ticket: 'K.2',
          headSha: SHA2,
          stage: 'fast',
          verdict: 'request_changes',
          round: 1,
          findings: [{ id: 'F-1' }],
        },
      ],
      links: { 'K.2': 'https://example.com/pr/k2' },
    });
    expect(data.prs[0].size).not.toBe('M');
    expect(data.openItems.length).toBeGreaterThan(0);
    expect(data.openItems[0].ticket).toBe('K.2');
  });

  it('loads PR rows from CI reports and verdict JSON', () => {
    const data = assembleDigestData({
      batch: 'B1',
      reports: [
        {
          ticket: 'P0.8',
          headSha: SHA1,
          checks: [{ name: 'build', status: 'pass' }],
        },
      ],
      verdicts: [
        {
          ticket: 'P0.8',
          headSha: SHA1,
          stage: 'fast',
          verdict: 'approve',
          riskFlags: [],
        },
      ],
      links: { 'P0.8': 'https://example.com/pr/1' },
    });
    expect(data.prs).toHaveLength(1);
    expect(data.prs[0].sha).toBe(SHA1);
    expect(data.prs[0].fast).toBe('approve');
  });
});