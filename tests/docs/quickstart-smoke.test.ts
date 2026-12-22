import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, afterAll, vi } from 'vitest';
import { buildTestApp, jsonRequest } from '../helpers/test-server.js';
import { installSetupRoute } from '../../packages/shell/src/http/routes/setup.js';
import { tokenService } from '../../packages/shell/src/services/token-service.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const quickstartPath = path.join(repoRoot, 'docs/novacortex-docs/quickstart.md');
const smokeScript = path.join(repoRoot, 'scripts/docs-smoke.mjs');

const SMOKE_FENCE = /^```(\S+)\s+smoke\s*$/m;

function smokeBlocks(markdown: string): Array<{ lang: string; body: string }> {
  const blocks: Array<{ lang: string; body: string }> = [];
  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i]!.match(SMOKE_FENCE);
    if (!open) continue;
    const lang = open[1]!;
    const body: string[] = [];
    for (i++; i < lines.length; i++) {
      if (lines[i]!.trim() === '```') break;
      body.push(lines[i]!);
    }
    blocks.push({ lang, body: body.join('\n').trim() });
  }
  return blocks;
}

function dockerDaemonOk(): boolean {
  const probe = spawnSync('docker', ['info'], { encoding: 'utf8' });
  return probe.status === 0;
}

/** Gate GS runs this explicitly; default `npm test` must not hold workers for ~10 minutes (Q-08). */
function quickstartSmokeEnabled(): boolean {
  return process.env.NOVACORTEX_QUICKSTART_SMOKE === '1';
}

describe('quickstart.md smoke blocks', () => {
  it('declares executable smoke steps in the quickstart', () => {
    const markdown = readFileSync(quickstartPath, 'utf8');
    const blocks = smokeBlocks(markdown);
    expect(blocks.length).toBeGreaterThanOrEqual(5);
    for (const block of blocks) {
      expect(block.lang, block.body.slice(0, 80)).toMatch(/^bash$/);
      expect(block.body.length).toBeGreaterThan(0);
      expect(block.body).not.toMatch(/nc_pat_[A-Za-z0-9_-]{20,}/);
    }
    expect(markdown).toContain('memoryType');
    expect(markdown).toMatch(/salience.*0.*10|0\s*to\s*10/i);
    expect(markdown).not.toMatch(/\btype:\s*[`"]?semantic[`"]?/);
    expect(markdown).toMatch(/--retry 30/);
  });

  it('documents install-from-repository for in-tree SDK packages (Q-19)', () => {
    const markdown = readFileSync(quickstartPath, 'utf8');
    expect(markdown).toMatch(/install from the repository|install from repository/i);
    expect(markdown).toMatch(/no Perl SDK in-tree|no perl sdk in-tree/i);
  });
});

let setupExchangeIpSeq = 0;

function setupExchangeRequest(
  app: Awaited<ReturnType<typeof buildTestApp>>['app'],
  body?: unknown,
) {
  process.env.TRUST_PROXY = 'true';
  const ip = `10.98.${Math.floor(setupExchangeIpSeq / 250)}.${setupExchangeIpSeq % 250}`;
  setupExchangeIpSeq += 1;
  return jsonRequest(app, 'POST', '/setup/exchange', body, { 'x-forwarded-for': ip });
}

afterAll(() => {
  delete process.env.TRUST_PROXY;
});

describe('POST /setup/exchange hardening (shell)', () => {
  it('rejects surrounding whitespace without trimming', async () => {
    const { app, svc } = await buildTestApp([installSetupRoute]);
    const code = await svc.generateBootstrapCode();
    const res = await setupExchangeRequest(app, { code: ` ${code} ` });
    expect(res.status).toBe(401);
    expect((res.body as { error: string }).error).toBe('invalid_setup_code');
  });

  it('rejects codes longer than 128 characters with 400', async () => {
    const { app } = await buildTestApp([installSetupRoute]);
    const res = await setupExchangeRequest(app, { code: `nc_boot_${'x'.repeat(200)}` });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toBe('bad_request');
  });

  it('does not leak internal errors on unknown codes', async () => {
    const { app, svc } = await buildTestApp([installSetupRoute]);
    await svc.generateBootstrapCode();
    const res = await setupExchangeRequest(app, { code: 'nc_boot_not_a_real_code' });
    expect(res.status).toBe(401);
    expect((res.body as { error: string }).error).toBe('invalid_setup_code');
    expect(JSON.stringify(res.body)).not.toMatch(/Surreal|stack|Error:/i);
  });

  it('returns internal_error without leaking DB errors from exchange', async () => {
    const { app, svc } = await buildTestApp([installSetupRoute]);
    const code = await svc.generateBootstrapCode();
    vi.spyOn(tokenService, 'exchangeBootstrapCode').mockRejectedValueOnce(
      new Error('SurrealDB connection refused'),
    );
    const res = await setupExchangeRequest(app, { code });
    expect(res.status).toBe(500);
    expect((res.body as { error: string }).error).toBe('internal_error');
    expect(JSON.stringify(res.body)).not.toMatch(/Surreal|connection refused|Error:/i);
  });
});

describe('scripts/docs-smoke.mjs', () => {
  it('exists and lists the same smoke blocks as the quickstart', () => {
    expect(existsSync(smokeScript), 'scripts/docs-smoke.mjs is missing').toBe(true);
    const listed = spawnSync(process.execPath, [smokeScript, '--list'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(listed.status, `${listed.stdout}\n${listed.stderr}`).toBe(0);
    const count = Number.parseInt(listed.stdout.trim().split('\n').pop() ?? '', 10);
    const blocks = smokeBlocks(readFileSync(quickstartPath, 'utf8'));
    expect(count).toBe(blocks.length);
  });

  it('exits 2 (na) when DOCKER_HOST points at an unreachable socket', () => {
    const probe = spawnSync(process.execPath, [smokeScript], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        DOCKER_HOST: 'unix:///tmp/novacortex-smoke-no-such-docker.sock',
      },
    });
    expect(probe.status).toBe(2);
    expect(`${probe.stdout}${probe.stderr}`).toMatch(/na \(docker daemon not available\)/);
  });

  it('documents export NOVACORTEX_TOKEN before any ${NOVACORTEX_TOKEN} use', () => {
    const markdown = readFileSync(quickstartPath, 'utf8');
    const blocks = smokeBlocks(markdown);
    let sawExport = false;
    for (const block of blocks) {
      if (/export\s+NOVACORTEX_TOKEN=/i.test(block.body)) sawExport = true;
      if (block.body.includes('${NOVACORTEX_TOKEN}') && !sawExport) {
        throw new Error('export NOVACORTEX_TOKEN must appear in an earlier smoke block');
      }
    }
    expect(sawExport).toBe(true);
  });

  it.runIf(quickstartSmokeEnabled() && dockerDaemonOk())(
    'runs the quickstart smoke flow against a fresh isolated container',
    () => {
      const started = Date.now();
      const run = spawnSync(process.execPath, [smokeScript, '--fresh'], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 610_000,
      });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
      expect(run.stdout).toMatch(/^ok \(\d+ smoke steps,/);
      const elapsed = Date.now() - started;
      expect(elapsed).toBeLessThan(10 * 60 * 1000);
    },
    610_000,
  );
});