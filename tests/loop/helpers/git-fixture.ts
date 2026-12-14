import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const BOT_NAME = 'Nova-DevBot';
const BOT_EMAIL = '298337751+Nova-DevBot@users.noreply.github.com';

export function createTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loop-git-'));
  execGit(dir, ['init', '-b', 'main']);
  execGit(dir, ['config', 'user.name', BOT_NAME]);
  execGit(dir, ['config', 'user.email', BOT_EMAIL]);
  return dir;
}

export function execGit(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  }).trim();
}

export function commitAll(
  cwd: string,
  message: string,
  opts?: { author?: string; committer?: string; allowEmpty?: boolean },
): string {
  if (!opts?.allowEmpty) {
    execGit(cwd, ['add', '-A']);
  }
  const env: NodeJS.ProcessEnv = {};
  if (opts?.author) {
    env.GIT_AUTHOR_NAME = opts.author;
    env.GIT_AUTHOR_EMAIL = opts.author.includes('@') ? opts.author : `${opts.author}@example.com`;
    if (opts.author.includes('<')) {
      const m = opts.author.match(/^(.+)\s+<([^>]+)>$/);
      if (m) {
        env.GIT_AUTHOR_NAME = m[1];
        env.GIT_AUTHOR_EMAIL = m[2];
      }
    }
  }
  if (opts?.committer) {
    const m = opts.committer.match(/^(.+)\s+<([^>]+)>$/);
    if (m) {
      env.GIT_COMMITTER_NAME = m[1];
      env.GIT_COMMITTER_EMAIL = m[2];
    }
  }
  const args = opts?.allowEmpty ? ['commit', '--allow-empty', '-m', message] : ['commit', '-m', message];
  execGit(cwd, args, env);
  return execGit(cwd, ['rev-parse', 'HEAD']);
}

export function writeAndCommit(cwd: string, relPath: string, content: string, message: string): string {
  const full = join(cwd, relPath);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
  return commitAll(cwd, message);
}

export { BOT_NAME, BOT_EMAIL };