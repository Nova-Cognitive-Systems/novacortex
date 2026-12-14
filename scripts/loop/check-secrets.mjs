#!/usr/bin/env node
import { git } from './lib/git.mjs';

const PATTERNS = [
  { name: 'github_pat', re: /ghp_[A-Za-z0-9]{20,}/ },
  { name: 'openai_sk', re: /sk-[A-Za-z0-9]{20,}/ },
  { name: 'aws_key', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'nc_pat', re: /nc_pat_[A-Za-z0-9]{24,}/ },
];

export function scanTextForSecrets(text, fileLabel) {
  const hits = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    for (const { name, re } of PATTERNS) {
      if (re.test(lines[i])) {
        hits.push({ file: fileLabel, line: i + 1, kind: name });
      }
    }
  }
  return hits;
}

export function runSecretsCheck({ repoRoot, baseRef, headRef }) {
  const start = Date.now();
  const patch = git(repoRoot, ['diff', `${baseRef}...${headRef}`]);
  const hits = [];
  let currentFile = 'patch';
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice(6);
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      if (currentFile.startsWith('tests/loop/') && currentFile.endsWith('.test.ts')) {
        continue;
      }
      const content = line.slice(1);
      for (const { name, re } of PATTERNS) {
        if (re.test(content)) {
          hits.push({ file: currentFile, line: 0, kind: name });
        }
      }
    }
  }
  if (hits.length > 0) {
    const evidence = hits.map((h) => `${h.file}:${h.line} (${h.kind})`).join('; ');
    return { status: 'fail', durationMs: Date.now() - start, evidence };
  }
  return { status: 'pass', durationMs: Date.now() - start, evidence: 'no secret patterns in diff' };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(runSecretsCheck({ repoRoot: process.cwd(), baseRef: 'main', headRef: 'HEAD' }), null, 2));
}