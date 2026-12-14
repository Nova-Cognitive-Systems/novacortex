#!/usr/bin/env node
import { commitsInRange, git } from './lib/git.mjs';

const BOT_NAME = 'Nova-DevBot';
const BOT_EMAIL = '298337751+Nova-DevBot@users.noreply.github.com';

export function runAuthorshipCheck({ repoRoot, baseRef, headRef }) {
  const start = Date.now();
  const commits = commitsInRange(repoRoot, baseRef, headRef);
  if (commits.length === 0) {
    return { status: 'pass', durationMs: Date.now() - start, evidence: 'no commits in range' };
  }
  const problems = [];
  for (const sha of commits) {
    const logLine = git(repoRoot, ['log', '-1', '--format=%an%n%ae%n%cn%n%ce%n%B', sha]);
    const parts = logLine.split('\n');
    const [an, ae, cn, ce, ...bodyLines] = parts;
    const body = bodyLines.join('\n');
    if (an !== BOT_NAME || ae !== BOT_EMAIL || cn !== BOT_NAME || ce !== BOT_EMAIL) {
      problems.push(`${sha.slice(0, 7)}: foreign identity ${an} <${ae}> | ${cn} <${ce}>`);
    }
    if (/^co-authored-by:/im.test(body)) {
      problems.push(`${sha.slice(0, 7)}: Co-authored-by trailer in commit message`);
    }
  }
  if (problems.length) {
    return {
      status: 'fail',
      durationMs: Date.now() - start,
      evidence: problems.join('; '),
    };
  }
  return { status: 'pass', durationMs: Date.now() - start, evidence: `${commits.length} commit(s) OK` };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(runAuthorshipCheck({ repoRoot: process.cwd(), baseRef: 'main', headRef: 'HEAD' }), null, 2));
}