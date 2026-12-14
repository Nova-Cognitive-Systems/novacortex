import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BOT_NAME = 'Nova-DevBot';
export const BOT_EMAIL = '298337751+Nova-DevBot@users.noreply.github.com';

export function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  json: Record<string, unknown> | null;
}

export function evidenceText(json: { evidence?: unknown } | null | undefined): string {
  if (!json || json.evidence == null) return '';
  return typeof json.evidence === 'string' ? json.evidence : JSON.stringify(json.evidence);
}

export function runScript(
  rel: string,
  args: string[],
  cwd = repoRoot(),
  env?: NodeJS.ProcessEnv,
): RunResult {
  const script = path.resolve(repoRoot(), rel);
  const res = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env: env ? { ...process.env, ...env } : process.env,
  });
  const stdout = res.stdout ?? '';
  const stderr = res.stderr ?? '';
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { code: res.status, stdout, stderr, json };
}

export interface GitRepo {
  dir: string;
  git: (args: string[], env?: NodeJS.ProcessEnv) => string;
  write: (rel: string, content: string) => void;
  commit: (message: string, env?: NodeJS.ProcessEnv) => void;
  branch: (name?: string) => void;
  cleanup: () => void;
}

const botEnv = {
  GIT_AUTHOR_NAME: BOT_NAME,
  GIT_AUTHOR_EMAIL: BOT_EMAIL,
  GIT_COMMITTER_NAME: BOT_NAME,
  GIT_COMMITTER_EMAIL: BOT_EMAIL,
};

export function makeRepo(): GitRepo {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-fixture-'));
  const git = (args: string[], env: NodeJS.ProcessEnv = {}) => {
    const res = spawnSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, ...botEnv, ...env },
    });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
    }
    return (res.stdout ?? '').trim();
  };

  git(['init', '-b', 'main']);
  git(['config', 'user.name', BOT_NAME]);
  git(['config', 'user.email', BOT_EMAIL]);
  git(['config', 'core.hooksPath', '/dev/null']);
  git(['config', 'commit.gpgsign', 'false']);
  git(['config', 'core.autocrlf', 'false']);

  const write = (rel: string, content: string) => {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };

  write('README.md', 'synthetic fixture\n');
  git(['add', 'README.md']);
  git(['commit', '--no-verify', '-m', 'base']);

  return {
    dir,
    git,
    write,
    commit(message: string, env: NodeJS.ProcessEnv = {}) {
      const msgPath = path.join(dir, '.git', 'COMMIT_MSG_TMP');
      writeFileSync(msgPath, message.endsWith('\n') ? message : `${message}\n`);
      git(['add', '-A']);
      git(['commit', '--no-verify', '-F', msgPath], env);
    },
    branch(name = 'pr') {
      git(['checkout', '-b', name]);
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function readReport(file: string): { checks: Array<{ name: string; status: string; evidence?: unknown }> } {
  return JSON.parse(readFileSync(file, 'utf8')) as {
    checks: Array<{ name: string; status: string; evidence?: unknown }>;
  };
}

export function lines(count: number, prefix: string): string {
  return `${Array.from({ length: count }, (_, i) => `${prefix}${i}`).join('\n')}\n`;
}

export function scriptExists(rel: string): boolean {
  return existsSync(path.resolve(repoRoot(), rel));
}
