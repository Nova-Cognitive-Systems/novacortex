import { execFileSync } from 'node:child_process';

export function git(repoRoot, args, env = {}) {
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  }).trimEnd();
}

export function revParse(repoRoot, ref) {
  return git(repoRoot, ['rev-parse', ref]);
}

export function commitsInRange(repoRoot, baseRef, headRef) {
  const out = git(repoRoot, ['rev-list', '--reverse', `${baseRef}..${headRef}`]);
  return out ? out.split('\n').filter(Boolean) : [];
}

export function changedFiles(repoRoot, baseRef, headRef) {
  const out = git(repoRoot, ['diff', '--name-only', `${baseRef}...${headRef}`]);
  return out ? out.split('\n').filter(Boolean) : [];
}

export function diffNumstat(repoRoot, baseRef, headRef) {
  const out = git(repoRoot, ['diff', '--numstat', `${baseRef}...${headRef}`]);
  const lines = [];
  for (const line of out ? out.split('\n') : []) {
    if (!line.trim()) continue;
    const [add, del, file] = line.split('\t');
    if (file === undefined) continue;
    lines.push({
      file,
      added: add === '-' ? 0 : Number(add),
      deleted: del === '-' ? 0 : Number(del),
    });
  }
  return lines;
}