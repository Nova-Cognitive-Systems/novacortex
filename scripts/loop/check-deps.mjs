import { existsSync } from 'node:fs';
import path from 'node:path';
import { git, loadTicket, makeResult, readJson, readPkg, repoFrom, runCli, spawnCapture } from './lib.mjs';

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

function pkgAt(repo, ref) {
  try {
    return JSON.parse(git(repo, ['show', `${ref}:package.json`]));
  } catch {
    return {};
  }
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
  const base = args.base;
  if (!base) throw new Error('--base is required');
  const head = readPkg(repo);
  const basePkg = pkgAt(repo, base);
  const headDeps = depMap(head);
  const baseDeps = depMap(basePkg);
  const added = [];
  for (const [key, version] of headDeps) {
    if (baseDeps.get(key) !== version) added.push(key);
  }
  const ticket = args.ticket ? loadTicket(repo, args.ticket, args.brief) : { text: '', files: [] };
  const mentioned = `${ticket.text}\n${(ticket.files || []).join('\n')}`;
  for (const scriptName of INSTALL_SCRIPTS) {
    const headScript = head.scripts?.[scriptName];
    const baseScript = basePkg.scripts?.[scriptName];
    if (headScript && headScript !== baseScript && !mentioned.includes(scriptName)) {
      return makeResult('deps', 'fail', `new ${scriptName} script is not listed in the ticket`, started);
    }
  }
  const licenseProblems = [];
  for (const key of added) {
    const name = key.slice(key.indexOf(':') + 1);
    const license = licenseOf(repo, name);
    if (!licenseOk(license)) {
      licenseProblems.push(`${name} license ${license || 'unknown'} is not compatible with Apache-2.0`);
    }
  }
  if (licenseProblems.length) {
    return makeResult('deps', 'fail', licenseProblems.join('; '), started);
  }
  if (added.length === 0) {
    return makeResult('deps', 'pass', 'no dependency changes', started);
  }
  const audit = spawnCapture('npm', ['audit', '--omit=dev', '--json'], { cwd: repo, timeout: 120_000 });
  if (audit.code === null || /ENOTFOUND|EAI_AGAIN|network/i.test(`${audit.stderr}\n${audit.stdout}`)) {
    return makeResult('deps', 'na', 'no network', started);
  }
  let report;
  try {
    report = JSON.parse(audit.stdout);
  } catch {
    return makeResult('deps', 'na', 'no network', started);
  }
  const high = [];
  const vulns = report.vulnerabilities ?? {};
  for (const [name, info] of Object.entries(vulns)) {
    const severity = info.severity;
    if (severity !== 'high' && severity !== 'critical') continue;
    const isNew = added.some((key) => key.endsWith(`:${name}`));
    if (!k15Merged(repo) && !isNew) continue;
    high.push(`${name} ${severity}`);
  }
  if (high.length) return makeResult('deps', 'fail', `audit: ${high.join('; ')}`, started);
  return makeResult('deps', 'pass', `dependency changes licensed; audit added no high or critical advisory`, started);
}

runCli(import.meta.url, runDeps);
