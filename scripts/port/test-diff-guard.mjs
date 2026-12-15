import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const CALLS = new Set(['expect', 'it', 'test']);
const SKIP_MODS = new Set(['skip', 'skipIf', 'todo', 'only']);
const DEFAULT_TIMEOUT_MS = 30_000;

function isIdentChar(ch) {
  return /[A-Za-z0-9_$]/.test(ch);
}

function skipString(source, start) {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    if (quote === '`' && source[i] === '$' && source[i + 1] === '{') {
      i += 2;
      let depth = 1;
      while (i < source.length && depth > 0) {
        if (source[i] === '{') depth += 1;
        else if (source[i] === '}') depth -= 1;
        i += 1;
      }
      continue;
    }
    if (source[i] === quote) return i + 1;
    i += 1;
  }
  return source.length;
}

function consumeGroup(source, openIndex) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const stack = [pairs[source[openIndex]]];
  let i = openIndex + 1;
  while (i < source.length && stack.length > 0) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(source, i);
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === stack[stack.length - 1]) stack.pop();
    i += 1;
  }
  return i;
}

function splitArgs(source, openIndex) {
  const args = [];
  let i = openIndex + 1;
  let start = i;
  let depth = 1;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(source, i);
      continue;
    }
    if (ch === '(' || ch === '{' || ch === '[') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ')' || ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) {
        args.push(source.slice(start, i));
        break;
      }
      i += 1;
      continue;
    }
    if (ch === ',' && depth === 1) {
      args.push(source.slice(start, i));
      start = i + 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  return args.filter((arg) => arg.trim().length > 0);
}

function endOfChain(source, openIndex) {
  let i = consumeGroup(source, openIndex);
  while (i < source.length) {
    let j = i;
    while (j < source.length && /\s/.test(source[j])) j += 1;
    if (source[j] !== '.') break;
    j += 1;
    while (j < source.length && /\s/.test(source[j])) j += 1;
    while (j < source.length && isIdentChar(source[j])) j += 1;
    while (j < source.length && /\s/.test(source[j])) j += 1;
    if (source[j] !== '(') break;
    i = consumeGroup(source, j);
  }
  return i;
}

function parseCall(source, index) {
  let i = index;
  const modifiers = [];
  while (i < source.length) {
    let j = i;
    while (j < source.length && /\s/.test(source[j])) j += 1;
    if (source[j] === '.') {
      j += 1;
      while (j < source.length && /\s/.test(source[j])) j += 1;
      const nameStart = j;
      while (j < source.length && isIdentChar(source[j])) j += 1;
      if (j === nameStart) return null;
      const mod = source.slice(nameStart, j);
      modifiers.push(mod);
      while (j < source.length && /\s/.test(source[j])) j += 1;
      if (source[j] === '(' && (mod === 'skip' || mod === 'todo' || mod === 'only')) {
        return {
          modifiers,
          args: splitArgs(source, j),
          chainEnd: endOfChain(source, j),
          chainStart: j,
        };
      }
      if (source[j] === '(') j = consumeGroup(source, j);
      i = j;
      continue;
    }
    if (source[j] === '(') {
      return {
        modifiers,
        args: splitArgs(source, j),
        chainEnd: endOfChain(source, j),
        chainStart: j,
      };
    }
    return null;
  }
  return null;
}

function previousIdent(source, dotIndex) {
  let i = dotIndex - 1;
  while (i >= 0 && /\s/.test(source[i])) i -= 1;
  if (i < 0 || !isIdentChar(source[i])) return '';
  const end = i + 1;
  while (i >= 0 && isIdentChar(source[i])) i -= 1;
  return source.slice(i + 1, end);
}

function regexEnd(text, start) {
  let i = start + 1;
  let inClass = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\n') return null;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']' && inClass) inClass = false;
    else if (ch === '/' && !inClass) {
      i += 1;
      while (i < text.length && /[a-z]/i.test(text[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return null;
}

function literalsIn(text) {
  const found = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === '/' && text[i + 1] !== '/' && text[i + 1] !== '*') {
      let prev = i - 1;
      while (prev >= 0 && /\s/.test(text[prev])) prev -= 1;
      const prevCh = prev >= 0 ? text[prev] : '';
      if (!/[A-Za-z0-9_$)\]]/.test(prevCh)) {
        const end = regexEnd(text, i);
        if (end != null) {
          found.push(text.slice(i, end));
          i = end;
          continue;
        }
      }
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = skipString(text, i);
      found.push(text.slice(i, end));
      i = end;
      continue;
    }
    if (/\d/.test(ch) && (i === 0 || !isIdentChar(text[i - 1]))) {
      let j = i + 1;
      while (j < text.length && /[\d.]/.test(text[j])) j += 1;
      found.push(text.slice(i, j));
      i = j;
      continue;
    }
    i += 1;
  }
  return found;
}

function timeoutNumbers(args) {
  const found = [];
  for (const arg of args) {
    const match = arg.match(/(?:^|[,{]\s*)(?:timeout|testTimeout|hookTimeout)\s*:\s*(\d+)/);
    if (match) found.push(Number(match[1]));
  }
  const last = args[args.length - 1];
  if (last && /^\d+$/.test(last.trim())) found.push(Number(last.trim()));
  return found;
}

export function analyze(source) {
  const counts = { expect: 0, it: 0, test: 0, skip: 0, skipIf: 0, todo: 0, only: 0 };
  const literals = [];
  const timeouts = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i = Math.min(source.length, i + 2);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(source, i);
      continue;
    }
    if (isIdentChar(ch) && (i === 0 || !isIdentChar(source[i - 1]))) {
      const start = i;
      let j = i + 1;
      while (j < source.length && isIdentChar(source[j])) j += 1;
      const name = source.slice(start, j);
      if (CALLS.has(name)) {
        const call = parseCall(source, j);
        if (call) {
          counts[name] += 1;
          for (const mod of call.modifiers) {
            if (SKIP_MODS.has(mod)) counts[mod] += 1;
          }
          if (name === 'expect') {
            literals.push(...literalsIn(source.slice(start, call.chainEnd)));
          }
          if (name === 'it' || name === 'test') timeouts.push(...timeoutNumbers(call.args));
        }
      }
      i = j;
      continue;
    }
    if (ch === '.' && isIdentChar(source[i + 1])) {
      let j = i + 1;
      while (j < source.length && isIdentChar(source[j])) j += 1;
      const name = source.slice(i + 1, j);
      if (SKIP_MODS.has(name) && !CALLS.has(previousIdent(source, i))) counts[name] += 1;
      i = j;
      continue;
    }
    i += 1;
  }
  return { counts, literals, timeouts };
}

export function compareSource(before, after, options = {}) {
  if (before == null && after == null) return [];
  if (before != null && after == null) return ['deleted test file'];
  if (before == null) return [];
  if (before === after) return [];
  const left = analyze(before);
  const right = analyze(after);
  const violations = [];
  for (const key of ['expect', 'it', 'test']) {
    if (right.counts[key] < left.counts[key]) violations.push(`${key}( count decreased`);
  }
  for (const key of ['skip', 'skipIf', 'todo', 'only']) {
    if (right.counts[key] > left.counts[key]) violations.push(`new .${key}`);
  }
  for (let index = 0; index < right.timeouts.length; index += 1) {
    const previous = left.timeouts[index] ?? DEFAULT_TIMEOUT_MS;
    if (right.timeouts[index] > previous) {
      violations.push(`timeout raised from ${previous} to ${right.timeouts[index]}`);
    }
  }
  if (!options.allowExpectedValueChange && JSON.stringify(left.literals) !== JSON.stringify(right.literals)) {
    violations.push('changed expected value');
  }
  return violations;
}

function gitShow(repo, ref, file) {
  const result = spawnSync('git', ['show', `${ref}:${file}`], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) return null;
  return result.stdout ?? '';
}

function readHead(repo, file) {
  const abs = path.resolve(repo, file);
  const relative = path.relative(repo, abs);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
  }
  if (!existsSync(abs)) return null;
  return readFileSync(abs, 'utf8');
}

export function assertRef(repo, ref) {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    cwd: repo,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`base ref not found: ${ref}`);
}

export function checkFiles(repo, base, files, allowExpected) {
  const violations = [];
  for (const file of files) {
    const relative = path.isAbsolute(file) ? path.relative(repo, file) : file;
    const inside = relative && !relative.startsWith('..') && !path.isAbsolute(relative);
    const before = inside ? gitShow(repo, base, relative.split(path.sep).join('/')) : null;
    const after = readHead(repo, inside ? relative : file);
    const found = compareSource(before, after, {
      allowExpectedValueChange: allowExpected?.has(inside ? relative.split(path.sep).join('/') : file),
    });
    for (const item of found) violations.push(`${inside ? relative.split(path.sep).join('/') : file}: ${item}`);
  }
  return violations;
}

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    let key = body;
    let value;
    if (eq !== -1) {
      key = body.slice(0, eq);
      value = body.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) value = true;
      else {
        value = next;
        i += 1;
      }
    }
    if (out[key] === undefined) out[key] = value;
    else if (Array.isArray(out[key])) out[key].push(value);
    else out[key] = [out[key], value];
  }
  return out;
}

function asList(value) {
  if (value == null || value === true) return [];
  return Array.isArray(value) ? value : [value];
}

export function guardMain(argv) {
  const args = parseArgs(argv);
  const repo = path.resolve(args.repo && args.repo !== true ? args.repo : process.cwd());
  const base = args.base && args.base !== true ? String(args.base) : 'origin/main';
  assertRef(repo, base);
  const files = asList(args.file);
  if (files.length === 0) throw new Error('--file is required');
  const violations = checkFiles(repo, base, files, new Set());
  if (violations.length === 0) return 0;
  for (const line of violations) process.stdout.write(`port-guard: ${line}\n`);
  return 30;
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isDirectRun()) {
  try {
    process.exit(guardMain(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`${err.stack || err.message || err}\n`);
    process.exit(20);
  }
}
