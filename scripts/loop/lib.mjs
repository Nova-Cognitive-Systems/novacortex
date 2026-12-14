import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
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

export function loadTicket(repo, ticket, briefPath) {
  const file = briefPath
    ? path.resolve(briefPath)
    : path.join(repo, 'docs', 'loop', 'tickets', `${ticket}.md`);
  if (!existsSync(file)) {
    throw new Error(`ticket brief not found: ${file}`);
  }
  const text = readFileSync(file, 'utf8');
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

export function diffNumstat(repo, base) {
  const text = git(repo, ['diff', '--numstat', base, 'HEAD']);
  if (!text) return [];
  return text.split('\n').filter(Boolean).map((line) => {
    const [added, deleted, ...rest] = line.split('\t');
    return {
      file: rest.join('\t'),
      lines: (added === '-' ? 1 : Number(added)) + (deleted === '-' ? 1 : Number(deleted)),
    };
  });
}

export function diffNames(repo, base) {
  const text = git(repo, ['diff', '--name-only', base, 'HEAD']);
  return text ? text.split('\n').filter(Boolean) : [];
}

export function addedLines(repo, base) {
  const res = spawnSync('git', ['diff', '-U0', '--no-color', base, 'HEAD', '--', '.', ':(exclude)node_modules'], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error((res.stderr || 'git diff failed').trim());
  const rows = [];
  let file = null;
  let lineNo = 0;
  for (const line of (res.stdout ?? '').split('\n')) {
    if (line.startsWith('+++ b/')) {
      file = line.slice(6);
      continue;
    }
    if (line.startsWith('@@')) {
      const hunk = line.match(/\+(\d+)/);
      lineNo = hunk ? Number(hunk[1]) : 1;
      continue;
    }
    if (file && line.startsWith('+') && !line.startsWith('+++')) {
      rows.push({ file, line: lineNo, text: line.slice(1) });
      lineNo += 1;
    }
  }
  return rows;
}

export function withTree(repo, sha, fn) {
  const parent = mkdtempSync(path.join(tmpdir(), 'loop-tree-'));
  const dest = path.join(parent, 'wt');
  git(repo, ['worktree', 'add', '--detach', dest, sha]);
  try {
    const nodeModules = path.join(repo, 'node_modules');
    if (existsSync(nodeModules) && !existsSync(path.join(dest, 'node_modules'))) {
      symlinkSync(nodeModules, path.join(dest, 'node_modules'), 'dir');
    }
    for (const rel of ['packages/core/dist', 'packages/sdk-js/dist']) {
      const src = path.join(repo, rel);
      const dst = path.join(dest, rel);
      if (existsSync(src) && !existsSync(dst)) {
        mkdirSync(path.dirname(dst), { recursive: true });
        symlinkSync(src, dst, 'dir');
      }
    }
    return fn(dest);
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', dest], { cwd: repo });
    rmSync(parent, { recursive: true, force: true });
  }
}

export function headSha(repo) {
  return git(repo, ['rev-parse', 'HEAD']);
}
