import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { chmodSync } from 'node:fs';
import { type GitRepo, evidenceText, makeRepo, runScript } from './fixture-repo.js';

const repos: GitRepo[] = [];

afterEach(() => {
  while (repos.length) repos.pop()?.cleanup();
});

const LGPL = 'LGPL-3.0-or-later';
const MIXED = 'Apache-2.0 AND LGPL-3.0-or-later';

type LockEntry = Record<string, unknown>;

function entry(name: string, version: string, license: string): LockEntry {
  return {
    version,
    license,
    resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`,
    integrity: `sha512-${Buffer.from(`${name}@${version}`).toString('base64')}`,
  };
}

function manifest(dependencies: Record<string, string>): string {
  return `${JSON.stringify({
    name: 'root',
    private: true,
    license: 'Apache-2.0',
    version: '1.0.0',
    dependencies,
  }, null, 2)}\n`;
}

function lock(packages: Record<string, LockEntry>): string {
  return `${JSON.stringify({
    name: 'root',
    lockfileVersion: 3,
    packages: { '': { name: 'root', license: 'Apache-2.0' }, ...packages },
  }, null, 2)}\n`;
}

const BASE_DEPENDENCIES = { 'zz-lgpl': '1.0.0', 'zz-mit': '1.0.0' };

const BASE_PACKAGES: Record<string, LockEntry> = {
  'node_modules/zz-lgpl': entry('zz-lgpl', '1.0.0', LGPL),
  'node_modules/@zz/lgpl-linux-x64': entry('@zz/lgpl-linux-x64', '1.0.0', LGPL),
  'node_modules/@zz/mixed-win32-x64': entry('@zz/mixed-win32-x64', '1.0.0', MIXED),
  'node_modules/zz-mit': entry('zz-mit', '1.0.0', 'MIT'),
};

/** The base branch already ships packages under LGPL, as `main` does with the sharp family. */
function start(basePackages: Record<string, LockEntry> = BASE_PACKAGES): GitRepo {
  const fixture = makeRepo();
  repos.push(fixture);
  fixture.write('package.json', manifest(BASE_DEPENDENCIES));
  fixture.write('package-lock.json', lock(basePackages));
  fixture.write('docs/loop/tickets/P0.8.md', '---\nid: P0.8\nscope:\n  - "package.json"\nprotectedPathExceptions: []\n---\n\n## Files\n\n- `package.json`\n');
  fixture.commit('base package');
  fixture.branch();
  return fixture;
}

function check(fixture: GitRepo) {
  const bin = path.join(fixture.dir, 'bin');
  fixture.write('bin/npm', `#!/usr/bin/env node
if (process.argv.includes('audit')) {
  process.stdout.write(JSON.stringify({ vulnerabilities: {} }));
  process.exit(0);
}
process.exit(1);
`);
  chmodSync(path.join(bin, 'npm'), 0o755);
  fixture.commit('change dependencies');
  return runScript('scripts/loop/check-deps.mjs', [
    '--repo', fixture.dir,
    '--base', 'main',
    '--ticket', 'P0.8',
  ], fixture.dir, { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` });
}

describe('deps with a license the base already carries', () => {
  it('passes when upgraded lock entries keep the license they have on the base', () => {
    const fixture = start();
    fixture.write('package-lock.json', lock({
      ...BASE_PACKAGES,
      'node_modules/@zz/lgpl-linux-x64': entry('@zz/lgpl-linux-x64', '1.1.0', LGPL),
      'node_modules/@zz/mixed-win32-x64': entry('@zz/mixed-win32-x64', '1.1.0', MIXED),
    }));
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
    expect(result.code).toBe(0);
  });

  it('passes when an upgraded direct dependency keeps the license it has on the base', () => {
    const fixture = start();
    fixture.write('package.json', manifest({ ...BASE_DEPENDENCIES, 'zz-lgpl': '1.1.0' }));
    fixture.write('package-lock.json', lock({
      ...BASE_PACKAGES,
      'node_modules/zz-lgpl': entry('zz-lgpl', '1.1.0', LGPL),
    }));
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
  });

  it('passes when the package moves to another place in the lockfile', () => {
    const fixture = start({
      'node_modules/zz-mit': entry('zz-mit', '1.0.0', 'MIT'),
      'node_modules/zz-mit/node_modules/@zz/lgpl-linux-x64': entry('@zz/lgpl-linux-x64', '1.0.0', LGPL),
    });
    fixture.write('package-lock.json', lock({
      'node_modules/zz-mit': entry('zz-mit', '1.0.0', 'MIT'),
      'node_modules/@zz/lgpl-linux-x64': entry('@zz/lgpl-linux-x64', '1.1.0', LGPL),
    }));
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'pass' });
  });

  it('is red for a new package with a license the base carries under another name', () => {
    const fixture = start();
    fixture.write('package-lock.json', lock({
      ...BASE_PACKAGES,
      'node_modules/@zz/lgpl-linux-x64': entry('@zz/lgpl-linux-x64', '1.1.0', LGPL),
      'node_modules/zz-new': entry('zz-new', '1.0.0', LGPL),
    }));
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-new license LGPL-3\.0-or-later is not compatible/);
    expect(evidenceText(result.json)).not.toMatch(/@zz\/lgpl-linux-x64/);
  });

  it('is red for a new direct dependency with a license that is not compatible', () => {
    const fixture = start();
    fixture.write('package.json', manifest({ ...BASE_DEPENDENCIES, 'zz-new': '1.0.0' }));
    fixture.write('package-lock.json', lock({
      ...BASE_PACKAGES,
      'node_modules/zz-new': entry('zz-new', '1.0.0', 'GPL-3.0-only'),
    }));
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-new license GPL-3\.0-only is not compatible/);
  });

  it('is red when the license of an existing package changes from compatible to not compatible', () => {
    const fixture = start();
    fixture.write('package-lock.json', lock({
      ...BASE_PACKAGES,
      'node_modules/zz-mit': entry('zz-mit', '2.0.0', LGPL),
    }));
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/zz-mit license LGPL-3\.0-or-later is not compatible/);
  });

  it('is red when an existing package changes to another license that is not compatible', () => {
    const fixture = start();
    fixture.write('package-lock.json', lock({
      ...BASE_PACKAGES,
      'node_modules/@zz/lgpl-linux-x64': entry('@zz/lgpl-linux-x64', '1.1.0', 'LGPL-3.0-only'),
    }));
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/@zz\/lgpl-linux-x64 license LGPL-3\.0-only is not compatible/);
  });

  it('is red when the installed manifest declares another license than the base lock entry', () => {
    const fixture = start();
    fixture.write('package-lock.json', lock({
      ...BASE_PACKAGES,
      'node_modules/@zz/lgpl-linux-x64': entry('@zz/lgpl-linux-x64', '1.1.0', LGPL),
    }));
    fixture.write('node_modules/@zz/lgpl-linux-x64/package.json', `${JSON.stringify({
      name: '@zz/lgpl-linux-x64',
      version: '1.1.0',
      license: 'GPL-3.0-only',
    })}\n`);
    const result = check(fixture);
    expect(result.json, `${result.stderr}\n${result.stdout}`).toMatchObject({ name: 'deps', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/@zz\/lgpl-linux-x64 license GPL-3\.0-only is not compatible/);
  });
});
