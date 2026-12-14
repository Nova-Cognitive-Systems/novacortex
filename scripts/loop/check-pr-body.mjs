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
  if (ciReport?.headSha && body.includes('Head SHA:')) {
    if (!body.includes(ciReport.headSha)) {
      return {
        status: 'fail',
        durationMs: Date.now() - start,
        evidence: 'PR body Head SHA does not match CI report',
      };
    }
  }
  return { status: 'pass', durationMs: Date.now() - start, evidence: 'required headings present' };
}

export function loadPrBodyFromFile(path) {
  if (!path || !existsSync(path)) return '';
  return readFileSync(path, 'utf8');
}