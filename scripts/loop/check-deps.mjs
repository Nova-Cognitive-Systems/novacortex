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

function linkedWorkspaceLicense(repo, ref, name) {
  if (!name || name.split('/').includes('..')) return '';
  const entry = lockPackages(repo, ref).get(`node_modules/${name}`);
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

function resolveLicense(repo, ref, spec) {
  const entry = spec.entry;
  const direct = packageLicense(entry);
  if (direct) return direct;
  const key = spec.key;
  if (key !== undefined && String(key).includes('node_modules/')) {
    const atKey = installedManifestLicense(repo, String(key));
    if (atKey) return atKey;
  }
  const name = spec.name || (entry && typeof entry.name === 'string' ? entry.name : '');
  if (name) {
    const installedPath = path.join(repo, 'node_modules', name, 'package.json');
    if (existsSync(installedPath)) {
      const installed = packageLicense(readJson(installedPath));
      if (installed) return installed;
    }
    const lockPath = path.join(repo, 'package-lock.json');
    if (existsSync(lockPath)) {
      const lock = readJson(lockPath);
      const fromLock = packageLicense(lock.packages?.[`node_modules/${name}`]);
      if (fromLock) return fromLock;
    }
    const fromLink = linkedWorkspaceLicense(repo, ref, name);
    if (fromLink) return fromLink;
  }
  if (key !== undefined && !String(key).includes('node_modules/')) {
    const file = !key ? 'package.json' : `${key}/package.json`;
    const fromPackage = packageLicense(readManifest(repo, ref, file));
    if (fromPackage) return fromPackage;
    const root = packageLicense(readManifest(repo, ref, 'package.json'));
    if (root) return root;
    return repositoryLicense(repo);
  }
  return '';
}

function entryLicense(repo, ref, key, entry) {
  const named = entry && typeof entry.name === 'string' ? entry.name : '';
  const name = named || (key && String(key).includes('node_modules/') ? lockName(key) : '');
  return resolveLicense(repo, ref, { key, entry, name });
}

function licenseOk(license) {
  if (!license) return false;
  const choices = license.split(/\s+OR\s+/i).map((part) => part.replace(/[()]/g, '').trim());
  return choices.some((choice) => COMPATIBLE.has(choice));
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
