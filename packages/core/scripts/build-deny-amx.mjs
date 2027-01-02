#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'dist', 'native');
mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'deny-amx.node');
const src = path.join(root, 'native', 'deny-amx.c');

const candidates = [
  path.join(path.dirname(process.execPath), '..', 'include', 'node'),
  '/usr/include/node',
  '/usr/local/include/node',
  '/home/ubuntu/.nvm/versions/node/v22.24.0/include/node',
];
let include = candidates.find((dir) => existsSync(path.join(dir, 'node_api.h')));
if (!include) {
  const version = process.version;
  const dest = path.join(tmpdir(), `node-${version}-headers`);
  const header = path.join(dest, 'include', 'node', 'node_api.h');
  if (!existsSync(header)) {
    mkdirSync(dest, { recursive: true });
    const url = `https://nodejs.org/dist/${version}/node-${version}-headers.tar.gz`;
    const response = await fetch(url);
    if (!response.ok) {
      console.error(`deny-amx: node headers download failed (${response.status})`);
      process.exit(1);
    }
    const archive = path.join(dest, 'headers.tar.gz');
    writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
    const extracted = spawnSync('tar', ['-xzf', archive, '-C', dest, '--strip-components=1'], { stdio: 'inherit' });
    if (extracted.status !== 0) {
      console.error('deny-amx: node headers could not be extracted');
      process.exit(extracted.status ?? 1);
    }
  }
  include = path.join(dest, 'include', 'node');
}
const built = spawnSync(
  'gcc',
  ['-shared', '-fPIC', '-O2', '-I', include, '-o', out, src],
  { stdio: 'inherit' },
);
if (built.status !== 0) {
  console.error('deny-amx: gcc failed');
  process.exit(built.status ?? 1);
}
