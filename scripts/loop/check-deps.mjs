#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedFiles, git, revParse } from './lib/git.mjs';
import { addedHighCriticalIds } from './lib/audit-advisories.mjs';
import { isApacheCompatibleLicense } from './lib/licenses.mjs';

export function diffAddedHighCritical(baseAudit, headAudit) {
  return addedHighCriticalIds(baseAudit, headAudit).length;
}

export function checkPostinstallScripts(packageJsonDiff, newLockPackages, { allowPostinstall = false } = {}) {
  if (allowPostinstall) {
    return { status: 'pass', evidence: 'postinstall allowed by ticket' };
  }
  if (/^\+\s*"postinstall"\s*:/m.test(packageJsonDiff)) {
    return { status: 'fail', evidence: 'new postinstall script in package.json' };
  }
  const withScript = (newLockPackages ?? []).filter((p) => p.hasInstallScript).map((p) => p.name);
  if (withScript.length > 0) {
    return {
      status: 'fail',
      evidence: `new package with install script: ${withScript.slice(0, 5).join(', ')}`,
    };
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
    const newPkgs = listNewLockPackages(repoRoot, baseRef, headRef);
    const postinstall = checkPostinstallScripts(pkgDiff, newPkgs, { allowPostinstall });
    if (postinstall.status === 'fail') {
      return { status: 'fail', durationMs: Date.now() - start, evidence: postinstall.evidence };
    }

    const headAudit = auditJson(repoRoot);
    const baseAudit = auditJsonAtRef(repoRoot, baseRef);
    const newIds = addedHighCriticalIds(baseAudit, headAudit);
    if (newIds.length > 0) {
      return {
        status: 'fail',
        durationMs: Date.now() - start,
        evidence: `PR adds high/critical advisories not on base: ${newIds.slice(0, 8).join(', ')}`,
      };
    }

    const licenseIssue = checkNewPackageLicenses(repoRoot, baseRef, headRef);
    if (licenseIssue) {
      return { status: 'fail', durationMs: Date.now() - start, evidence: licenseIssue };
    }

    const headCount = countSeverity(headAudit, ['high', 'critical']);
    return {
      status: 'pass',
      durationMs: Date.now() - start,
      evidence: `deps changed; no new high/critical advisory ids (head ${headCount} high+critical count); licenses OK for new packages`,
    };
  } catch (err) {
    const msg = String(err.message ?? err);
    const offline = /ENETUNREACH|ENOTFOUND|ETIMEDOUT|network|ECONNREFUSED/i.test(msg);
    if (offline) {
      return { status: 'na', durationMs: Date.now() - start, evidence: 'na (no network)' };
    }
    return { status: 'fail', durationMs: Date.now() - start, evidence: `audit failed: ${msg}` };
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

function listNewLockPackages(repoRoot, baseRef, headRef) {
  const diff = git(repoRoot, ['diff', `${baseRef}...${headRef}`, '--', 'package-lock.json']);
  const added = [...diff.matchAll(/^\+\s+"node_modules\/([^"]+)":\s*\{/gm)].map((m) => m[1]);
  if (added.length === 0) return [];
  const lock = JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8'));
  const packages = lock.packages ?? {};
  return added.map((name) => ({
    name,
    license: packages[`node_modules/${name}`]?.license,
    hasInstallScript: Boolean(packages[`node_modules/${name}`]?.hasInstallScript),
  }));
}

function checkNewPackageLicenses(repoRoot, baseRef, headRef) {
  const diff = git(repoRoot, ['diff', `${baseRef}...${headRef}`, '--', 'package-lock.json']);
  const added = [...diff.matchAll(/^\+\s+"node_modules\/([^"]+)":\s*\{/gm)].map((m) => m[1]);
  if (added.length === 0) return null;
  const lock = JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8'));
  const packages = lock.packages ?? {};
  for (const name of added) {
    const key = `node_modules/${name}`;
    const lic = packages[key]?.license;
    if (!lic) {
      return `missing license for new package ${name}`;
    }
    if (!isApacheCompatibleLicense(String(lic))) {
      return `incompatible license for new package ${name}: ${lic}`;
    }
  }
  return null;
}

export { addedHighCriticalIds };