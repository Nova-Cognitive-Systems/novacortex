import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { createTempRepo, writeAndCommit, execGit, BOT_NAME, BOT_EMAIL } from './helpers/git-fixture.js';
import { runAuthorshipCheck } from '../../scripts/loop/check-authorship.mjs';

describe('authorship check', () => {
  it('passes for Nova-DevBot author and committer on all commits', () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    const branch = 'feature';
    execGit(repo, ['checkout', '-b', branch]);
    writeAndCommit(repo, 'a.txt', 'a\n', 'work');
    const base = 'main';
    const head = branch;
    const result = runAuthorshipCheck({ repoRoot: repo, baseRef: base, headRef: head });
    expect(result.status).toBe('pass');
  });

  it('fails when a commit has a foreign author email', () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    execGit(repo, ['checkout', '-b', 'feature']);
    writeFileForeignAuthor(repo);
    const result = runAuthorshipCheck({ repoRoot: repo, baseRef: 'main', headRef: 'feature' });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/foreign|author|email/i);
  });

  it('fails when the commit message contains Co-authored-by', () => {
    const repo = createTempRepo();
    writeAndCommit(repo, 'README.md', 'base\n', 'init');
    execGit(repo, ['checkout', '-b', 'feature']);
    writeFileSync(join(repo, 'b.txt'), 'b\n');
    execGit(repo, ['add', 'b.txt']);
    execGit(repo, [
      'commit',
      '-m',
      'work\n\nCo-authored-by: Other Person <other@example.com>',
    ]);
    const result = runAuthorshipCheck({ repoRoot: repo, baseRef: 'main', headRef: 'feature' });
    expect(result.status).toBe('fail');
    expect(result.evidence).toMatch(/Co-authored-by/i);
  });
});

function writeFileForeignAuthor(repo: string) {
  writeFileSync(join(repo, 'c.txt'), 'c\n');
  execGit(repo, ['add', 'c.txt']);
  execGit(repo, ['commit', '-m', 'foreign'], {
    GIT_AUTHOR_NAME: 'Evil',
    GIT_AUTHOR_EMAIL: 'evil@example.com',
    GIT_COMMITTER_NAME: BOT_NAME,
    GIT_COMMITTER_EMAIL: BOT_EMAIL,
  });
}