import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { git, loadTicket, makeResult, readJson, repoFrom, resolveBase, runCli, spawnCapture, withTree } from './lib.mjs';

const COMPATIBLE = new Set([
  'MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD',
  'Unlicense', 'CC0-1.0', 'BlueOak-1.0.0', 'Python-2.0', 'Zlib', 'MIT-0',
]);

const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall'];

function depMap(pkg) {
  const out = new Map();
  for (const field of DEP_FIELDS) {
    for (const [name, version] of Object.entries(pkg?.[field] ?? {})) {
      out.set(`${field}:${name}`, String(version));
    }
  }
  return out;
}

function manifests(repo, ref) {
  let listed = '';
  try {
    listed = git(repo, ['ls-tree', '-r', '--name-only', ref]);
  } catch {
    return [];
  }
  return listed.split('\n').filter((file) =>
    (file === 'package.json' || file.endsWith('/package.json')) && !file.includes('node_modules/'));
}

function readManifest(repo, ref, file) {
  try {
    return JSON.parse(git(repo, ['show', `${ref}:${file}`]));
  } catch {
    return {};
  }
}

function combinedDeps(repo, ref) {
  const out = new Map();
  for (const file of manifests(repo, ref)) {
    for (const [key, version] of depMap(readManifest(repo, ref, file))) {
      out.set(`${file}:${key}`, version);
    }
  }
  return out;
}

function sectionText(text, heading) {
  const match = new RegExp(`^## ${heading}\\b[^\\n]*$`, 'm').exec(text || '');
  if (!match) return '';
  const rest = text.slice(match.index + match[0].length);
  const next = rest.search(/^## /m);
  return next < 0 ? rest : rest.slice(0, next);
}

function scriptAllowed(ticket, scriptName) {
  const blob = `${sectionText(ticket.text, 'Files')}\n${sectionText(ticket.text, 'Plan notes')}`;
  return new RegExp(`\\b${scriptName}\\b`).test(blob);
}

function resolvedManifestFile(resolved) {
  if (typeof resolved !== 'string') return '';
  let rel = resolved.trim().replace(/\\/g, '/');
  if (rel.startsWith('./')) rel = rel.slice(2);
  if (!rel || rel.startsWith('/') || rel.includes('://')) return '';
  if (rel.split('/').includes('..')) return '';
  rel = rel.replace(/\/+$/, '');
  if (!rel) return '';
  if (rel === 'package.json' || rel.endsWith('/package.json')) return rel;
  return `${rel}/package.json`;
}

function trackedManifest(repo, ref, file) {
  try {
    const parsed = JSON.parse(git(repo, ['show', `${ref}:${file}`]));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function licenseFromLinkEntry(repo, ref, entry) {
  if (!entry || entry.link !== true) return '';
  const file = resolvedManifestFile(entry.resolved);
  if (!file) return '';
  const meta = trackedManifest(repo, ref, file);
  if (!meta) return '';
  const own = packageLicense(meta);
  if (own) return own;
  const root = packageLicense(readManifest(repo, ref, 'package.json'));
  if (root) return root;
  return repositoryLicense(repo);
}

function installedManifestLicense(repo, dirRel) {
  const file = path.join(repo, dirRel, 'package.json');
  if (!existsSync(file)) return '';
  try {
    return packageLicense(readJson(file));
  } catch {
    return '';
  }
}

function lockPackages(repo, ref) {
  let text = '';
  try {
    text = git(repo, ['show', `${ref}:package-lock.json`]);
  } catch {
    return new Map();
  }
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    return new Map();
  }
  const out = new Map();
  for (const [key, entry] of Object.entries(json.packages ?? {})) {
    if (!key || !entry || typeof entry !== 'object') continue;
    out.set(key, entry);
  }
  return out;
}

function lockName(key) {
  const marker = 'node_modules/';
  const at = key.lastIndexOf(marker);
  return at >= 0 ? key.slice(at + marker.length) : key;
}

function packageLicense(meta) {
  if (!meta || typeof meta !== 'object') return '';
  if (typeof meta.license === 'string' && meta.license) return meta.license;
  if (Array.isArray(meta.licenses) && typeof meta.licenses[0]?.type === 'string') return meta.licenses[0].type;
  return '';
}

function repositoryLicense(repo) {
  const file = path.join(repo, 'LICENSE');
  if (!existsSync(file)) return '';
  const text = readFileSync(file, 'utf8').slice(0, 600);
  if (/Apache License/i.test(text) && /Version 2\.0/.test(text)) return 'Apache-2.0';
  if (/Permission is hereby granted, free of charge/i.test(text)) return 'MIT';
  if (/BSD 3-Clause/i.test(text)) return 'BSD-3-Clause';
  if (/BSD 2-Clause/i.test(text)) return 'BSD-2-Clause';
  if (/ISC License/i.test(text)) return 'ISC';
  return '';
}

function sameLicenseText(left, right) {
  return left.replace(/\s+/g, ' ').trim() === right.replace(/\s+/g, ' ').trim();
}

function declaredLicense(lockLicense, installedLicense) {
  if (installedLicense && lockLicense && !sameLicenseText(lockLicense, installedLicense)) {
    if (!licenseOk(installedLicense)) return installedLicense;
    if (!licenseOk(lockLicense)) return lockLicense;
    return '';
  }
  if (installedLicense) return installedLicense;
  return lockLicense || '';
}

function licenseAtLockKey(repo, ref, key, entry) {
  const chosen = declaredLicense(packageLicense(entry), installedManifestLicense(repo, key));
  if (chosen) return chosen;
  return licenseFromLinkEntry(repo, ref, entry);
}

function resolveNamedPackage(repo, ref, name) {
  if (!name || name.split('/').includes('..')) return '';
  return licenseAtLockKey(repo, ref, `node_modules/${name}`, lockPackages(repo, ref).get(`node_modules/${name}`));
}

function resolveLicense(repo, ref, spec) {
  const entry = spec.entry;
  const keyText = spec.key === undefined ? undefined : String(spec.key);
  if (keyText !== undefined && keyText.includes('node_modules/')) {
    return licenseAtLockKey(repo, ref, keyText, entry);
  }
  const direct = packageLicense(entry);
  if (direct) return direct;
  if (keyText !== undefined) {
    const file = !keyText ? 'package.json' : `${keyText}/package.json`;
    const fromPackage = packageLicense(readManifest(repo, ref, file));
    if (fromPackage) return fromPackage;
    const root = packageLicense(readManifest(repo, ref, 'package.json'));
    if (root) return root;
    return repositoryLicense(repo);
  }
  const name = typeof spec.name === 'string' ? spec.name : '';
  if (name) return resolveNamedPackage(repo, ref, name);
  return '';
}

function entryLicense(repo, ref, key, entry) {
  return resolveLicense(repo, ref, { key, entry });
}

function splitTopLevel(expression, operator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  const upper = expression.toUpperCase();
  const token = operator.toUpperCase();
  for (let i = 0; i < expression.length; i += 1) {
    const ch = expression[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (depth === 0 && isLicenseWordAt(upper, i, token)) {
      parts.push(expression.slice(start, i));
      i += token.length - 1;
      start = i + 1;
    }
  }
  parts.push(expression.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

function isLicenseWordAt(upper, index, token) {
  if (upper.slice(index, index + token.length) !== token) return false;
  const before = index === 0 ? ' ' : upper[index - 1];
  const after = index + token.length >= upper.length ? ' ' : upper[index + token.length];
  return !/[A-Z0-9]/.test(before) && !/[A-Z0-9]/.test(after);
}

function wrapsFully(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth < 0) return false;
      if (depth === 0 && i !== text.length - 1) return false;
    }
  }
  return depth === 0;
}

function stripWrappingParens(value) {
  let text = value.trim();
  while (text.startsWith('(') && text.endsWith(')') && wrapsFully(text)) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

function licenseAtomOk(expression) {
  const text = stripWrappingParens(expression);
  if (!text) return false;
  if (splitTopLevel(text, 'AND').length > 1 || splitTopLevel(text, 'OR').length > 1) return licenseOk(text);
  if (/\bWITH\b/i.test(text)) return false;
  return COMPATIBLE.has(text);
}

function licenseOk(license) {
  if (typeof license !== 'string') return false;
  const text = license.trim();
  if (!text) return false;
  const andParts = splitTopLevel(text, 'AND');
  if (andParts.length === 0) return false;
  return andParts.every((part) => {
    const choices = splitTopLevel(stripWrappingParens(part), 'OR');
    return choices.length > 0 && choices.some((choice) => licenseAtomOk(choice));
  });
}

function k15Merged(repo) {
  return !existsSync(path.join(repo, 'packages', 'api', 'package.json'));
}

export function runDeps(args) {
  const started = Date.now();
  const repo = repoFrom(args);
  const base = resolveBase(repo, args.base);
  const headDeps = combinedDeps(repo, 'HEAD');
  const baseDeps = combinedDeps(repo, base);
  const added = [];
  for (const [key, version] of headDeps) {
    if (baseDeps.get(key) !== version) added.push(key);
  }
  const ticket = args.ticket ? loadTicket(repo, args.ticket, args.brief, base) : { text: '', files: [] };
  for (const file of manifests(repo, 'HEAD')) {
    const headPkg = readManifest(repo, 'HEAD', file);
    const basePkg = readManifest(repo, base, file);
    for (const scriptName of INSTALL_SCRIPTS) {
      const headScript = headPkg.scripts?.[scriptName];
      const baseScript = basePkg.scripts?.[scriptName];
      if (headScript && headScript !== baseScript && !scriptAllowed(ticket, scriptName)) {
        return makeResult('deps', 'fail', `new ${scriptName} script is not listed in the ticket`, started);
      }
    }
  }
  const licenseProblems = [];
  for (const key of added) {
    const name = key.slice(key.lastIndexOf(':') + 1);
    const license = resolveLicense(repo, 'HEAD', { name });
    if (!licenseOk(license)) {
      licenseProblems.push(`${name} license ${license || 'unknown'} is not compatible with Apache-2.0`);
    }
  }
  const headLock = lockPackages(repo, 'HEAD');
  const baseLock = lockPackages(repo, base);
  for (const [key, entry] of headLock) {
    if (entry.link === true) continue;
    const prev = baseLock.get(key);
    if (prev && JSON.stringify(prev) === JSON.stringify(entry)) continue;
    const name = lockName(key);
    const license = entryLicense(repo, 'HEAD', key, entry);
    if (!licenseOk(license)) {
      licenseProblems.push(`${name} license ${license || 'unknown'} is not compatible with Apache-2.0`);
    }
    if (entry.hasInstallScript === true && prev?.hasInstallScript !== true) {
      const allowed = INSTALL_SCRIPTS.some((scriptName) => scriptAllowed(ticket, scriptName));
      if (!allowed) licenseProblems.push(`${name} adds an install script`);
    }
  }
  if (licenseProblems.length) {
    return makeResult('deps', 'fail', licenseProblems.join('; '), started);
  }
  const lockChanged = git(repo, ['diff', '--name-only', base, 'HEAD', '--', 'package-lock.json']).length > 0;
  if (added.length === 0 && !lockChanged) {
    return makeResult('deps', 'pass', 'no dependency changes', started);
  }
  const headAudit = readAudit(repo);
  const baseAudit = withTree(repo, base, (tree) => readAudit(tree));
  if (headAudit.network || baseAudit.network) return makeResult('deps', 'na', 'no network', started);
  const headHigh = highSet(headAudit.report);
  const baseHigh = highSet(baseAudit.report);
  const flagged = [];
  for (const [name, severity] of headHigh) {
    const carried = baseHigh.get(name) === severity;
    if (k15Merged(repo) || !carried) flagged.push(`${name} ${severity}`);
  }
  if (flagged.length) return makeResult('deps', 'fail', `audit: ${flagged.join('; ')}`, started);
  return makeResult('deps', 'pass', 'dependency changes licensed; audit added no high or critical advisory', started);
}

function highSet(report) {
  const out = new Map();
  for (const [name, info] of Object.entries(report?.vulnerabilities ?? {})) {
    const severity = info?.severity;
    if (severity === 'high' || severity === 'critical') out.set(name, severity);
  }
  return out;
}

function readAudit(cwd) {
  const audit = spawnCapture('npm', ['audit', '--omit=dev', '--package-lock-only', '--json'], {
    cwd,
    timeout: 120_000,
  });
  if (!audit.stdout) return { network: true, report: {} };
  try {
    const report = JSON.parse(audit.stdout);
    if (!report || typeof report !== 'object' || report.error || !Object.hasOwn(report, 'vulnerabilities')) {
      return { network: true, report: report && typeof report === 'object' ? report : {} };
    }
    return { report };
  } catch {
    return { network: true, report: {} };
  }
}

runCli(import.meta.url, runDeps);
