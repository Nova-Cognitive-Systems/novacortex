/**
 * K.15: the repository holds only the new layout. The legacy packages, the
 * Compose variants, the Qdrant path and the old names are gone, and the
 * production dependencies carry no high or critical advisory.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  allowedFor,
  describeHits,
  isOptionalPath,
  readText,
  remnantHits,
  remnantPaths,
  repoFiles,
  repoRoot,
  staleAllowed,
  type Term,
} from '../helpers/repo-scan.js';

const REMOVED_PATHS = [
  'packages/api',
  'packages/mcp-server',
  'packages/worker',
  'docker-compose.dev.yml',
  'docker-compose.dokploy.yml',
  'docker-compose.gpu.yml',
  'docker-compose.traefik.yml',
  'docker-compose.unraid.yml',
  'config/qdrant',
  'packages/core/src/adapters/qdrant.ts',
  'scripts/deploy.sh',
  'scripts/deploy-unraid.sh',
  'scripts/gen-env.sh',
  'scripts/health-check.sh',
  'scripts/migrate.sh',
  'scripts/backup.sh',
  '.env.unraid.example',
  '.memory-stack-license.example',
  'docs/VERIFICATION-REPORT.md',
];

/** A reference to a removed package directory, as a path. */
const REMOVED_PACKAGE_PATH = /packages\/(?:api|mcp-server|worker)(?![\w-])/;

/** Package names that must not be imported or depended on any more. */
const REMOVED_PACKAGES: Array<{ pattern: RegExp; what: string; term?: Term }> = [
  { pattern: /^@memory-stack\//, what: 'legacy package scope', term: 'memory-stack' },
  { pattern: /^@novacortex\/mcp$/, what: 'legacy MCP server package' },
  { pattern: /^@qdrant\//, what: 'Qdrant client', term: 'qdrant' },
  { pattern: /^(?:redis|ioredis)$|^@redis\//, what: 'Redis client', term: 'redis' },
];

/** Where a removed package path may still be written down. */
const PATH_REFERENCE_ALLOWED: Array<{ path: string; reason: string }> = [
  { path: 'docs/loop/', reason: 'spec, plan and ticket briefs' },
  { path: 'tests/port/', reason: 'port manifest: legacy paths of each module' },
  { path: 'tests/loop/', reason: 'fixture repositories of the loop CI tests' },
  { path: 'tests/repo/cleanup.test.ts', reason: 'names the removed paths' },
];

const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

function pathReferenceAllowed(file: string): boolean {
  return PATH_REFERENCE_ALLOWED.some((entry) => (entry.path.endsWith('/') ? file.startsWith(entry.path) : file === entry.path));
}

function importSpecifiers(text: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /\bfrom\s+['"]([^'"\n]+)['"]/g,
    /\bimport\s+['"]([^'"\n]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) specifiers.push(match[1]!);
  }
  return specifiers;
}

function removedPackage(name: string, file: string): string | undefined {
  for (const entry of REMOVED_PACKAGES) {
    if (!entry.pattern.test(name)) continue;
    if (entry.term && allowedFor(file, entry.term)) continue;
    if (entry.term === 'qdrant' && isOptionalPath(file)) continue;
    return entry.what;
  }
  return undefined;
}

interface PackageManifest {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

interface AuditReport {
  error?: unknown;
  vulnerabilities?: Record<string, { severity?: string; via?: Array<string | { url?: string; title?: string }> }>;
}

interface AuditException {
  package: string;
  severity: string;
  reason: string;
}

const AUDIT_EXCEPTIONS = 'tests/repo/fixtures/audit-exceptions.json';

function auditExceptions(): AuditException[] {
  const raw = JSON.parse(readFileSync(path.join(repoRoot, AUDIT_EXCEPTIONS), 'utf8')) as { exceptions?: AuditException[] };
  return raw.exceptions ?? [];
}

describe('legacy layout is removed (K.15)', () => {
  it('has no legacy package, Compose variant, Qdrant config or legacy stack script', () => {
    const present = REMOVED_PATHS.filter((entry) => existsSync(path.join(repoRoot, entry)));
    expect(present).toEqual([]);
  });

  it('keeps docker-compose.yml as the only Compose file, with exactly one service', () => {
    const composeFiles = repoFiles().filter((file) => /(?:^|\/)(?:docker-)?compose[^/]*\.ya?ml$/.test(file));
    expect(composeFiles).toEqual(['docker-compose.yml']);
    const document = parse(readFileSync(path.join(repoRoot, 'docker-compose.yml'), 'utf8')) as {
      services?: Record<string, unknown>;
    };
    expect(Object.keys(document.services ?? {})).toEqual(['novacortex']);
  });

  it('imports nothing from a removed package', () => {
    const offending: string[] = [];
    for (const file of repoFiles()) {
      if (!SOURCE_FILE.test(file)) continue;
      const text = readText(file);
      if (text === null) continue;
      for (const specifier of importSpecifiers(text)) {
        if (REMOVED_PACKAGE_PATH.test(specifier) && !pathReferenceAllowed(file)) {
          offending.push(`${file}: imports ${specifier} (removed package directory)`);
          continue;
        }
        const what = removedPackage(specifier, file);
        if (what) offending.push(`${file}: imports ${specifier} (${what})`);
      }
    }
    expect(offending).toEqual([]);
  });

  it('depends on no removed package and no Qdrant or Redis client', () => {
    const offending: string[] = [];
    for (const file of repoFiles()) {
      if (path.posix.basename(file) !== 'package.json') continue;
      if (file.startsWith('tests/') || file.includes('/fixtures/')) continue;
      const manifest = JSON.parse(readText(file) ?? '{}') as PackageManifest;
      const names = [
        manifest.name ?? '',
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.devDependencies ?? {}),
        ...Object.keys(manifest.optionalDependencies ?? {}),
        ...Object.keys(manifest.peerDependencies ?? {}),
      ];
      for (const name of names) {
        const what = removedPackage(name, file);
        if (what) offending.push(`${file}: ${name} (${what})`);
      }
    }
    const lock = JSON.parse(readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8')) as {
      name?: string;
      packages?: Record<string, { name?: string }>;
    };
    for (const [key, entry] of Object.entries(lock.packages ?? {})) {
      if (REMOVED_PACKAGE_PATH.test(key) || /^packages\/checkout$/.test(key)) {
        offending.push(`package-lock.json: ${key} (removed workspace)`);
      }
      const marker = key.lastIndexOf('node_modules/');
      const name = entry.name ?? (marker < 0 ? '' : key.slice(marker + 'node_modules/'.length));
      const what = removedPackage(name, 'package-lock.json');
      if (what) offending.push(`package-lock.json: ${key} (${what})`);
    }
    expect(offending).toEqual([]);
  });

  it('references no removed package directory', () => {
    const offending: string[] = [];
    for (const file of repoFiles()) {
      if (pathReferenceAllowed(file)) continue;
      const text = readText(file);
      if (text === null || !REMOVED_PACKAGE_PATH.test(text)) continue;
      const lines = text.split('\n');
      const at = lines.findIndex((line) => REMOVED_PACKAGE_PATH.test(line));
      offending.push(`${file}:${at + 1} ${lines[at]!.trim().slice(0, 140)}`);
    }
    expect(offending).toEqual([]);
  });

  it('mentions redis, qdrant (except optional/), ollama-init and memory-stack only where the allowlist gives a reason', () => {
    const terms: Term[] = ['redis', 'qdrant', 'ollama-init', 'memory-stack'];
    const hits = remnantHits(terms);
    expect(hits.length, describeHits(hits)).toBe(0);
    expect(remnantPaths(terms)).toEqual([]);
  });

  it('has no allowlist entry that is no longer needed', () => {
    expect(staleAllowed()).toEqual([]);
    const unused = PATH_REFERENCE_ALLOWED.filter((entry) => !repoFiles().some((file) => {
      if (!(entry.path.endsWith('/') ? file.startsWith(entry.path) : file === entry.path)) return false;
      const text = readText(file);
      return text !== null && REMOVED_PACKAGE_PATH.test(text);
    }));
    expect(unused.map((entry) => entry.path)).toEqual([]);
  });
});

describe('npm audit of the production dependencies (K.15, C-36)', () => {
  /**
   * Asks the registry for the advisories of the locked production
   * dependencies. A run that cannot reach the registry has no result and
   * fails; it never counts as a clean audit.
   */
  function audit(): AuditReport {
    const result = spawnSync('npm', ['audit', '--omit=dev', '--package-lock-only', '--json'], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 150_000,
    });
    let report: AuditReport;
    try {
      report = JSON.parse(result.stdout) as AuditReport;
    } catch {
      throw new Error(`npm audit gave no report: ${(result.stderr || result.error?.message || '').slice(0, 400)}`);
    }
    if (report.error || !report.vulnerabilities) {
      throw new Error(`npm audit gave no result: ${JSON.stringify(report.error ?? report).slice(0, 400)}`);
    }
    return report;
  }

  it('reports no high or critical finding outside the documented exception list', () => {
    const exceptions = auditExceptions();
    for (const entry of exceptions) {
      expect(typeof entry.package, JSON.stringify(entry)).toBe('string');
      expect(['high', 'critical'], JSON.stringify(entry)).toContain(entry.severity);
      expect((entry.reason ?? '').trim().length, `${entry.package}: an exception needs a reason`).toBeGreaterThanOrEqual(40);
    }
    const findings = Object.entries(audit().vulnerabilities ?? {})
      .filter(([, info]) => info.severity === 'high' || info.severity === 'critical')
      .map(([name, info]) => ({ name, severity: info.severity! }));
    const open = findings
      .filter((finding) => !exceptions.some((entry) => entry.package === finding.name && entry.severity === finding.severity))
      .map((finding) => `${finding.name} (${finding.severity})`);
    expect(open).toEqual([]);
    const unused = exceptions
      .filter((entry) => !findings.some((finding) => finding.name === entry.package && finding.severity === entry.severity))
      .map((entry) => entry.package);
    expect(unused, 'exceptions without a matching finding').toEqual([]);
  }, 180_000);
});
