#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';

const REQUIRED_HEADINGS = [
  '## Goal',
  '## Changes',
  '## Tests',
  '## Metrics before and after',
  '## CI report',
  '## Resources used',
  '## Risks',
  '## Open questions',
];

const CHECK_ROWS = [
  'build',
  'typecheck',
  'lint',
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
  'verdict',
];

const COMBINED_BUILD_ROW = 'build-typecheck-lint';

export function parseCiTableStatuses(body) {
  const section = body.split('## CI report')[1]?.split('##')[0] ?? '';
  const rows = {};
  for (const line of section.split('\n')) {
    const m = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/);
    if (!m) continue;
    const name = m[1].trim().toLowerCase();
    const statusCell = normalizeStatus(m[2].trim());
    if (name === COMBINED_BUILD_ROW) {
      rows.build = statusCell;
      rows.typecheck = statusCell;
      rows.lint = statusCell;
      continue;
    }
    if (CHECK_ROWS.includes(name)) {
      rows[name] = statusCell;
    }
  }
  return rows;
}

function normalizeStatus(cell) {
  const lower = cell.toLowerCase();
  if (lower.startsWith('pass')) return 'pass';
  if (lower.startsWith('fail')) return 'fail';
  if (lower.startsWith('flaky')) return 'flaky';
  if (lower.startsWith('na')) return 'na';
  return cell;
}

export function runPrBodyCheck({ bodyText, ciReport }) {
  const start = Date.now();
  const body = bodyText ?? '';
  const missing = REQUIRED_HEADINGS.filter((h) => !body.includes(h));
  if (missing.length) {
    return {
      status: 'fail',
      durationMs: Date.now() - start,
      evidence: `missing headings: ${missing.join(', ')}`,
    };
  }
  if (ciReport?.headSha && !body.includes(ciReport.headSha)) {
    return {
      status: 'fail',
      durationMs: Date.now() - start,
      evidence: 'PR body Head SHA does not match CI report',
    };
  }
  const table = parseCiTableStatuses(body);
  const mismatches = [];
  for (const check of ciReport.checks ?? []) {
    const expected = check.status;
    const listed = table[check.name];
    if (listed === undefined) {
      mismatches.push(`${check.name}: missing in PR table`);
      continue;
    }
    if (listed !== expected) {
      mismatches.push(`${check.name}: PR says ${listed}, report says ${expected}`);
    }
  }
  if (mismatches.length) {
    return {
      status: 'fail',
      durationMs: Date.now() - start,
      evidence: mismatches.join('; '),
    };
  }
  return { status: 'pass', durationMs: Date.now() - start, evidence: 'headings and CI table match report' };
}

export function loadPrBodyFromFile(path) {
  if (!path || !existsSync(path)) return '';
  return readFileSync(path, 'utf8');
}