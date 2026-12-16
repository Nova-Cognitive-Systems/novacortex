import { BOT_EMAIL, BOT_NAME, git, makeResult, repoFrom, resolveBase, runCli } from './lib.mjs';

const TRAILER = /(?:^|[\u0000-\u0020])co-authored-by\s*:/im;

export function runAuthorship(args) {
  const started = Date.now();
  const repo = repoFrom(args);
  const base = resolveBase(repo, args.base);
  const shas = git(repo, ['rev-list', '--reverse', `${base}..HEAD`]).split('\n').filter(Boolean);
  const count = Number(git(repo, ['rev-list', '--count', `${base}..HEAD`]));
  if (shas.length !== count) {
    return makeResult('authorship', 'fail', `commit count ${shas.length} does not match rev-list ${count}`, started);
  }
  const problems = [];
  for (const sha of shas) {
    const meta = git(repo, ['log', '-1', '--format=%an%x00%ae%x00%cn%x00%ce', sha]);
    const [authorName, authorEmail, committerName, committerEmail] = meta.split('\0');
    const body = git(repo, ['log', '-1', '--format=%B', sha]);
    const short = sha.slice(0, 12);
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
  return makeResult('authorship', 'pass', `${shas.length} commit(s) use ${BOT_NAME} <${BOT_EMAIL}>`, started);
}

runCli(import.meta.url, runAuthorship);
