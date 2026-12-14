import { BOT_EMAIL, BOT_NAME, git, makeResult, repoFrom, runCli } from './lib.mjs';

const TRAILER = /^co-authored-by:/im;

export function runAuthorship(args) {
  const started = Date.now();
  const repo = repoFrom(args);
  const base = args.base;
  if (!base) throw new Error('--base is required');
  const raw = git(repo, ['log', `--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B%x1e`, `${base}..HEAD`]);
  const records = raw.split('\x1e').map((row) => row.trim()).filter(Boolean);
  const problems = [];
  for (const record of records) {
    const [sha, authorName, authorEmail, committerName, committerEmail, ...bodyParts] = record.split('\x1f');
    const body = bodyParts.join('\x1f');
    const short = (sha || '').slice(0, 12);
    if (authorName !== BOT_NAME || authorEmail !== BOT_EMAIL) {
      problems.push(`${short} author ${authorName} <${authorEmail}>`);
    }
    if (committerName !== BOT_NAME || committerEmail !== BOT_EMAIL) {
      problems.push(`${short} committer ${committerName} <${committerEmail}>`);
    }
    if (TRAILER.test(body)) problems.push(`${short} contains a Co-authored-by line`);
  }
  if (problems.length) {
    return makeResult('authorship', 'fail', problems.join('; '), started);
  }
  return makeResult('authorship', 'pass', `${records.length} commit(s) use ${BOT_NAME} <${BOT_EMAIL}>`, started);
}

runCli(import.meta.url, runAuthorship);
