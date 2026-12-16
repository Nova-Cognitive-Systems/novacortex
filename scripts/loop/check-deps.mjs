import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
  if (scriptName === 'install') return /`install`|"install"|'install'|\binstall\s*:/.test(blob);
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

function readInstalledState(repo, dirRel) {
  const file = path.join(repo, dirRel, 'package.json');
  if (!existsSync(file)) return { present: false, license: '' };
  try {
    return { present: true, license: packageLicense(readJson(file)) };
  } catch {
    return { present: true, license: '' };
  }
}

function readTrackedState(repo, ref, file) {
  let text = '';
  try {
    text = git(repo, ['show', `${ref}:${file}`]);
  } catch {
    return { present: false, license: '' };
  }
  try {
    const parsed = JSON.parse(text);
    return { present: true, license: packageLicense(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return { present: true, license: '' };
  }
}

function readLockText(repo, ref, name) {
  try {
    return git(repo, ['show', `${ref}:${name}`]);
  } catch {
    return null;
  }
}

function parseLockDocument(name, text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { problem: `${name} is not valid JSON`, packages: new Map() };
  }
  const version = json.lockfileVersion;
  const hasPackages = Boolean(json.packages) && typeof json.packages === 'object' && !Array.isArray(json.packages);
  const hasLegacyDeps = Boolean(json.dependencies) && typeof json.dependencies === 'object' && !Array.isArray(json.dependencies);
  if (typeof version === 'number' && version < 2 && !hasPackages) {
    return { problem: `${name} has no packages map`, packages: new Map() };
  }
  if (typeof version === 'number' && version < 2) {
    return { problem: `${name} lockfileVersion ${version} is below 2`, packages: new Map() };
  }
  if (!hasPackages && (hasLegacyDeps || (typeof version === 'number' && version >= 2))) {
    return { problem: `${name} has no packages map`, packages: new Map() };
  }
  if (!hasPackages) return { problem: '', packages: new Map() };
  const packages = new Map();
  for (const [key, entry] of Object.entries(json.packages)) {
    if (!key || !entry || typeof entry !== 'object') continue;
    packages.set(key, entry);
  }
  return { problem: '', packages };
}

function lockDocuments(repo, ref) {
  return [
    ['npm-shrinkwrap.json', readLockText(repo, ref, 'npm-shrinkwrap.json')],
    ['package-lock.json', readLockText(repo, ref, 'package-lock.json')],
  ];
}

function strictLock(repo, ref) {
  const docs = lockDocuments(repo, ref);
  for (const [name, text] of docs) {
    if (text == null) continue;
    const parsed = parseLockDocument(name, text);
    if (parsed.problem) return parsed;
  }
  const shrink = docs[0][1];
  const lock = docs[1][1];
  if (shrink != null) return parseLockDocument('npm-shrinkwrap.json', shrink);
  if (lock != null) return parseLockDocument('package-lock.json', lock);
  return { problem: '', packages: new Map() };
}

function lockPackages(repo, ref) {
  const docs = lockDocuments(repo, ref);
  const shrink = docs[0][1];
  const lock = docs[1][1];
  const chosen = shrink != null ? shrink : lock;
  const name = shrink != null ? 'npm-shrinkwrap.json' : 'package-lock.json';
  if (chosen == null) return new Map();
  return parseLockDocument(name, chosen).packages;
}

function lockName(key) {
  const marker = 'node_modules/';
  const at = key.lastIndexOf(marker);
  return at >= 0 ? key.slice(at + marker.length) : key;
}

function packageLicense(meta) {
  if (!meta || typeof meta !== 'object') return '';
  if (typeof meta.license === 'string' && meta.license.trim()) return meta.license.trim();
  if (meta.license && typeof meta.license === 'object' && typeof meta.license.type === 'string' && meta.license.type.trim()) {
    return meta.license.type.trim();
  }
  if (Array.isArray(meta.licenses) && typeof meta.licenses[0]?.type === 'string' && meta.licenses[0].type.trim()) {
    return meta.licenses[0].type.trim();
  }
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
  const lockLicense = packageLicense(entry);
  const manifest = readInstalledState(repo, key);
  if (manifest.present && manifest.license) return declaredLicense(lockLicense, manifest.license);
  if (manifest.present && !manifest.license) {
    if (lockLicense) return '';
    return licenseFromLinkEntry(repo, ref, entry);
  }
  if (lockLicense) return lockLicense;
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
  if (keyText !== undefined) {
    const file = !keyText ? 'package.json' : `${keyText}/package.json`;
    const manifest = readTrackedState(repo, ref, file);
    const lockLicense = packageLicense(entry);
    const fallback = () => {
      if (file !== 'package.json') {
        const root = packageLicense(readManifest(repo, ref, 'package.json'));
        if (root) return root;
      }
      return repositoryLicense(repo);
    };
    if (manifest.present && manifest.license) return declaredLicense(lockLicense, manifest.license);
    if (manifest.present && !manifest.license) {
      if (lockLicense) return '';
      return fallback();
    }
    if (lockLicense) return lockLicense;
    return fallback();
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
  return parts;
}

function parensBalanced(text) {
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function hasEmptyOperand(parts) {
  return parts.some((part) => part.trim().length === 0);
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
  if (!text || !parensBalanced(text)) return false;
  if (splitTopLevel(text, 'AND').length > 1 || splitTopLevel(text, 'OR').length > 1) return licenseOk(text);
  if (/\bWITH\b/i.test(text)) return false;
  return COMPATIBLE.has(text);
}

function andAllOk(expression) {
  const text = stripWrappingParens(expression);
  if (!text || !parensBalanced(text)) return false;
  const parts = splitTopLevel(text, 'AND');
  if (hasEmptyOperand(parts)) return false;
  if (parts.length > 1) return parts.every((part) => licenseAtomOk(part));
  return licenseAtomOk(text);
}

function licenseOk(license) {
  if (typeof license !== 'string') return false;
  const text = license.trim();
  if (!text || !parensBalanced(text)) return false;
  const stripped = stripWrappingParens(text);
  if (!stripped || !parensBalanced(stripped)) return false;
  const parts = splitTopLevel(stripped, 'OR');
  if (hasEmptyOperand(parts)) return false;
  if (parts.length > 1) return parts.some((part) => andAllOk(part));
  return andAllOk(stripped);
}

function k15Merged(repo) {
  return !existsSync(path.join(repo, 'packages', 'api', 'package.json'));
}

const LICENSE_FILE = /^(?:LICENSE|LICENCE|COPYING)(?:\.[A-Za-z0-9]+)?$/;

function licenseFromText(text) {
  const head = String(text || '').slice(0, 8000);
  if (/business source license/i.test(head) || /\bBUSL-1\.1\b/.test(head)) return 'BUSL-1.1';
  if (/gnu affero general public license/i.test(head) || /\bAGPL-\d/.test(head)) return 'AGPL-3.0-only';
  if (/gnu lesser general public license/i.test(head) || /\bLGPL-\d/.test(head)) return 'LGPL-3.0-only';
  if (/server side public license/i.test(head) || /\bSSPL-/.test(head)) return 'SSPL-1.0';
  if (/gnu general public license/i.test(head) || /\bGPL-\d/.test(head)) return 'GPL-3.0-only';
  if (/Apache License/i.test(head) && /Version 2\.0/.test(head)) return 'Apache-2.0';
  if (/Permission is hereby granted, free of charge/i.test(head)) return 'MIT';
  if (/BSD 3-Clause/i.test(head)) return 'BSD-3-Clause';
  if (/BSD 2-Clause/i.test(head)) return 'BSD-2-Clause';
  if (/ISC License/i.test(head)) return 'ISC';
  return '';
}

function shippedLicense(repo, key) {
  if (!String(key).includes('node_modules/')) return '';
  const dir = path.join(repo, key);
  if (!existsSync(dir)) return '';
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return '';
  }
  let compatible = '';
  for (const name of names.filter((item) => LICENSE_FILE.test(item)).sort()) {
    let text = '';
    try {
      text = readFileSync(path.join(dir, name), 'utf8');
    } catch {
      continue;
    }
    const found = licenseFromText(text);
    if (!found) continue;
    if (!licenseOk(found)) return found;
    if (!compatible) compatible = found;
  }
  return compatible;
}

function registryResolved(resolved) {
  if (typeof resolved !== 'string' || !resolved) return true;
  try {
    const url = new URL(resolved);
    return url.protocol === 'https:' && url.hostname === 'registry.npmjs.org';
  } catch {
    return false;
  }
}

function noteLicense(problems, name, license, shipped) {
  if (shipped && !licenseOk(shipped)) {
    problems.push(`${name} license file ${shipped} is not compatible with Apache-2.0`);
  } else if (shipped && license && licenseOk(license) && !sameLicenseText(license, shipped)) {
    problems.push(`${name} license file ${shipped} disagrees with ${license}`);
  }
  if (!licenseOk(license)) {
    problems.push(`${name} license ${license || 'unknown'} is not compatible with Apache-2.0`);
  }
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
  const headLockState = strictLock(repo, 'HEAD');
  if (headLockState.problem) return makeResult('deps', 'fail', headLockState.problem, started);
  const licenseProblems = [];
  for (const key of added) {
    const name = key.slice(key.lastIndexOf(':') + 1);
    const license = resolveLicense(repo, 'HEAD', { name });
    noteLicense(licenseProblems, name, license, shippedLicense(repo, `node_modules/${name}`));
  }
  const headLock = headLockState.packages;
  const baseLock = lockPackages(repo, base);
  for (const [key, entry] of headLock) {
    if (entry.link === true) continue;
    const prev = baseLock.get(key);
    if (prev && JSON.stringify(prev) === JSON.stringify(entry)) continue;
    const name = lockName(key);
    const license = entryLicense(repo, 'HEAD', key, entry);
    noteLicense(licenseProblems, name, license, shippedLicense(repo, key));
    if (typeof entry.resolved === 'string' && entry.resolved && !registryResolved(entry.resolved)) {
      licenseProblems.push(`${name} resolved host is not the npm registry`);
    }
    if (
      prev
      && entry.version
      && prev.version === entry.version
      && typeof prev.integrity === 'string'
      && typeof entry.integrity === 'string'
      && prev.integrity !== entry.integrity
    ) {
      licenseProblems.push(`${name} integrity changed without a version change`);
    }
    if (entry.hasInstallScript === true && prev?.hasInstallScript !== true) {
      const allowed = INSTALL_SCRIPTS.some((scriptName) => scriptAllowed(ticket, scriptName));
      if (!allowed) licenseProblems.push(`${name} adds an install script`);
    }
  }
  if (licenseProblems.length) {
    return makeResult('deps', 'fail', licenseProblems.join('; '), started);
  }
  const lockChanged = git(repo, ['diff', '--name-only', base, 'HEAD', '--', 'package-lock.json', 'npm-shrinkwrap.json']).length > 0;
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
