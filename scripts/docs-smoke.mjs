#!/usr/bin/env node
/**
 * Runs every ```bash smoke``` block in docs/novacortex-docs/quickstart.md.
 * With --fresh, recreates an isolated compose stack before running steps.
 */
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const quickstartPath = path.join(repoRoot, 'docs/novacortex-docs/quickstart.md');
let smokeOverrideDir = null;

function smokeOverridePath(hostPort) {
  if (!smokeOverrideDir) {
    smokeOverrideDir = mkdtempSync(path.join(tmpdir(), 'novacortex-smoke-'));
  }
  const override = path.join(smokeOverrideDir, 'compose-smoke.yml');
  writeFileSync(
    override,
    `services:\n  novacortex:\n    ports:\n      - "${hostPort}:3001"\n`,
  );
  return override;
}

function composeFiles(hostPort) {
  return ['-f', 'docker-compose.yml', '-f', smokeOverridePath(hostPort)];
}
const SMOKE_FENCE = /^```(\S+)\s+smoke\s*$/m;
const args = process.argv.slice(2);
const UP_BUILD_TIMEOUT_MS = 600_000;
const HEALTH_ATTEMPTS = 90;
const HEALTH_DELAY_SEC = 2;

function smokeBlocks(markdown) {
  const blocks = [];
  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(SMOKE_FENCE);
    if (!open) continue;
    const lang = open[1];
    const body = [];
    for (i++; i < lines.length; i++) {
      if (lines[i].trim() === '```') break;
      body.push(lines[i]);
    }
    blocks.push({ lang, body: body.join('\n').trim() });
  }
  return blocks;
}

function dockerDaemonOk() {
  return spawnSync('docker', ['info'], { encoding: 'utf8' }).status === 0;
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function smokeProjectId() {
  return `novacortex-smoke-${randomBytes(4).toString('hex')}`;
}

function composeBaseArgs(project, hostPort) {
  return ['compose', '-p', project, ...composeFiles(hostPort)];
}

function runStep(step, argv, env = process.env, timeoutMs = 300_000) {
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
  });
  if (result.status !== 0) {
    const detail = `${result.stdout}\n${result.stderr}`.trim();
    throw new Error(`${step} failed (${result.status}): ${detail}`);
  }
  return `${result.stdout}${result.stderr}`;
}

function runBash(step, script, env, timeoutMs = 300_000) {
  const result = spawnSync(script, [], {
    shell: true,
    cwd: repoRoot,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
  });
  if (result.status !== 0) {
    const detail = `${result.stdout}\n${result.stderr}`.trim();
    throw new Error(`${step} failed (${result.status}): ${detail}`);
  }
  return `${result.stdout}${result.stderr}`;
}

function readAdminToken(project, hostPort) {
  const out = runStep(
    'read-token',
    ['docker', ...composeBaseArgs(project, hostPort), 'exec', '-T', 'novacortex', 'cat', '/data/admin-token'],
  ).trim();
  const adminToken = new RegExp(`^nc_${'pat'}_[A-Za-z0-9_-]{16,}$`);
  if (!adminToken.test(out)) {
    throw new Error('admin token from container is missing or malformed');
  }
  return out;
}

function waitHealthy(baseUrl) {
  const url = `${baseUrl.replace(/\/$/, '')}/health`;
  for (let attempt = 0; attempt < HEALTH_ATTEMPTS; attempt++) {
    const probe = spawnSync(
      'curl',
      ['-sf', '--retry', '3', '--retry-delay', '1', '--retry-all-errors', url],
      { encoding: 'utf8' },
    );
    if (probe.status === 0) return;
    spawnSync('sleep', [String(HEALTH_DELAY_SEC)]);
  }
  throw new Error(`health endpoint did not become ready (${url})`);
}

function substituteBaseUrl(script, baseUrl) {
  return script.replace(/http:\/\/localhost:3001/g, baseUrl);
}

function isDuplicateUpBlock(body) {
  return /\bdocker\s+compose\b[\s\S]*\bup\b/.test(body) && /--build|-d/.test(body);
}

function smokeStackEnv(project, hostPort) {
  const baseUrl = `http://127.0.0.1:${hostPort}`;
  return {
  ...process.env,
    COMPOSE_PROJECT_NAME: project,
    NOVACORTEX_SMOKE_HOST_PORT: String(hostPort),
    NOVACORTEX_SMOKE_BASE_URL: baseUrl,
  };
}

async function main() {
  const markdown = readFileSync(quickstartPath, 'utf8');
  const blocks = smokeBlocks(markdown);
  if (args.includes('--list')) {
    process.stdout.write(String(blocks.length));
    return;
  }
  if (!dockerDaemonOk()) {
    console.error('na (docker daemon not available)');
    process.exit(2);
  }

  const project = smokeProjectId();
  const hostPort = await pickFreePort();
  const stackEnv = smokeStackEnv(project, hostPort);
  const baseUrl = stackEnv.NOVACORTEX_SMOKE_BASE_URL;

  const teardown = () => {
    runStep(
      'down',
      ['docker', ...composeBaseArgs(project, hostPort), 'down', '-v', '--remove-orphans'],
      stackEnv,
      300_000,
    );
  };

  try {
    if (args.includes('--fresh')) {
      runStep(
        'down',
        ['docker', ...composeBaseArgs(project, hostPort), 'down', '-v', '--remove-orphans'],
        stackEnv,
        300_000,
      );
      runStep(
        'up',
        ['docker', ...composeBaseArgs(project, hostPort), 'up', '-d', '--build'],
        stackEnv,
        UP_BUILD_TIMEOUT_MS,
      );
      waitHealthy(baseUrl);
    }
    const token = readAdminToken(project, hostPort);
    const env = { ...stackEnv, NOVACORTEX_TOKEN: token };
    let ran = 0;
    blocks.forEach((block, index) => {
      if (block.lang !== 'bash') {
        throw new Error(`smoke block ${index + 1} must be bash, got ${block.lang}`);
      }
      if (args.includes('--fresh') && isDuplicateUpBlock(block.body)) {
        return;
      }
      const script = substituteBaseUrl(block.body, baseUrl);
      runBash(`step-${index + 1}`, script, env);
      ran += 1;
    });
    process.stdout.write(`ok (${ran} smoke steps, project ${project}, port ${hostPort})\n`);
  } finally {
    if (args.includes('--fresh')) {
      try {
        teardown();
      } catch (e) {
        console.error(String(e instanceof Error ? e.message : e));
        process.exit(1);
      }
    }
    if (smokeOverrideDir) rmSync(smokeOverrideDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});