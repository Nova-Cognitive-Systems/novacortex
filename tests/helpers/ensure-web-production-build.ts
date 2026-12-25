import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const webBuildIdFile = path.join(repoRoot, 'packages/web/.next/BUILD_ID');
let webBuildTriggered = false;

/** One production build so embedded Next serves without `next dev` (avoids CI dev-server locks). */
export function ensureWebProductionBuild(): void {
  if (existsSync(webBuildIdFile)) return;
  if (webBuildTriggered) return;
  webBuildTriggered = true;
  const result = spawnSync('npm', ['run', 'build', '--workspace=packages/web'], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 600_000,
    stdio: 'pipe',
  });
  if (result.status !== 0) {
    const out = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.slice(-4000);
    throw new Error(`packages/web production build failed:\n${out}`);
  }
}