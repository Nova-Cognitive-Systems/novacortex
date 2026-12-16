import {
  diffNumstat,
  git,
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

function binaryOutside(repo, base, ticket) {
  const sha = resolveBase(repo, base);
  const parts = git(repo, [
    '-c', 'core.quotePath=false',
    'diff', '--numstat', '--no-renames', '-z', sha, 'HEAD',
  ]).split('\0').filter((part) => part.length > 0);
  const hits = [];
  for (const part of parts) {
    const tab1 = part.indexOf('\t');
    const tab2 = part.indexOf('\t', tab1 + 1);
    if (tab1 < 0 || tab2 < 0) continue;
    const added = part.slice(0, tab1);
    const deleted = part.slice(tab1 + 1, tab2);
    const file = part.slice(tab2 + 1);
    if (added === '-' && deleted === '-' && !listed(file, ticket)) hits.push(file);
  }
  return hits;
}

function fileStatuses(manifest) {
  const map = new Map();
  for (const mod of manifest?.modules ?? []) {
    const moduleId = typeof mod?.id === 'string' ? mod.id : '';
    for (const entry of mod?.files ?? []) {
      if (!entry || typeof entry.file !== 'string') continue;
      const owner = typeof entry.module === 'string' && entry.module ? entry.module : moduleId;
      map.set(entry.file, { status: entry.status ?? '', module: owner });
    }
  }
  return map;
}

function readManifestAt(repo, ref) {
  try {
    return JSON.parse(git(repo, ['show', `${ref}:tests/port/manifest.json`]));
  } catch {
    return null;
  }
}

function foreignManifest(repo, base, ticket, rows) {
  if (!rows.some((row) => row.file === 'tests/port/manifest.json')) return '';
  const before = readManifestAt(repo, resolveBase(repo, base));
  if (!before) return '';
  let afterText = '';
  try {
    afterText = git(repo, ['show', 'HEAD:tests/port/manifest.json']);
  } catch {
    return '';
  }
  let after;
  try {
    after = JSON.parse(afterText);
  } catch {
    return 'tests/port/manifest.json is not valid JSON';
  }
  const left = fileStatuses(before);
  const right = fileStatuses(after);
  const problems = [];
  for (const file of new Set([...left.keys(), ...right.keys()])) {
    const prev = left.get(file);
    const next = right.get(file);
    if ((prev?.status ?? null) === (next?.status ?? null)) continue;
    const owners = [prev?.module, next?.module].filter(Boolean);
    if (owners.length > 0 && owners.every((id) => id === ticket)) continue;
    problems.push(next?.module || prev?.module || file);
  }
  if (!problems.length) return '';
  return `manifest status of another module changed: ${[...new Set(problems)].join(', ')}`;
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
  const binaries = binaryOutside(repo, base, ticket);
  if (binaries.length) {
    return makeResult('scope', 'fail', `binary file outside the ticket files: ${binaries.join(', ')}`, started);
  }
  const manifestProblem = foreignManifest(repo, base, args.ticket, rows);
  if (manifestProblem) return makeResult('scope', 'fail', manifestProblem, started);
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
