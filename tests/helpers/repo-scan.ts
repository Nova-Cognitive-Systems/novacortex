/**
 * Repository scan for the cleanup tests of K.15 (tests/repo/cleanup.test.ts,
 * tests/repo/names.test.ts). Lists the files of the working tree that git
 * knows or would add, and names the remnants of the previous layout that must
 * not come back.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export type Term = 'redis' | 'qdrant' | 'ollama-init' | 'memory-stack';

/**
 * `redis` is matched as a word so that "redistribution" in license texts is
 * not a hit; `REDIS_URL`, `redis://`, `ioredis` and `redisClient` are.
 */
export const TERM_PATTERNS: Record<Term, RegExp> = {
  redis: /(?<![a-z])[Rr]edis(?![a-z])|REDIS|ioredis/,
  qdrant: /qdrant/i,
  'ollama-init': /ollama-init/i,
  'memory-stack': /memory-stack/i,
};

export const TERMS = Object.keys(TERM_PATTERNS) as Term[];

export interface Allowed {
  /** Repository path. A trailing `/` allows a directory, a trailing `*` a name prefix. */
  path: string;
  terms: Term[];
  reason: string;
}

const ALL: Term[] = ['redis', 'qdrant', 'ollama-init', 'memory-stack'];

/**
 * Every place that may still name the previous layout, with the reason.
 * An entry that no longer matches anything fails the cleanup test, so the
 * list cannot outlive its reasons.
 */
export const ALLOWED: Allowed[] = [
  // History.
  { path: 'CHANGELOG.md', terms: ALL, reason: 'release history of the previous layout' },
  { path: 'docs/loop/', terms: ALL, reason: 'spec, plan and ticket briefs quote the previous layout' },
  {
    path: 'docs/novacortex-docs/migration-v2.md',
    terms: ['redis', 'qdrant'],
    reason: 'migration guide: names what an installation of the previous layout ran',
  },

  // Protected loop tooling (C-19): not changed by this ticket.
  { path: 'scripts/loop/', terms: ['qdrant'], reason: 'protected loop tooling names the legacy live stack' },
  { path: 'scripts/port/', terms: ['memory-stack'], reason: 'protected port gate matches the legacy core alias' },
  { path: 'tests/port/', terms: ['qdrant'], reason: 'port manifest records the legacy paths of each module' },
  { path: 'tests/loop/', terms: ['memory-stack'], reason: 'fixture repositories of the loop CI tests' },

  // These tests name what they forbid.
  { path: 'tests/helpers/repo-scan.ts', terms: ALL, reason: 'defines the forbidden terms' },
  { path: 'tests/repo/cleanup.test.ts', terms: ALL, reason: 'names the forbidden terms' },
  { path: 'tests/repo/names.test.ts', terms: ['memory-stack'], reason: 'names the forbidden string' },

  // Legacy variable names: the shell warns about them and the docs say what to use instead.
  { path: 'packages/shell/src/config.ts', terms: ['redis', 'qdrant'], reason: 'warns about legacy variable names' },
  { path: 'tests/shell/config.test.ts', terms: ['redis', 'qdrant'], reason: 'asserts the legacy variable warnings' },
  {
    path: 'docs/novacortex-docs/configuration.md',
    terms: ['redis', 'qdrant'],
    reason: 'table of legacy variable names and their replacements',
  },
  { path: 'README.md', terms: ['qdrant'], reason: 'says that legacy variable names only print a warning' },

  // C-11: kept until the maintainer decides on known deviation KD-3.
  {
    path: 'packages/core/src/lib/env-config.ts',
    terms: ['qdrant'],
    reason: 'C-11: kept with its pinned test until the maintainer decides on KD-3',
  },
  {
    path: 'packages/core/src/index.ts',
    terms: ['qdrant'],
    reason: 'C-11: re-exports resolveQdrantConfig, which the pinned test imports from the package',
  },
  { path: 'tests/core/env-config.test.ts', terms: ['qdrant'], reason: 'C-11: pinned v1.3.2 test of env-config.ts' },

  // Tests that must stay as they are (test-diff guard, unit check).
  {
    path: 'tests/api/namespace-limit.test.ts',
    terms: ['memory-stack'],
    reason: 'asserts that the limit message does not carry the legacy name',
  },
  {
    path: 'tests/api/route-inventory.test.ts',
    terms: ['qdrant'],
    reason: 'names the one documented v1.3.2 route that was not ported (C-17)',
  },
  {
    path: 'tests/fixtures/openapi-v1.3.2-routes.json',
    terms: ['qdrant'],
    reason: 'frozen route list of the v1.3.2 OpenAPI document',
  },
  {
    path: 'tests/core/vector-store.contract.test.ts',
    terms: ['qdrant'],
    reason: 'asserts that the store path loads no Qdrant client (C-03)',
  },
  { path: 'tests/core/fixtures/', terms: ['qdrant'], reason: 'import recorder and its control for the C-03 test' },
  { path: 'tests/core/sparse-text.test.ts', terms: ['qdrant'], reason: 'ported v1.3.2 test: sample tokens' },
  { path: 'tests/core/hybrid-search.test.ts', terms: ['qdrant'], reason: 'ported v1.3.2 test, unchanged' },
  { path: 'tests/core/decay-persistence.test.ts', terms: ['qdrant'], reason: 'ported v1.3.2 test, unchanged' },
  { path: 'tests/core/intelligence-service.test.ts', terms: ['qdrant'], reason: 'ported v1.3.2 test, unchanged' },
  { path: 'tests/api/api-integration.test.ts', terms: ['qdrant'], reason: 'ported v1.3.2 test, unchanged' },
  { path: 'tests/mcp/readme-snippet.test.ts', terms: ['qdrant'], reason: 'asserts that the README snippet needs no legacy service' },

  // Benchmark data of earlier runs: corpus text and recorded run settings.
  { path: 'scripts/benchmark/corpus.json', terms: ['redis'], reason: 'benchmark corpus text' },
  { path: 'scripts/benchmark/questions.json', terms: ['redis'], reason: 'benchmark question set' },
  { path: 'scripts/benchmark/results.json', terms: ['redis'], reason: 'recorded benchmark answers' },
  {
    path: 'scripts/benchmark/longmemeval/results-*',
    terms: ['qdrant'],
    reason: 'recorded settings of LongMemEval runs against v1.3.x',
  },
];

/** P3.5 may add a Qdrant store under an `optional/` directory (C-07). */
export function isOptionalPath(file: string): boolean {
  return file.split('/').includes('optional');
}

export function allowedFor(file: string, term: Term): Allowed | undefined {
  return ALLOWED.find((entry) => entry.terms.includes(term) && matchesEntry(entry, file));
}

export function matchesEntry(entry: Allowed, file: string): boolean {
  if (entry.path.endsWith('/')) return file.startsWith(entry.path);
  if (entry.path.endsWith('*')) return file.startsWith(entry.path.slice(0, -1));
  return file === entry.path;
}

let listed: string[] | undefined;

/**
 * Files git tracks or would add (untracked and not ignored) that exist in
 * the working tree, as repository paths with forward slashes.
 */
export function repoFiles(): string[] {
  if (listed) return listed;
  const result = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`git ls-files failed: ${result.stderr || result.error?.message || `exit ${result.status}`}`);
  }
  const seen = new Set<string>();
  for (const file of result.stdout.split('\0')) {
    if (!file || seen.has(file)) continue;
    const full = path.join(repoRoot, file);
    if (existsSync(full) && statSync(full).isFile()) seen.add(file);
  }
  listed = [...seen].sort();
  return listed;
}

const texts = new Map<string, string | null>();

/** Content of a text file, or null for a binary file. */
export function readText(file: string): string | null {
  if (texts.has(file)) return texts.get(file)!;
  const buffer = readFileSync(path.join(repoRoot, file));
  const text = buffer.subarray(0, 8000).includes(0) ? null : buffer.toString('utf8');
  texts.set(file, text);
  return text;
}

export interface Hit {
  file: string;
  line: number;
  term: Term;
  text: string;
}

/** Lines of text files that match a term and are not covered by the allowlist. */
export function remnantHits(terms: Term[]): Hit[] {
  const hits: Hit[] = [];
  for (const file of repoFiles()) {
    const wanted = terms.filter((term) => !allowedFor(file, term) && !(term === 'qdrant' && isOptionalPath(file)));
    if (wanted.length === 0) continue;
    const text = readText(file);
    if (text === null) continue;
    if (!wanted.some((term) => TERM_PATTERNS[term].test(text))) continue;
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      for (const term of wanted) {
        if (TERM_PATTERNS[term].test(lines[index]!)) {
          hits.push({ file, line: index + 1, term, text: lines[index]!.trim().slice(0, 160) });
        }
      }
    }
  }
  return hits;
}

/** Files whose path matches a term and is not covered by the allowlist. */
export function remnantPaths(terms: Term[]): string[] {
  return repoFiles().filter((file) => terms.some(
    (term) => TERM_PATTERNS[term].test(file) && !allowedFor(file, term) && !(term === 'qdrant' && isOptionalPath(file)),
  ));
}

/** Allowlist entries, restricted to `terms`, that no longer cover any file that names one of their terms. */
export function staleAllowed(terms: Term[] = TERMS): string[] {
  const stale: string[] = [];
  for (const entry of ALLOWED) {
    const own = entry.terms.filter((term) => terms.includes(term));
    if (own.length === 0) continue;
    const used = repoFiles().some((file) => {
      if (!matchesEntry(entry, file)) return false;
      if (own.some((term) => TERM_PATTERNS[term].test(file))) return true;
      const text = readText(file);
      return text !== null && own.some((term) => TERM_PATTERNS[term].test(text));
    });
    if (!used) stale.push(`${entry.path} (${own.join(', ')})`);
  }
  return stale;
}

/** Short report of the first hits, grouped by file, for an assertion message. */
export function describeHits(hits: Hit[], limit = 40): string {
  const byFile = new Map<string, Hit[]>();
  for (const hit of hits) byFile.set(hit.file, [...(byFile.get(hit.file) ?? []), hit]);
  const lines: string[] = [`${hits.length} hits in ${byFile.size} files`];
  for (const [file, list] of [...byFile].slice(0, limit)) {
    const first = list[0]!;
    lines.push(`${file}:${first.line} [${first.term}] ${first.text}${list.length > 1 ? ` (+${list.length - 1} more)` : ''}`);
  }
  if (byFile.size > limit) lines.push(`... and ${byFile.size - limit} more files`);
  return lines.join('\n');
}
