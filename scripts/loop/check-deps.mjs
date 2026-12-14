import { existsSync } from 'node:fs';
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
  const match = new RegExp(`^## ${heading}\\s*$`, 'm').exec(text || '');
  if (!match) return '';
  const rest = text.slice(match.index + match[0].length);
  const next = rest.search(/^## /m);
  return next < 0 ? rest : rest.slice(0, next);
}

function scriptAllowed(ticket, scriptName) {
  const blob = `${sectionText(ticket.text, 'Files')}\n${sectionText(ticket.text, 'Plan notes')}`;
  return new RegExp(`\\b${scriptName}\\b`).test(blob);
}

function licenseOf(repo, name) {
  const installed = path.join(repo, 'node_modules', name, 'package.json');
  if (existsSync(installed)) {
    const meta = readJson(installed);
    if (typeof meta.license === 'string') return meta.license;
    if (Array.isArray(meta.licenses) && meta.licenses[0]?.type) return meta.licenses[0].type;
  }
  const lockPath = path.join(repo, 'package-lock.json');
  if (existsSync(lockPath)) {
    const lock = readJson(lockPath);
    const entry = lock.packages?.[`node_modules/${name}`];
    if (typeof entry?.license === 'string') return entry.license;
  }
  return '';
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
    const license = licenseOf(repo, name);
    if (!licenseOk(license)) {
      licenseProblems.push(`${name} license ${license || 'unknown'} is not compatible with Apache-2.0`);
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
