#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedFiles, git, revParse } from './lib/git.mjs';

const APACHE_COMPATIBLE = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  '(MIT AND BSD-3-Clause)',
  'MIT OR Apache-2.0',
]);

export function diffAddedHighCritical(baseAudit, headAudit) {
  const baseHigh = countSeverity(baseAudit, ['high', 'critical']);
  const headHigh = countSeverity(headAudit, ['high', 'critical']);
  return Math.max(0, headHigh - baseHigh);
}

export function checkPostinstallScripts(packageJsonDiff, { allowPostinstall = false } = {}) {
  if (allowPostinstall) {
    return { status: 'pass', evidence: 'postinstall allowed by ticket' };
  }
  if (/^\+\s*"postinstall"\s*:/m.test(packageJsonDiff)) {
    return { status: 'fail', evidence: 'new postinstall script in package.json' };
  }
  return { status: 'pass', evidence: 'no new postinstall script' };
}

export function runDepsCheck({ repoRoot, baseRef, headRef, network = true, allowPostinstall = false }) {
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
    const pkgDiff = files.includes('package.json')
      ? git(repoRoot, ['diff', `${baseRef}...${headRef}`, '--', 'package.json'])
      : '';
    const postinstall = checkPostinstallScripts(pkgDiff, { allowPostinstall });
    if (postinstall.status === 'fail') {
      return { status: 'fail', durationMs: Date.now() - start, evidence: postinstall.evidence };
    }

    const headAudit = auditJson(repoRoot);
    const baseAudit = auditJsonAtRef(repoRoot, baseRef);
    const added = diffAddedHighCritical(baseAudit, headAudit);
    if (added > 0) {
      return {
        status: 'fail',
        durationMs: Date.now() - start,
        evidence: `PR adds ${added} new high/critical npm audit advisory(s)`,
      };
    }

    const licenseIssue = checkNewPackageLicenses(repoRoot, baseRef, headRef);
    if (licenseIssue) {
      return { status: 'fail', durationMs: Date.now() - start, evidence: licenseIssue };
    }

    const headHigh = countSeverity(headAudit, ['high', 'critical']);
    return {
      status: 'pass',
      durationMs: Date.now() - start,
      evidence: `deps changed; audit high/critical added 0 (head ${headHigh}); licenses OK for new packages`,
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

function auditJsonAtRef(repoRoot, baseRef) {
  const ref = revParse(repoRoot, baseRef);
  const wt = mkdtempSync(join(tmpdir(), 'loop-deps-base-'));
  try {
    execFileSync('git', ['worktree', 'add', '--detach', wt, ref], { cwd: repoRoot, stdio: 'pipe' });
    execFileSync('npm', ['ci'], { cwd: wt, stdio: 'pipe' });
    return auditJson(wt);
  } finally {
    try {
      execFileSync('git', ['worktree', 'remove', '-f', wt], { cwd: repoRoot, stdio: 'pipe' });
    } catch {
      rmSync(wt, { recursive: true, force: true });
    }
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

function checkNewPackageLicenses(repoRoot, baseRef, headRef) {
  const diff = git(repoRoot, ['diff', `${baseRef}...${headRef}`, '--', 'package-lock.json']);
  const added = [...diff.matchAll(/^\+\s+"node_modules\/([^"]+)":\s*\{/gm)].map((m) => m[1]);
  if (added.length === 0) return null;
  const lock = JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8'));
  const packages = lock.packages ?? {};
  for (const name of added.slice(0, 50)) {
    const key = `node_modules/${name}`;
    const lic = packages[key]?.license;
    if (!lic) continue;
    const normalized = String(lic).replace(/ OR /g, ' OR ');
    if (![...APACHE_COMPATIBLE].some((ok) => normalized.includes(ok) || ok.includes(normalized))) {
      return `incompatible license for new package ${name}: ${lic}`;
    }
  }
  return null;
}

export { APACHE_COMPATIBLE };