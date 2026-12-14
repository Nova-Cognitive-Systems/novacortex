import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { addedLines, makeResult, repoFrom, runCli } from './lib.mjs';

const PATTERNS = [
  { id: 'github-pat', re: /ghp_[A-Za-z0-9]{36}/ },
  { id: 'github-fine', re: /github_pat_[A-Za-z0-9_]{20,}/ },
  { id: 'aws-access', re: /AKIA[0-9A-Z]{16}/ },
  { id: 'openai', re: /sk-(?:proj-)?[A-Za-z0-9]{20,}/ },
  { id: 'private-key', re: /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/ },
  { id: 'slack', re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { id: 'npm-token', re: /npm_[A-Za-z0-9]{36}/ },
];

function scanText(file, text, hits) {
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const pattern of PATTERNS) {
      if (pattern.re.test(line)) hits.push({ file, line: index + 1, rule: pattern.id });
    }
  });
}

function walk(dir, hits, root) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const abs = path.join(dir, entry);
    const rel = path.relative(root, abs);
    const info = statSync(abs);
    if (info.isDirectory()) walk(abs, hits, root);
    else if (info.size < 1_000_000) scanText(rel, readFileSync(abs, 'utf8'), hits);
  }
}

export function runSecrets(args) {
  const started = Date.now();
  const repo = repoFrom(args);
  const base = args.base;
  if (!base) throw new Error('--base is required');
  const hits = [];
  for (const row of addedLines(repo, base)) {
    if (row.file.includes('node_modules/')) continue;
    for (const pattern of PATTERNS) {
      if (pattern.re.test(row.text)) hits.push({ file: row.file, line: row.line, rule: pattern.id });
    }
  }
  if (args.artifacts) walk(path.resolve(args.artifacts), hits, path.resolve(args.artifacts));
  if (hits.length) {
    const evidence = hits.map((hit) => `${hit.file}:${hit.line} rule ${hit.rule}`).join('; ');
    return makeResult('secrets', 'fail', evidence, started);
  }
  return makeResult('secrets', 'pass', 'no token pattern in the diff', started);
}

runCli(import.meta.url, runSecrets);
