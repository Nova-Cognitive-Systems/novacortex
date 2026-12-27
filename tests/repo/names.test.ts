/**
 * C-15: the string `memory-stack` is gone from the repository. It stays in
 * CHANGELOG.md and docs/loop/, and in the few files of the refined allowlist
 * in tests/helpers/repo-scan.ts, each with its reason.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED,
  describeHits,
  readText,
  remnantHits,
  remnantPaths,
  repoFiles,
  repoRoot,
  staleAllowed,
} from '../helpers/repo-scan.js';

const FORBIDDEN = 'memory-stack';

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

function assertNoForbidden(relativePath: string, content: string): void {
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.includes(FORBIDDEN)) continue;
    expect.fail(`${relativePath}:${i + 1} contains "${FORBIDDEN}": ${line.trim()}`);
  }
}

describe('user-facing naming (C-15, scoped)', () => {
  it('README.md does not mention memory-stack', () => {
    const file = path.join(repoRoot, 'README.md');
    assertNoForbidden('README.md', readFileSync(file, 'utf8'));
  });

  it('docs/novacortex-docs does not mention memory-stack', () => {
    const docsRoot = path.join(repoRoot, 'docs/novacortex-docs');
    for (const file of collectFiles(docsRoot)) {
      if (!/\.(md|mdx|json)$/i.test(file)) continue;
      const relative = path.relative(repoRoot, file);
      assertNoForbidden(relative, readFileSync(file, 'utf8'));
    }
  });

  it('Dockerfile and docker-compose.yml do not mention memory-stack', () => {
    for (const name of ['Dockerfile', 'docker-compose.yml']) {
      const file = path.join(repoRoot, name);
      assertNoForbidden(name, readFileSync(file, 'utf8'));
    }
  });

  it('packages/shell user-visible strings avoid memory-stack except scoped imports', () => {
    // Since K.15 the scope is @novacortex, so no import is an exception any more.
    const shellRoot = path.join(repoRoot, 'packages/shell');
    for (const file of collectFiles(shellRoot)) {
      if (file.endsWith('.ts') || file.endsWith('.tsx') || file.endsWith('.json')) {
        const relative = path.relative(repoRoot, file);
        assertNoForbidden(relative, readFileSync(file, 'utf8'));
      }
    }
  });
});

describe('repository-wide naming (C-15, K.15)', () => {
  it('has no file that mentions memory-stack outside CHANGELOG.md, docs/loop/ and the refined allowlist', () => {
    const hits = remnantHits(['memory-stack']);
    expect(hits.length, describeHits(hits)).toBe(0);
  });

  it('has no file or directory named memory-stack', () => {
    expect(remnantPaths(['memory-stack'])).toEqual([]);
  });

  it('publishes no package under the memory-stack scope or name', () => {
    const named: string[] = [];
    for (const file of repoFiles()) {
      if (path.posix.basename(file) !== 'package.json') continue;
      if (file.startsWith('tests/') || file.includes('/fixtures/')) continue;
      const manifest = JSON.parse(readText(file) ?? '{}') as { name?: string; bin?: Record<string, string> | string };
      const names = [manifest.name ?? '', ...(typeof manifest.bin === 'object' && manifest.bin ? Object.keys(manifest.bin) : [])];
      for (const name of names) {
        if (name.includes(FORBIDDEN)) named.push(`${file}: ${name}`);
      }
    }
    expect(named).toEqual([]);
  });

  it('gives a reason for every allowlist entry and keeps none that is unused', () => {
    const entries = ALLOWED.filter((entry) => entry.terms.includes('memory-stack'));
    expect(entries.map((entry) => entry.path)).toEqual(expect.arrayContaining(['CHANGELOG.md', 'docs/loop/']));
    for (const entry of entries) {
      expect(entry.reason.trim().length, entry.path).toBeGreaterThan(10);
    }
    expect(staleAllowed(['memory-stack'])).toEqual([]);
  });
});
