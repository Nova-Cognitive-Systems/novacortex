import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const BOT_NAME = 'Nova-DevBot';
export const BOT_EMAIL = '298337751+Nova-DevBot@users.noreply.github.com';

export const PROTECTED_PREFIXES = [
  'scripts/loop/',
  'loop/review/',
  '.github/workflows/',
  'tests/port/',
  'scripts/port/',
  'scripts/benchmark/baselines/',
];

export function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  return metaUrl === pathToFileURL(path.resolve(process.argv[1])).href;
}

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const eq = key.indexOf('=');
    if (eq !== -1) {
      out[key.slice(0, eq)] = key.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = 'true';
    else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

export function repoFrom(args) {
  return path.resolve(args.repo || process.cwd());
}

export function makeResult(name, status, evidence, started) {
  return {
    name,
    status,
    durationMs: Date.now() - started,
    evidence: clip(evidence),
  };
}

export function clip(value, max = 4000) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function runCli(metaUrl, fn) {
  if (!isDirectRun(metaUrl)) return;
  const args = parseArgs(process.argv.slice(2));
  Promise.resolve()
    .then(() => fn(args))
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`);
      const ok = result.status === 'pass' || result.status === 'na';
      process.exit(ok ? 0 : 1);
    })
    .catch((err) => {
      process.stderr.write(`${err.stack || err}\n`);
      process.exit(20);
    });
}

export function git(repo, args) {
  const res = spawnSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error((res.stderr || res.stdout || `git ${args.join(' ')} failed`).trim());
  }
  return (res.stdout ?? '').replace(/\n$/, '');
}

export function spawnCapture(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: opts.encoding === 'buffer' ? undefined : 'utf8',
    env: opts.env ?? process.env,
    timeout: opts.timeout ?? 600_000,
    maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024,
    input: opts.input,
  });
  return {
    code: res.status,
    signal: res.signal,
    stdout: typeof res.stdout === 'string' ? res.stdout : '',
    stderr: typeof res.stderr === 'string' ? res.stderr : (res.stderr?.toString() ?? ''),
    error: res.error,
  };
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function readPkg(repo) {
  const file = path.join(repo, 'package.json');
  if (!existsSync(file)) return {};
  return readJson(file);
}

export function unquote(value) {
  const text = String(value).trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    return text.slice(1, -1);
  }
  return text;
}

export function parseFrontMatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const data = {};
  let key = null;
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^\s+-\s+(.+)$/);
    if (item && key) {
      if (!Array.isArray(data[key])) data[key] = [];
      data[key].push(unquote(item[1]));
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9]+):\s*(.*)$/);
    if (!kv) continue;
    key = kv[1];
    const raw = kv[2].trim();
    if (raw === '' || raw === '|' || raw === '>') {
      data[key] = [];
      continue;
    }
    if (raw.startsWith('[')) {
      const body = raw.replace(/^\[/, '').replace(/\]$/, '');
      data[key] = body.split(',').map((part) => unquote(part)).filter(Boolean);
      key = null;
      continue;
    }
    if (raw === 'true' || raw === 'false') {
      data[key] = raw === 'true';
      key = null;
      continue;
    }
    data[key] = unquote(raw);
    key = null;
  }
  return data;
}

export function parseFilesSection(markdown) {
  const start = markdown.search(/^## Files\s*$/m);
  if (start < 0) return [];
  const rest = markdown.slice(start);
  const end = rest.slice(1).search(/\n## [^#]/);
  const block = end < 0 ? rest : rest.slice(0, end + 1);
  const paths = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line.startsWith('- ')) continue;
    const ticks = [...line.matchAll(/`([^`]+)`/g)].map((item) => item[1]).filter(isPathToken);
    let dir = '';
    for (const token of ticks) {
      if (token.includes('/')) {
        paths.push(token);
        dir = token.slice(0, token.lastIndexOf('/') + 1);
      } else if (dir) paths.push(`${dir}${token}`);
      else paths.push(token);
    }
  }
  return paths;
}

function isPathToken(token) {
  if (/\s/.test(token)) return false;
  if (token.includes('/')) return true;
  return /\.[A-Za-z0-9]+$/.test(token);
}

export function loadTicket(repo, ticket, briefPath, baseRef) {
  let file;
  let text;
  if (briefPath) {
    file = path.resolve(briefPath);
    if (!existsSync(file)) throw new Error(`ticket brief not found: ${file}`);
    text = readFileSync(file, 'utf8');
  } else if (baseRef) {
    file = `docs/loop/tickets/${ticket}.md`;
    try {
      text = git(repo, ['show', `${baseRef}:${file}`]);
    } catch {
      throw new Error(`ticket brief not found: ${file}`);
    }
  } else {
    file = path.join(repo, 'docs', 'loop', 'tickets', `${ticket}.md`);
    if (!existsSync(file)) throw new Error(`ticket brief not found: ${file}`);
    text = readFileSync(file, 'utf8');
  }
  const front = parseFrontMatter(text);
  return {
    file,
    text,
    front,
    scope: Array.isArray(front.scope) ? front.scope : [],
    exceptions: Array.isArray(front.protectedPathExceptions) ? front.protectedPathExceptions : [],
    files: parseFilesSection(text),
  };
}

export function matchPath(file, pattern) {
  let pat = String(pattern).replace(/\\/g, '/');
  if (pat.endsWith('/')) pat += '**';
  const body = pat.split('**').map((part) =>
    part.split('*').map((segment) => segment.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'),
  ).join('.*');
  return new RegExp(`^${body}$`).test(file);
}

export function isProtected(file) {
  return PROTECTED_PREFIXES.some((prefix) => file === prefix.slice(0, -1) || file.startsWith(prefix));
}

function refExists(repo, ref) {
  const res = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    cwd: repo,
    encoding: 'utf8',
  });
  return res.status === 0;
}

export function resolveBase(repo, base) {
  let ref = base && base !== 'true' ? base : '';
  if (!ref) {
    if (refExists(repo, 'origin/main')) ref = 'origin/main';
    else if (refExists(repo, 'main')) ref = 'main';
  }
  if (!ref) throw new Error('--base is required');
  return git(repo, ['merge-base', ref, 'HEAD']);
}

export function ticketFromBranch(repo) {
  let name = '';
  try {
    name = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  } catch {
    return '';
  }
  const match = name.match(/^loop\/(P[0-9]+\.[0-9]+|K\.[0-9]+)-/);
  return match ? match[1] : '';
}

function gitPieces(repo, args) {
  const text = git(repo, ['-c', 'core.quotePath=false', ...args]);
  return text.split('\0').filter((part) => part.length > 0);
}

export function diffNumstat(repo, base) {
  const sha = resolveBase(repo, base);
  const parts = gitPieces(repo, ['diff', '--numstat', '--no-renames', '-z', sha, 'HEAD']);
  const rows = [];
  for (const part of parts) {
    const tab1 = part.indexOf('\t');
    const tab2 = part.indexOf('\t', tab1 + 1);
    if (tab1 < 0 || tab2 < 0) continue;
    const added = part.slice(0, tab1);
    const deleted = part.slice(tab1 + 1, tab2);
    const file = part.slice(tab2 + 1);
    const lines = (added === '-' ? 1 : Number(added)) + (deleted === '-' ? 1 : Number(deleted));
    rows.push({ file, lines });
  }
  return rows;
}

export function diffNames(repo, base) {
  const sha = resolveBase(repo, base);
  return gitPieces(repo, ['diff', '--name-only', '--no-renames', '-z', sha, 'HEAD']);
}

function diffPath(raw) {
  let text = raw.trim();
  if (text.startsWith('"') && text.endsWith('"')) {
    text = text.slice(1, -1).replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(Number.parseInt(oct, 8)));
  }
  if (text.startsWith('b/')) return text.slice(2);
  return null;
}

export function addedLines(repo, base) {
  const sha = resolveBase(repo, base);
  const res = spawnSync('git', [
    '-c', 'core.quotePath=false',
    'diff', '-U0', '--no-color', '--no-renames', sha, 'HEAD', '--', '.', ':(exclude)node_modules',
  ], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error((res.stderr || 'git diff failed').trim());
  const rows = [];
  let file = null;
  let inHunk = false;
  let lineNo = 0;
  for (const line of (res.stdout ?? '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      file = null;
      continue;
    }
    if (!inHunk && line.startsWith('+++ ')) {
      file = diffPath(line.slice(4));
      continue;
    }
    if (line.startsWith('@@')) {
      inHunk = true;
      const hunk = line.match(/\+(\d+)/);
      lineNo = hunk ? Number(hunk[1]) : 1;
      continue;
    }
    if (inHunk && file && line.startsWith('+')) {
      rows.push({ file, line: lineNo, text: line.slice(1) });
      lineNo += 1;
    }
  }
  return rows;
}

function workspacePackages(root) {
  let pkg = {};
  try {
    pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return [];
  }
  const patterns = Array.isArray(pkg.workspaces)
    ? pkg.workspaces
    : (pkg.workspaces?.packages ?? []);
  const found = [];
  for (const pattern of patterns) {
    if (!String(pattern).endsWith('/*')) continue;
    const base = String(pattern).slice(0, -2);
    const abs = path.join(root, base);
    if (!existsSync(abs)) continue;
    for (const name of readdirSync(abs)) {
      const dir = path.join(base, name);
      const manifestPath = path.join(root, dir, 'package.json');
      if (!existsSync(manifestPath)) continue;
      try {
        const meta = JSON.parse(readFileSync(manifestPath, 'utf8'));
        if (typeof meta.name === 'string' && meta.name) found.push({ name: meta.name, dir });
      } catch {
        /* skip a manifest that does not parse */
      }
    }
  }
  return found;
}

function removeLink(target) {
  if (!existsSync(target) && !lstatSync(target).isSymbolicLink()) return;
  if (lstatSync(target).isSymbolicLink()) unlinkSync(target);
  else rmSync(target, { recursive: true, force: true });
}

function linkNodeModules(repo, dest) {
  const packages = workspacePackages(dest);
  const src = path.join(repo, 'node_modules');
  const dst = path.join(dest, 'node_modules');
  if (packages.length === 0) {
    if (existsSync(src) && !existsSync(dst)) symlinkSync(src, dst, 'dir');
    return;
  }
  if (!existsSync(src)) return;
  if (existsSync(dst) && lstatSync(dst).isSymbolicLink()) unlinkSync(dst);
  if (!existsSync(dst)) mkdirSync(dst);
  const scopes = new Set(
    packages.map((item) => item.name.split('/')[0]).filter((name) => name.startsWith('@')),
  );
  const direct = new Set(packages.map((item) => item.name).filter((name) => !name.includes('/')));
  for (const entry of readdirSync(src)) {
    if (scopes.has(entry) || direct.has(entry)) continue;
    const link = path.join(dst, entry);
    if (!existsSync(link)) symlinkSync(path.join(src, entry), link);
  }
  for (const scope of scopes) {
    const scopeSrc = path.join(src, scope);
    const scopeDst = path.join(dst, scope);
    mkdirSync(scopeDst, { recursive: true });
    if (!existsSync(scopeSrc)) continue;
    for (const entry of readdirSync(scopeSrc)) {
      const link = path.join(scopeDst, entry);
      if (!existsSync(link)) symlinkSync(path.join(scopeSrc, entry), link);
    }
  }
  for (const item of packages) {
    const link = path.join(dst, ...item.name.split('/'));
    mkdirSync(path.dirname(link), { recursive: true });
    if (existsSync(link) || lstatSync(link, { throwIfNoEntry: false })) removeLink(link);
    symlinkSync(path.join(dest, item.dir), link);
  }
}

function unlinkTree(dir) {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch {
    return;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    unlinkSync(dir);
    return;
  }
  for (const entry of readdirSync(dir)) unlinkTree(path.join(dir, entry));
  rmdirSync(dir);
}

// npm installs from npm-shrinkwrap.json when it exists, and from package-lock.json otherwise.
function installedLock(root) {
  for (const name of ['npm-shrinkwrap.json', 'package-lock.json']) {
    try {
      return readFileSync(path.join(root, name));
    } catch {
      /* try the next lockfile */
    }
  }
  return null;
}

// The node_modules of the checkout fit a tree only when both install from the
// same lockfile. A tree without a lockfile has nothing to install from.
function needsOwnInstall(repo, dest) {
  const own = installedLock(dest);
  if (!own) return false;
  const shared = installedLock(repo);
  return !shared || !own.equals(shared);
}

function installDeps(dest, sha) {
  const run = spawnCapture('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dest });
  if (run.code !== 0) {
    const output = `${run.stderr || ''}\n${run.stdout || ''}`.trim().slice(-2000);
    throw new Error(`npm ci failed in the tree of ${sha}: ${output}`);
  }
}

// options.ownDeps: when the tree's lockfile differs from the checkout's, install
// the tree's own dependencies instead of linking the checkout's node_modules.
// npm ci empties node_modules first, so the tree must not be linked before it.
export function withTree(repo, sha, fn, options = {}) {
  const parent = mkdtempSync(path.join(tmpdir(), 'loop-tree-'));
  const dest = path.join(parent, 'wt');
  git(repo, ['worktree', 'add', '--detach', dest, sha]);
  try {
    if (options.ownDeps && needsOwnInstall(repo, dest)) installDeps(dest, sha);
    else linkNodeModules(repo, dest);
    return fn(dest);
  } finally {
    unlinkTree(path.join(dest, 'node_modules'));
    spawnSync('git', ['worktree', 'remove', '--force', dest], { cwd: repo });
    rmSync(parent, { recursive: true, force: true });
  }
}

export function headSha(repo) {
  return git(repo, ['rev-parse', 'HEAD']);
}
