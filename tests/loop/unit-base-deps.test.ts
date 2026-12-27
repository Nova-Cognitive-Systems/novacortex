import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { type GitRepo, evidenceText, makeRepo, readReport, runScript } from './fixture-repo.js';

const repos: GitRepo[] = [];
const temps: string[] = [];

afterEach(() => {
  while (repos.length) repos.pop()?.cleanup();
  while (temps.length) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-out-'));
  temps.push(dir);
  return dir;
}

const VITEST_SHIM = `const fs = require('fs');
const path = require('path');
let out = '';
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--outputFile=')) out = arg.slice('--outputFile='.length);
}
const report = {
  testResults: [{
    name: path.join(process.cwd(), 'tests/stable.test.ts'),
    status: 'passed',
    assertionResults: [{ fullName: 'stable', status: 'passed', failureMessages: [] }],
  }],
};
fs.writeFileSync(out, JSON.stringify(report));
`;

/**
 * With `insideTree` the build also fails when the module resolves to a file
 * outside the worktree, as the Next.js bundler does for a linked package.
 */
function buildScript(needs: string, insideTree = false): string {
  let load = needs ? `require(${JSON.stringify(needs)});\n` : '';
  if (insideTree) {
    load += `const root = fs.realpathSync(require('path').resolve('../..')) + require('path').sep;
if (!fs.realpathSync(require.resolve(${JSON.stringify(needs)})).startsWith(root)) throw new Error('resolved outside the tree');
`;
  }
  return `const fs = require('fs');
${load}fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/built.txt', 'ok');
`;
}

function rootManifest(options: { dependsOnDepA: boolean; postinstall?: string }): string {
  const scripts: Record<string, string> = { test: 'node ./vitest-shim.cjs' };
  if (options.postinstall) scripts.postinstall = options.postinstall;
  const pkg: Record<string, unknown> = { name: 'unit-deps', version: '1.0.0', private: true, scripts };
  if (options.dependsOnDepA) pkg.dependencies = { 'dep-a': 'file:vendor/dep-a' };
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

/** Writes package-lock.json for the manifest in the working tree, without installing anything. */
function writeLock(fixture: GitRepo): void {
  const generated = spawnSync('npm', [
    'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--offline',
  ], { cwd: fixture.dir, encoding: 'utf8' });
  expect(generated.status, generated.stderr).toBe(0);
}

/**
 * The base commit depends on the local package dep-a. Its packages/core build
 * loads the module named by `baseBuildNeeds`, so the base build only passes
 * when that module resolves inside the base worktree.
 */
function baseWithLocalDep(
  baseBuildNeeds: string,
  options: { postinstall?: string; insideTree?: boolean } = {},
): GitRepo {
  const fixture = makeRepo();
  repos.push(fixture);
  fixture.write('package.json', rootManifest({ dependsOnDepA: true, postinstall: options.postinstall }));
  fixture.write('vendor/dep-a/package.json', `${JSON.stringify({ name: 'dep-a', version: '1.0.0', main: 'index.js' })}\n`);
  fixture.write('vendor/dep-a/index.js', "module.exports = 'dep-a';\n");
  fixture.write('packages/core/package.json', `${JSON.stringify({
    name: 'core-fixture',
    scripts: { build: 'node build.cjs' },
  })}\n`);
  fixture.write('packages/core/build.cjs', buildScript(baseBuildNeeds, options.insideTree));
  fixture.write('vitest-shim.cjs', VITEST_SHIM);
  writeLock(fixture);
  fixture.commit('base with a local dependency');
  fixture.branch();
  return fixture;
}

/** The head commit drops dep-a from the manifest, the lockfile and the build. */
function dropDepA(fixture: GitRepo): void {
  fixture.write('package.json', rootManifest({ dependsOnDepA: false }));
  fixture.write('packages/core/build.cjs', buildScript(''));
  writeLock(fixture);
  fixture.commit('drop the local dependency');
}

/**
 * Stands in for the node_modules of the branch. marker-pkg is in no lockfile,
 * so an install can never produce it: a tree that resolves it reuses this
 * directory.
 */
function installBranchModules(fixture: GitRepo): void {
  fixture.write('node_modules/marker-pkg/package.json', `${JSON.stringify({ name: 'marker-pkg', version: '1.0.0', main: 'index.js' })}\n`);
  fixture.write('node_modules/marker-pkg/index.js', "module.exports = 'marker';\n");
}

function runUnit(fixture: GitRepo) {
  const out = path.join(tempDir(), 'report.json');
  const result = runScript('scripts/loop/ci.mjs', [
    '--ticket', 'P0.8',
    '--repo', fixture.dir,
    '--base', 'main',
    '--checks', 'unit',
    '--out', out,
  ]);
  return { result, out };
}

describe('unit base dependencies', () => {
  it('installs the base dependencies when package-lock.json is identical', () => {
    const fixture = baseWithLocalDep('dep-a', { insideTree: true });
    fixture.write('notes.txt', 'head\n');
    fixture.commit('head change without a dependency change');
    expect(fixture.git(['diff', '--name-only', 'main', 'HEAD'])).toBe('notes.txt');
    installBranchModules(fixture);
    fixture.write('node_modules/dep-a/package.json', `${JSON.stringify({ name: 'dep-a', version: '1.0.0', main: 'index.js' })}\n`);
    fixture.write('node_modules/dep-a/index.js', "module.exports = 'dep-a';\n");

    const { result, out } = runUnit(fixture);
    expect(result.code, result.stderr).toBe(0);
    const unit = readReport(out).checks.find((check) => check.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('pass');
    expect(readdirSync(path.join(fixture.dir, 'node_modules'))).toEqual(['dep-a', 'marker-pkg']);
  }, 120_000);

  it('installs the base dependencies when package-lock.json differs', () => {
    const fixture = baseWithLocalDep('dep-a');
    dropDepA(fixture);
    installBranchModules(fixture);

    const { result, out } = runUnit(fixture);
    expect(result.code, result.stderr).toBe(0);
    const unit = readReport(out).checks.find((check) => check.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('pass');
    expect(readdirSync(path.join(fixture.dir, 'node_modules'))).toEqual(['marker-pkg']);
  }, 120_000);

  it('does not run install scripts in the base tree', () => {
    const fixture = baseWithLocalDep('dep-a', { postinstall: 'node -e "process.exit(1)"' });
    dropDepA(fixture);
    installBranchModules(fixture);

    const { result, out } = runUnit(fixture);
    expect(result.code, result.stderr).toBe(0);
    const unit = readReport(out).checks.find((check) => check.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('pass');
  }, 120_000);

  it('reuses the branch node_modules when the base has no lockfile', () => {
    const fixture = makeRepo();
    repos.push(fixture);
    fixture.write('package.json', rootManifest({ dependsOnDepA: false }));
    fixture.write('packages/core/package.json', `${JSON.stringify({
      name: 'core-fixture',
      scripts: { build: 'node build.cjs' },
    })}\n`);
    fixture.write('packages/core/build.cjs', buildScript('marker-pkg'));
    fixture.write('vitest-shim.cjs', VITEST_SHIM);
    fixture.commit('base without a lockfile');
    fixture.branch();
    writeLock(fixture);
    fixture.commit('add a lockfile');
    installBranchModules(fixture);

    const { result, out } = runUnit(fixture);
    expect(result.code, result.stderr).toBe(0);
    const unit = readReport(out).checks.find((check) => check.name === 'unit');
    expect(unit?.status, evidenceText(unit)).toBe('pass');
  }, 120_000);
});
