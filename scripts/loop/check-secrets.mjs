import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { addedLines, makeResult, repoFrom, runCli } from './lib.mjs';

const PATTERNS = [
  { id: 'github-pat', re: /ghp_[A-Za-z0-9]{36}/ },
  { id: 'github-fine', re: /github_pat_[A-Za-z0-9_]{20,}/ },
  { id: 'github-oauth', re: /gho_[A-Za-z0-9]{36}/ },
  { id: 'github-server', re: /ghs_[A-Za-z0-9]{36}/ },
  { id: 'aws-access', re: /AKIA[0-9A-Z]{16}/ },
  { id: 'openai', re: /(?:^|[^A-Za-z0-9_])sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/ },
  { id: 'google-api', re: /AIza[0-9A-Za-z\-_]{35}/ },
  { id: 'jwt', re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { id: 'private-key', re: /-----BEGIN (?:RSA |OPENSSH |EC |ENCRYPTED )?PRIVATE KEY-----/ },
  { id: 'slack', re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { id: 'npm-token', re: /npm_[A-Za-z0-9]{36}/ },
  { id: 'nc-token', re: /nc_(?:pat|agt|boot)_[A-Za-z0-9_-]{16,}/ },
  { id: 'bearer', re: /Bearer [A-Za-z0-9\-._~+/]{20,}/ },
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
  const hits = [];
  for (const row of addedLines(repo, args.base)) {
    if (row.file === 'node_modules' || row.file.startsWith('node_modules/')) continue;
    for (const pattern of PATTERNS) {
      if (pattern.re.test(row.text)) hits.push({ file: row.file, line: row.line, rule: pattern.id });
    }
  }
  const artifactDir = args.artifacts ? path.resolve(args.artifacts) : path.join(repo, 'loop-artifacts');
  if (existsSync(artifactDir)) walk(artifactDir, hits, artifactDir);
  for (const name of ['loop-ci-report.json', 'loop-log.jsonl']) {
    const file = path.join(repo, name);
    if (!existsSync(file)) continue;
    scanText(name, readFileSync(file, 'utf8'), hits);
  }
  if (hits.length) {
    const evidence = hits.map((hit) => `${hit.file}:${hit.line} rule ${hit.rule}`).join('; ');
    return makeResult('secrets', 'fail', evidence, started);
  }
  return makeResult('secrets', 'pass', 'no token pattern in the diff', started);
}

runCli(import.meta.url, runSecrets);
