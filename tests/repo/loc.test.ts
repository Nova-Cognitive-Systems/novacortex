/**
 * No source module under packages/shell/src is over 400 lines (C-24).
 * The first test counts on its own, the others pin the checker that CI
 * and builders run: scripts/port/loc-check.mjs.
 */
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const shellSrc = path.join(repoRoot, 'packages', 'shell', 'src');
const checker = path.join(repoRoot, 'scripts', 'port', 'loc-check.mjs');
const LIMIT = 400;

const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Follows symbolic links. A directory that was already walked is not walked again. */
function sourceFiles(dir: string, walked = new Set<string>()): string[] {
  const real = realpathSync(dir);
  if (walked.has(real)) return [];
  walked.add(real);
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const stat = statSync(abs, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isDirectory()) found.push(...sourceFiles(abs, walked));
    else if (stat.isFile() && /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(name)) found.push(abs);
  }
  return found;
}

function lineCount(file: string): number {
  const text = readFileSync(file, 'utf8');
  if (text.length === 0) return 0;
  const breaks = text.split('\n').length - 1;
  return text.endsWith('\n') ? breaks : breaks + 1;
}

function lines(count: number, newlineAtEnd = true): string {
  const body = Array.from({ length: count }, (_, index) => `export const line${index} = ${index};`).join('\n');
  return newlineAtEnd ? `${body}\n` : body;
}

function run(args: string[]) {
  return spawnSync(process.execPath, [checker, ...args], { cwd: repoRoot, encoding: 'utf8' });
}

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'loc-check-'));
  scratch.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

describe('400-line limit for packages/shell/src', () => {
  it('no module under packages/shell/src is over 400 lines', () => {
    const files = sourceFiles(shellSrc);
    const over = files
      .map((file) => ({ file: path.relative(repoRoot, file), lines: lineCount(file) }))
      .filter((entry) => entry.lines > LIMIT);

    expect(files.length).toBeGreaterThan(20);
    expect(over).toEqual([]);
  });

  it('the checker passes on the repository and reports what it counted', () => {
    const result = run([]);

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toMatch(/^loc-check: ok, \d+ files under packages\/shell\/src, limit 400$/m);
  });

  it('the checker names every module over the limit and exits 1', () => {
    const dir = tree({
      'fits.ts': lines(400),
      'over.ts': lines(401),
      'nested/deep/far-over.mjs': lines(450),
      'notes.md': lines(1000),
      'data.json': lines(1000),
    });

    const result = run(['--root', dir]);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('loc-check: over.ts has 401 lines (limit 400)');
    expect(result.stdout).toContain('loc-check: nested/deep/far-over.mjs has 450 lines (limit 400)');
    expect(result.stdout).not.toContain('fits.ts');
    expect(result.stdout).not.toContain('notes.md');
    expect(result.stdout).not.toContain('data.json');
  });

  it('the checker counts a last line that has no line break', () => {
    const dir = tree({ 'edge.ts': lines(401, false), 'fits.ts': lines(400, false) });

    const result = run(['--root', dir]);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('loc-check: edge.ts has 401 lines (limit 400)');
    expect(result.stdout).not.toContain('fits.ts');
  });

  it('the checker counts a module that is reached through a symbolic link', () => {
    const outside = tree({ 'big.ts': lines(401), 'pack/far-over.ts': lines(450) });
    const dir = tree({ 'fits.ts': lines(400) });
    symlinkSync(path.join(outside, 'big.ts'), path.join(dir, 'linked.ts'));
    symlinkSync(path.join(outside, 'pack'), path.join(dir, 'linked-dir'));
    symlinkSync(path.join(outside, 'no-such-file.ts'), path.join(dir, 'dangling.ts'));

    const result = run(['--root', dir]);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('loc-check: linked.ts has 401 lines (limit 400)');
    expect(result.stdout).toContain('loc-check: linked-dir/far-over.ts has 450 lines (limit 400)');
    expect(result.stdout).not.toContain('dangling.ts');
    expect(sourceFiles(dir).map((file) => path.relative(dir, file)).sort()).toEqual([
      'fits.ts',
      'linked-dir/far-over.ts',
      'linked.ts',
    ]);
  });

  it('the checker ends on a symbolic link that points back into the tree', () => {
    const dir = tree({ 'nested/over.ts': lines(401) });
    symlinkSync(dir, path.join(dir, 'nested', 'loop'));

    const result = run(['--root', dir]);

    expect(result.status).toBe(1);
    expect(result.stdout.match(/has 401 lines/g)).toHaveLength(1);
    expect(sourceFiles(dir)).toHaveLength(1);
  });

  it('the checker takes another limit and refuses a root that does not exist', () => {
    const dir = tree({ 'small.ts': lines(11) });

    const tight = run(['--root', dir, '--max', '10']);
    const loose = run(['--root', dir, '--max', '11']);
    const missing = run(['--root', path.join(dir, 'no-such-dir')]);

    expect(tight.status).toBe(1);
    expect(tight.stdout).toContain('loc-check: small.ts has 11 lines (limit 10)');
    expect(loose.status).toBe(0);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('loc-check: root not found');
  });

  it('is wired as the root script port:loc', () => {
    const manifest = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    expect(manifest.scripts['port:loc']).toBe('node scripts/port/loc-check.mjs');
  });
});
