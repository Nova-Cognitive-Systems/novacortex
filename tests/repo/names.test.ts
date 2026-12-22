/**
 * C-15: repository-wide rename waits for K.15. Here we guard user-facing surfaces.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const FORBIDDEN = 'memory-stack';

function importSpecifiers(line: string): string[] {
  const specs: string[] = [];
  for (const match of line.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) specs.push(match[1]!);
  for (const match of line.matchAll(/\bimport\s+['"]([^'"]+)['"]/g)) specs.push(match[1]!);
  for (const match of line.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.push(match[1]!);
  for (const match of line.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.push(match[1]!);
  return specs;
}

/** Legacy scoped packages remain in import specifiers until K.15. */
function isAllowedLegacyImport(line: string): boolean {
  const specs = importSpecifiers(line);
  if (specs.length) {
    return specs.every((spec) => spec.startsWith('@memory-stack/') || spec === 'memory-stack-api');
  }
  if (/"@memory-stack\/[^"]+"/.test(line)) return true;
  if (/serviceName\s*\?\?\s*['"]memory-stack-api['"]/.test(line)) return true; // K.15 follow-up rename
  return false;
}

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

function assertNoForbidden(relativePath: string, content: string, allowShellImport = false): void {
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.includes(FORBIDDEN)) continue;
    if (allowShellImport && isAllowedLegacyImport(line)) continue;
    if (allowShellImport && (line.includes('.memory-stack-license') || line.includes('.memory-stack-federation'))) {
      continue;
    }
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
    const shellRoot = path.join(repoRoot, 'packages/shell');
    for (const file of collectFiles(shellRoot)) {
      if (file.endsWith('.ts') || file.endsWith('.tsx') || file.endsWith('.json')) {
        const relative = path.relative(repoRoot, file);
        assertNoForbidden(relative, readFileSync(file, 'utf8'), true);
      }
    }
  });
});