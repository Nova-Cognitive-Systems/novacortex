import { existsSync, readFileSync } from 'node:fs';
import { makeResult, readJson, runCli } from './lib.mjs';

const HEADINGS = [
  '## Goal',
  '## Changes',
  '## Tests',
  '## Metrics before and after',
  '## CI report',
  '## Resources used',
  '## Risks',
  '## Open questions',
];

const TABLE_ROWS = [
  'build-typecheck-lint',
  'unit',
  'tests-first',
  'port-gate',
  'regression',
  'bench-t1',
  'authorship',
  'secrets',
  'scope',
  'deps',
  'container',
  'pr-body',
];

function forbiddenPattern() {
  const words = [
    'bill' + 'ing',
    'in' + 'voice',
    'qu' + 'ota',
    'co' + 'st',
    'acc' + 'ount',
    'bud' + 'get',
    'cre' + 'dit',
  ];
  return new RegExp(`\\b(${words.map((word) => `${word}(?:s|ed|ing|ly)?`).join('|')})\\b`, 'i');
}

function statusWord(cell) {
  const word = String(cell).trim().toLowerCase().split(/\s+/)[0] ?? '';
  if (word.startsWith('na')) return 'na';
  return word;
}

function worst(statuses) {
  if (statuses.includes('fail')) return 'fail';
  if (statuses.includes('flaky')) return 'flaky';
  if (statuses.includes('na')) return 'na';
  return 'pass';
}

function parseTable(body) {
  const rows = {};
  for (const line of body.split(/\r?\n/)) {
    const match = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$/);
    if (!match) continue;
    const name = match[1].trim();
    if (name === 'Check' || name.startsWith('-')) continue;
    rows[name] = match[2].trim();
  }
  return rows;
}

export function runPrBody(args) {
  const started = Date.now();
  if (!args.body || !existsSync(args.body)) {
    return makeResult('pr-body', 'na', 'pr body not available', started);
  }
  const body = readFileSync(args.body, 'utf8');
  const missing = HEADINGS.filter((heading) => !body.includes(heading));
  if (missing.length) {
    return makeResult('pr-body', 'fail', `missing heading ${missing[0]}`, started);
  }
  if (forbiddenPattern().test(body) || /\$\s?\d/.test(body)) {
    return makeResult('pr-body', 'fail', 'forbidden wording in the pull request body', started);
  }
  if (!args.report) {
    return makeResult('pr-body', 'pass', 'headings present; no CI report to compare', started);
  }
  const report = readJson(args.report);
  const sha = body.match(/Head SHA:\s*`([0-9a-f]{40})`/);
  const byName = new Map((report.checks ?? []).map((check) => [check.name, check.status]));
  const table = parseTable(body);
  const problems = [];
  if (report.headSha && !sha) problems.push('head SHA line is missing');
  else if (report.headSha && sha && sha[1] !== report.headSha) {
    problems.push('head SHA does not match the CI report');
  }
  for (const check of report.checks ?? []) {
    const evidence = typeof check.evidence === 'string' ? check.evidence : '';
    const figures = evidence.match(/(\d+) changed lines, (\d+) outside/);
    if (!figures) continue;
    const sentence = body.match(/(\d+) changed lines, (\d+) outside/);
    if (!sentence || sentence[1] !== figures[1] || sentence[2] !== figures[2]) {
      problems.push(`scope sentence does not match report figures ${figures[1]} and ${figures[2]}`);
    }
  }
  for (const row of TABLE_ROWS) {
    if (!(row in table)) {
      problems.push(`missing CI row ${row}`);
      continue;
    }
    const actual = statusWord(table[row]);
    let expected;
    if (row === 'build-typecheck-lint') {
      expected = worst(['build', 'typecheck', 'lint'].map((name) => byName.get(name) ?? 'na'));
    } else expected = byName.get(row) ?? 'na';
    if (actual !== expected) problems.push(`${row} body status ${actual} does not match report ${expected}`);
  }
  if (problems.length) return makeResult('pr-body', 'fail', problems.join('; '), started);
  return makeResult('pr-body', 'pass', 'headings present and CI statuses match the report', started);
}

runCli(import.meta.url, runPrBody);
