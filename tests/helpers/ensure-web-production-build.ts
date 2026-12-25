import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const webPkgDir = path.join(repoRoot, 'packages/web');
const webBuildIdFile = path.join(webPkgDir, '.next/BUILD_ID');
const webBuildInputs = [
  path.join(webPkgDir, 'package.json'),
  path.join(webPkgDir, 'next.config.ts'),
  path.join(webPkgDir, 'tsconfig.json'),
];
let webBuildTriggered = false;

function productionBuildIsStale(): boolean {
  if (!existsSync(webBuildIdFile)) return true;
  const builtAt = statSync(webBuildIdFile).mtimeMs;
  for (const input of webBuildInputs) {
    if (existsSync(input) && statSync(input).mtimeMs > builtAt) return true;
  }
  return false;
}

/** One production build so embedded Next serves without `next dev` (avoids CI dev-server locks). */
export function ensureWebProductionBuild(): void {
  if (!productionBuildIsStale()) return;
  if (webBuildTriggered) return;
  const env = { ...process.env };
  delete env.TURBOPACK;
  webBuildTriggered = true;
  const result = spawnSync('npm', ['run', 'build', '--workspace=packages/web'], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 600_000,
    stdio: 'pipe',
    env,
  });
  if (result.status !== 0) {
    webBuildTriggered = false;
    const out = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.slice(-4000);
    throw new Error(`packages/web production build failed:\n${out}`);
  }
}