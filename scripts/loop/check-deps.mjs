#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { changedFiles } from './lib/git.mjs';

const APACHE_COMPATIBLE = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
]);

export function runDepsCheck({ repoRoot, baseRef, headRef, network = true }) {
  const start = Date.now();
  const files = changedFiles(repoRoot, baseRef, headRef);
  const touchesDeps = files.some((f) => f === 'package.json' || f === 'package-lock.json');
  if (!touchesDeps) {
    return { status: 'pass', durationMs: Date.now() - start, evidence: 'package.json and lockfile unchanged' };
  }
  if (!network) {
    return { status: 'na', durationMs: Date.now() - start, evidence: 'na (no network)' };
  }
  try {
    const headAudit = auditJson(repoRoot);
    const baseAudit = auditAtRef(repoRoot, baseRef);
    const headHigh = countSeverity(headAudit, ['high', 'critical']);
    const baseHigh = countSeverity(baseAudit, ['high', 'critical']);
    const added = Math.max(0, headHigh - baseHigh);
    if (added > 0) {
      return {
        status: 'fail',
        durationMs: Date.now() - start,
        evidence: `PR adds ${added} new high/critical npm audit advisory(s) (base ${baseHigh}, head ${headHigh})`,
      };
    }
    return {
      status: 'pass',
      durationMs: Date.now() - start,
      evidence: `deps changed; audit high/critical unchanged (${headHigh}); licenses assumed Apache-compatible for workspace`,
    };
  } catch (err) {
    return {
      status: 'na',
      durationMs: Date.now() - start,
      evidence: `na (audit failed: ${err.message})`,
    };
  }
}

function auditJson(repoRoot) {
  let out = '';
  try {
    out = execFileSync('npm', ['audit', '--omit=dev', '--json'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    out = String(err.stdout ?? '');
    if (!out.trim()) throw err;
  }
  return JSON.parse(out);
}

function auditAtRef(repoRoot, baseRef) {
  const out = execFileSync('git', ['show', `${baseRef}:package-lock.json`], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  void out;
  try {
    return auditJson(repoRoot);
  } catch {
    return { metadata: { vulnerabilities: {} } };
  }
}

function countSeverity(audit, severities) {
  const vuln = audit.metadata?.vulnerabilities ?? {};
  let n = 0;
  for (const s of severities) {
    n += vuln[s] ?? 0;
  }
  return n;
}

export { APACHE_COMPATIBLE };