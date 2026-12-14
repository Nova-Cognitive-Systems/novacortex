import {
  diffNumstat,
  isProtected,
  loadTicket,
  makeResult,
  matchPath,
  repoFrom,
  resolveBase,
  runCli,
} from './lib.mjs';

function listed(file, ticket) {
  return ticket.scope.some((pattern) => matchPath(file, pattern))
    || ticket.files.some((pattern) => matchPath(file, pattern));
}

function excepted(file, ticket) {
  return ticket.exceptions.some((pattern) => matchPath(file, pattern));
}

export function runScope(args) {
  const started = Date.now();
  const repo = repoFrom(args);
  const base = resolveBase(repo, args.base);
  if (!args.ticket) throw new Error('--ticket is required');
  const ticket = loadTicket(repo, args.ticket, args.brief, base);
  const rows = diffNumstat(repo, base);
  const protectedHits = rows
    .map((row) => row.file)
    .filter((file) => isProtected(file) && !listed(file, ticket) && !excepted(file, ticket));
  if (protectedHits.length) {
    return makeResult(
      'scope',
      'fail',
      `protected path not allowed for ${args.ticket}: ${protectedHits.join(', ')}`,
      started,
    );
  }
  let outside = 0;
  let total = 0;
  const outsideFiles = [];
  for (const row of rows) {
    total += row.lines;
    if (!listed(row.file, ticket)) {
      outside += row.lines;
      outsideFiles.push(row.file);
    }
  }
  if (total > 0 && outside * 100 > total * 20) {
    const pct = Math.round((outside / total) * 100);
    return makeResult(
      'scope',
      'fail',
      `${outside} of ${total} changed lines (${pct}%) are outside the ticket files (>20): ${outsideFiles.join(', ')}`,
      started,
    );
  }
  return makeResult('scope', 'pass', `${total} changed lines, ${outside} outside the ticket files`, started);
}

runCli(import.meta.url, runScope);
