import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const globalSetup = path.join(repoRoot, 'tests', 'globalSetup.ts');

/**
 * The live-stack teardown schedules process.exit(0) after 500ms. The timer is
 * unref'd, so it only wins when some other handle is still open (the SurrealDB
 * socket on the live-stack job). This check opens that kind of handle itself,
 * so it does not need a database, and it deletes the failing file afterwards.
 * Vitest runs global teardowns in reverse order, so the real teardown is listed
 * last and runs first, while this handle is still open.
 */
const HOLD_MS = 1200;

const scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith('VITEST') || key === 'API_TOKEN') continue;
    env[key] = value;
  }
  env.CI_SKIP_LIVE = '1';
  return env;
}

it('a failing test under the live-stack global setup exits non-zero', () => {
  const dir = mkdtempSync(path.join(repoRoot, 'tmp-live-stack-exit-'));
  scratch.push(dir);
  const failFile = path.join(dir, 'intentional-fail.test.ts');
  const holdFile = path.join(dir, 'hold-open.ts');
  const configFile = path.join(dir, 'vitest.config.mjs');

  writeFileSync(
    failFile,
    [
      "import { expect, test } from 'vitest';",
      "test('intentional live-stack failure', () => {",
      "  expect(false, 'intentional live-stack failure').toBe(true);",
      '});',
      '',
    ].join('\n'),
  );
  writeFileSync(
    holdFile,
    [
      "import net from 'node:net';",
      'const server = net.createServer();',
      'export async function setup() {',
      '  await new Promise((resolve, reject) => {',
      "    server.once('error', reject);",
      "    server.listen(0, '127.0.0.1', () => resolve());",
      '  });',
      '}',
      'export async function teardown() {',
      `  await new Promise((resolve) => setTimeout(resolve, ${HOLD_MS}));`,
      '  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));',
      '}',
      '',
    ].join('\n'),
  );
  writeFileSync(
    configFile,
    [
      'import path from "node:path";',
      'export default {',
      `  root: ${JSON.stringify(repoRoot)},`,
      '  resolve: {',
      '    alias: {',
      `      "@memory-stack/core": path.resolve(${JSON.stringify(repoRoot)}, "packages/core/dist/index.js"),`,
      '    },',
      '  },',
      '  test: {',
      `    include: [${JSON.stringify(path.relative(repoRoot, failFile))}],`,
      `    globalSetup: [${JSON.stringify(holdFile)}, ${JSON.stringify(globalSetup)}],`,
      '    fileParallelism: false,',
      '    watch: false,',
      '    environment: "node",',
      '    testTimeout: 10000,',
      '    hookTimeout: 10000,',
      '  },',
      '};',
      '',
    ].join('\n'),
  );

  const result = spawnSync(
    process.execPath,
    [
      '--experimental-vm-modules',
      path.join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs'),
      'run',
      '--config',
      configFile,
      '--fileParallelism=false',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: childEnv(),
      timeout: 60_000,
    },
  );
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  const detail = [
    `status=${result.status}`,
    `signal=${result.signal}`,
    result.error ? `error=${result.error.message}` : '',
    output.slice(-2500),
  ].filter(Boolean).join('\n');

  expect(result.error, detail).toBeUndefined();
  expect(result.signal, detail).toBeNull();
  expect(output, detail).toContain('intentional live-stack failure');
  expect(result.status, detail).toBe(1);
}, 90_000);
