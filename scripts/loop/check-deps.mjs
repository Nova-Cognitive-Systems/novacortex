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

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseLockDocument(name, text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { problem: `${name} is not valid JSON`, packages: new Map() };
  }
  if (!isPlainObject(json)) {
    return { problem: `${name} is not valid JSON`, packages: new Map() };
  }
  const version = json.lockfileVersion;
  const hasPackages = isPlainObject(json.packages);
  const hasLegacyDeps = isPlainObject(json.dependencies);
  if (Object.hasOwn(json, 'packages') && !hasPackages) {
    return { problem: `${name} has no packages map`, packages: new Map() };
  }
  if (!hasPackages && Object.hasOwn(json, 'dependencies') && !hasLegacyDeps) {
    return { problem: `${name} dependencies field is not an object`, packages: new Map() };
  }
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

function collectLocks(repo, ref, strict) {
  const locks = [];
  for (const [name, text] of lockDocuments(repo, ref)) {
    if (text == null) continue;
    const parsed = parseLockDocument(name, text);
    if (parsed.problem) {
      if (strict) return { problem: parsed.problem, locks: [] };
      continue;
    }
    locks.push({ name, packages: parsed.packages });
  }
  return { problem: '', locks };
}

function lockPackages(repo, ref) {
  const merged = new Map();
  for (const lock of collectLocks(repo, ref, false).locks) {
    for (const [key, entry] of lock.packages) {
      if (!merged.has(key)) merged.set(key, entry);
    }
  }
  return merged;
}

function lockName(key) {
  const marker = 'node_modules/';
  const text = String(key);
  const at = text.lastIndexOf(marker);
  return at >= 0 ? text.slice(at + marker.length) : text;
}

function lockKeyEscapes(key) {
  const text = String(key).replace(/\\/g, '/');
  if (text.startsWith('/') || /^[A-Za-z]:/.test(text)) return true;
  return text.split('/').some((part) => part === '..');
}

function normalizeLockKey(key) {
  const text = String(key).replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = [];
  for (const part of text.split('/')) {
    if (part === '' || part === '.') continue;
    parts.push(part);
  }
  return parts.join('/');
}

function declaredValues(meta) {
  const values = [];
  if (!meta || typeof meta !== 'object') return values;
  if (typeof meta.license === 'string') {
    if (meta.license.trim()) values.push(meta.license.trim());
  } else if (meta.license && typeof meta.license === 'object' && typeof meta.license.type === 'string' && meta.license.type.trim()) {
    values.push(meta.license.type.trim());
  }
  if (Array.isArray(meta.licenses)) {
    for (const item of meta.licenses) {
      if (item && typeof item.type === 'string' && item.type.trim()) values.push(item.type.trim());
    }
  }
  return values;
}

function packageLicense(meta) {
  const values = declaredValues(meta);
  for (const value of values) {
    if (!licenseOk(value)) return value;
  }
  return values[0] || '';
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
  if (entry?.link === true) {
    const fromTarget = licenseFromLinkEntry(repo, ref, entry);
    if (fromTarget && !licenseOk(fromTarget)) return fromTarget;
    if (lockLicense && !licenseOk(lockLicense)) return lockLicense;
    if (fromTarget) return fromTarget;
    return lockLicense || '';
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

function skipSpace(text, index) {
  let i = index;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  return i;
}

function readLicenseWord(text, index) {
  const start = skipSpace(text, index);
  let i = start;
  while (i < text.length && /[A-Za-z0-9.+-]/.test(text[i])) i += 1;
  if (i === start) return null;
  return { word: text.slice(start, i), index: i };
}

function parsePrimary(text, index) {
  const start = skipSpace(text, index);
  if (start >= text.length) return null;
  if (text[start] === '(') {
    const inner = parseOr(text, start + 1);
    if (!inner) return null;
    const close = skipSpace(text, inner.index);
    if (text[close] !== ')') return null;
    return { compatible: inner.compatible, index: close + 1 };
  }
  const word = readLicenseWord(text, start);
  if (!word) return null;
  const upper = word.word.toUpperCase();
  if (upper === 'AND' || upper === 'OR' || upper === 'WITH') return null;
  const next = readLicenseWord(text, word.index);
  if (next && next.word.toUpperCase() === 'WITH') return null;
  return { compatible: COMPATIBLE.has(word.word), index: word.index };
}

function parseAnd(text, index) {
  const first = parsePrimary(text, index);
  if (!first) return null;
  let compatible = first.compatible;
  let cursor = first.index;
  while (true) {
    const word = readLicenseWord(text, cursor);
    if (!word || word.word.toUpperCase() !== 'AND') break;
    const next = parsePrimary(text, word.index);
    if (!next) return null;
    compatible = compatible && next.compatible;
    cursor = next.index;
  }
  return { compatible, index: cursor };
}

function parseOr(text, index) {
  const first = parseAnd(text, index);
  if (!first) return null;
  let compatible = first.compatible;
  let cursor = first.index;
  while (true) {
    const word = readLicenseWord(text, cursor);
    if (!word || word.word.toUpperCase() !== 'OR') break;
    const next = parseAnd(text, word.index);
    if (!next) return null;
    compatible = compatible || next.compatible;
    cursor = next.index;
  }
  return { compatible, index: cursor };
}

function licenseOk(license) {
  if (typeof license !== 'string') return false;
  const text = license.trim();
  if (!text) return false;
  const parsed = parseOr(text, 0);
  if (!parsed || skipSpace(text, parsed.index) !== text.length) return false;
  return parsed.compatible;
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

function marksInstallScript(entry) {
  if (!entry || typeof entry !== 'object' || !Object.hasOwn(entry, 'hasInstallScript')) return false;
  return entry.hasInstallScript !== false;
}

function baseMarksInstallScript(entry) {
  if (!entry || typeof entry !== 'object' || !Object.hasOwn(entry, 'hasInstallScript')) return false;
  return Boolean(entry.hasInstallScript);
}

function canonicalVersion(version) {
  if (typeof version !== 'string') return '';
  return version.trim().replace(/^v(?=\d)/i, '');
}

function isNpmrc(file) {
  return file === '.npmrc' || file.endsWith('/.npmrc');
}

// The one tracked .npmrc this check accepts (K.20, approved by the maintainer):
// the file at the root of the repository, a regular file, whose only setting
// keeps the install script of onnxruntime-node from downloading GPU libraries.
// Comment lines and empty lines do not count. Every other line, every other
// value and every other place is still reported.
const NPMRC_ALLOWED_FILE = '.npmrc';
const NPMRC_ALLOWED_SETTING = 'onnxruntime-node-install-cuda=skip';

function npmrcAllowed(repo, file) {
  if (file !== NPMRC_ALLOWED_FILE) return false;
  let entry = '';
  let text = '';
  try {
    entry = git(repo, ['ls-tree', 'HEAD', '--', file]);
    text = git(repo, ['show', `HEAD:${file}`]);
  } catch {
    return false;
  }
  if (!/^100644 blob [0-9a-f]+\t\.npmrc$/.test(entry.trim())) return false;
  const settings = text.split(/\r\n|\n|\r/).filter((line) => !/^[ \t]*(?:[#;].*)?$/.test(line));
  return settings.length === 1 && settings[0] === NPMRC_ALLOWED_SETTING;
}

// Packages whose install script is accepted by name (K.20, approved by the
// maintainer). The lock entry has to be that package from the npm registry:
// an alias that installs another package under the name is not accepted.
const INSTALL_SCRIPT_PACKAGES = new Set(['onnxruntime-node']);

function installScriptAllowed(key, entry) {
  const name = lockName(key);
  if (!INSTALL_SCRIPT_PACKAGES.has(name)) return false;
  if (Object.hasOwn(entry, 'name') && entry.name !== name) return false;
  if (typeof entry.resolved !== 'string') return false;
  return entry.resolved.startsWith(`https://registry.npmjs.org/${name}/-/${name}-`);
}

function changedNpmrc(repo, base) {
  const sha = resolveBase(repo, base);
  const parts = git(repo, ['diff', '--name-status', '--no-renames', '-z', sha, 'HEAD']).split('\0');
  const hits = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const status = parts[index];
    const file = parts[index + 1];
    if (!status || !file || status.startsWith('D')) continue;
    if (isNpmrc(file)) hits.push(file);
  }
  return hits;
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

function carriedLicenses(locks) {
  const out = new Map();
  for (const lock of locks) {
    for (const [rawKey, entry] of lock.packages) {
      if (lockKeyEscapes(rawKey)) continue;
      const license = packageLicense(entry);
      if (!license) continue;
      const name = lockName(normalizeLockKey(rawKey));
      if (!out.has(name)) out.set(name, new Set());
      out.get(name).add(license);
    }
  }
  return out;
}

// A package the base lockfile already holds under exactly this license is not
// a new license. A new package name, or a license string that differs from the
// one on the base, is still judged.
function isCarried(carried, name, license) {
  return Boolean(license) && Boolean(carried.get(name)?.has(license));
}

function noteLicense(problems, name, license, shipped, carried = false) {
  if (shipped && !licenseOk(shipped)) {
    problems.push(`${name} license file ${shipped} is not compatible with Apache-2.0`);
  } else if (shipped && license && licenseOk(license) && !sameLicenseText(license, shipped)) {
    problems.push(`${name} license file ${shipped} disagrees with ${license}`);
  }
  if (!licenseOk(license) && !carried) {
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
  const headLocks = collectLocks(repo, 'HEAD', true);
  if (headLocks.problem) return makeResult('deps', 'fail', headLocks.problem, started);
  const baseLocks = collectLocks(repo, base, false).locks;
  const carried = carriedLicenses(baseLocks);
  const licenseProblems = [];
  const accepted = new Set();
  for (const key of added) {
    const name = key.slice(key.lastIndexOf(':') + 1);
    const license = resolveLicense(repo, 'HEAD', { name });
    noteLicense(licenseProblems, name, license, shippedLicense(repo, `node_modules/${name}`), isCarried(carried, name, license));
  }
  const baseByName = new Map(baseLocks.map((lock) => [lock.name, lock.packages]));
  for (const lock of headLocks.locks) {
    const baseLock = baseByName.get(lock.name) ?? new Map();
    for (const [rawKey, entry] of lock.packages) {
      if (lockKeyEscapes(rawKey)) {
        licenseProblems.push(`${lockName(rawKey)} lock key leaves the repository`);
        continue;
      }
      const key = normalizeLockKey(rawKey);
      const prev = baseLock.get(rawKey) ?? baseLock.get(key);
      if (prev && JSON.stringify(prev) === JSON.stringify(entry)) continue;
      const name = lockName(key);
      const license = entryLicense(repo, 'HEAD', key, entry);
      noteLicense(licenseProblems, name, license, shippedLicense(repo, key), isCarried(carried, name, license));
      if (Object.hasOwn(entry, 'resolved') && typeof entry.resolved !== 'string') {
        licenseProblems.push(`${name} resolved value is not a string`);
      }
      if (entry.link === true) continue;
      if (marksInstallScript(entry) && !baseMarksInstallScript(prev)) {
        const byName = installScriptAllowed(key, entry);
        const allowed = byName || INSTALL_SCRIPTS.some((scriptName) => scriptAllowed(ticket, scriptName));
        if (byName) accepted.add(`install script of ${name}`);
        if (!allowed) licenseProblems.push(`${name} adds an install script`);
      }
      if (!key.includes('node_modules/')) continue;
      const hadIntegrity = Boolean(prev && typeof prev.integrity === 'string' && prev.integrity);
      const resolved = typeof entry.resolved === 'string' ? entry.resolved : '';
      const integrityValue = typeof entry.integrity === 'string' ? entry.integrity : '';
      if ((resolved || hadIntegrity) && !integrityValue) {
        licenseProblems.push(`${name} integrity is missing`);
      }
      if (resolved && !registryResolved(resolved)) {
        licenseProblems.push(`${name} resolved host is not the npm registry`);
      }
      const prevIntegrity = typeof prev?.integrity === 'string' ? prev.integrity : '';
      if (prev && prevIntegrity && integrityValue && prevIntegrity !== integrityValue) {
        const nextVersion = canonicalVersion(entry.version);
        if (!nextVersion || canonicalVersion(prev.version) === nextVersion) {
          licenseProblems.push(`${name} integrity changed without a version change`);
        }
      }
    }
  }
  for (const file of changedNpmrc(repo, base)) {
    if (npmrcAllowed(repo, file)) {
      accepted.add(`${file} with ${NPMRC_ALLOWED_SETTING}`);
      continue;
    }
    licenseProblems.push(`tracked .npmrc was added or changed: ${file}`);
  }
  if (licenseProblems.length) {
    return makeResult('deps', 'fail', licenseProblems.join('; '), started);
  }
  const exceptions = accepted.size ? `; accepted exception: ${[...accepted].join(', ')}` : '';
  const lockChanged = git(repo, ['diff', '--name-only', base, 'HEAD', '--', 'package-lock.json', 'npm-shrinkwrap.json']).length > 0;
  if (added.length === 0 && !lockChanged) {
    return makeResult('deps', 'pass', `no dependency changes${exceptions}`, started);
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
  return makeResult('deps', 'pass', `dependency changes licensed; audit added no high or critical advisory${exceptions}`, started);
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
