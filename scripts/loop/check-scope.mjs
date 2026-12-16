import { spawnSync } from 'node:child_process';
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

const UNLISTED_BYTE_CAP = 1_048_576;

function gitText(repo, args) {
  const res = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (res.status !== 0) return null;
  return String(res.stdout ?? '').trim();
}

function gitBuffer(repo, args) {
  const res = spawnSync('git', args, { cwd: repo, maxBuffer: 64 * 1024 * 1024 });
  if (res.error || res.status !== 0 || !Buffer.isBuffer(res.stdout)) return null;
  return res.stdout;
}

function nulParts(buf) {
  const parts = [];
  let start = 0;
  for (let index = 0; index <= buf.length; index += 1) {
    if (index === buf.length || buf[index] === 0) {
      if (index > start) parts.push(buf.subarray(start, index));
      start = index + 1;
    }
  }
  return parts;
}

function utf8Path(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function showPath(bytes) {
  const text = utf8Path(bytes);
  if (text != null) return text;
  let out = '';
  for (const byte of bytes) {
    if (byte >= 0x20 && byte < 0x7f && byte !== 0x5c) out += String.fromCharCode(byte);
    else out += `\\${byte.toString(8).padStart(3, '0')}`;
  }
  return out;
}

function headBlobs(repo, base) {
  const sha = resolveBase(repo, base);
  const raw = gitBuffer(repo, ['diff', '--raw', '--no-renames', '--abbrev=40', '-z', sha, 'HEAD']);
  if (raw == null) return null;
  const parts = nulParts(raw);
  const rows = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const meta = parts[index].toString('ascii');
    const pathBytes = parts[index + 1];
    if (!meta.startsWith(':')) {
      rows.push({ pathBytes, oid: '' });
      continue;
    }
    const fields = meta.slice(1).trim().split(/\s+/);
    const oid = fields[3] || '';
    const status = fields[4] || '';
    if (status.startsWith('D')) continue;
    rows.push({ pathBytes, oid });
  }
  return rows;
}

function blobByOid(repo, oid) {
  const res = spawnSync('git', ['cat-file', 'blob', oid], {
    cwd: repo,
    maxBuffer: UNLISTED_BYTE_CAP + 65_536,
  });
  if (res.error || res.status !== 0 || !Buffer.isBuffer(res.stdout)) return null;
  return res.stdout;
}

function binaryOutside(repo, base, ticket) {
  const rows = headBlobs(repo, base);
  if (rows == null) return ['(unreadable diff)'];
  const hits = [];
  for (const row of rows) {
    const pathText = utf8Path(row.pathBytes);
    if (pathText != null && listed(pathText, ticket)) continue;
    const label = showPath(row.pathBytes);
    // The object id comes from the raw diff, so a name that is not UTF-8 is
    // still read. A missing type, a missing size, or a blob this process
    // cannot read fails closed.
    if (!/^[0-9a-f]{40}$/i.test(row.oid)) {
      hits.push(label);
      continue;
    }
    const kind = gitText(repo, ['cat-file', '-t', row.oid]);
    if (kind == null) {
      hits.push(label);
      continue;
    }
    if (kind !== 'blob') continue;
    const sizeText = gitText(repo, ['cat-file', '-s', row.oid]);
    const size = sizeText == null ? null : Number(sizeText);
    if (!Number.isFinite(size)) {
      hits.push(label);
      continue;
    }
    if (size > UNLISTED_BYTE_CAP) {
      hits.push(label);
      continue;
    }
    const blob = blobByOid(repo, row.oid);
    if (blob == null || blob.includes(0)) hits.push(label);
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
