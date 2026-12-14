#!/usr/bin/env node
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ticketSecurityRelevant,
  ticketSizeFromBrief,
} from './lib/ticket-brief.mjs';

export function validateVerdict(verdict, options = {}) {
  const errors = [];
  if (!verdict || typeof verdict !== 'object') {
    return { valid: false, errors: ['verdict must be an object'] };
  }
  if (typeof verdict.headSha !== 'string' || !/^[0-9a-f]{40}$/.test(verdict.headSha)) {
    errors.push('headSha must be 40 lowercase hex characters');
  }
  if (options.expectedSha && verdict.headSha !== options.expectedSha) {
    errors.push(`headSha mismatch: expected ${options.expectedSha}`);
  }
  if (options.expectedTicket && verdict.ticket !== options.expectedTicket) {
    errors.push(`ticket mismatch: expected ${options.expectedTicket}`);
  }
  const required = [
    'ticket',
    'pr',
    'round',
    'stage',
    'model',
    'verdict',
    'checks',
    'findings',
    'confidence',
    'notes',
  ];
  for (const key of required) {
    if (verdict[key] === undefined) errors.push(`missing field ${key}`);
  }
  for (const finding of verdict.findings ?? []) {
    if (!finding.evidence || String(finding.evidence).trim() === '') {
      errors.push(`finding ${finding.id ?? '?'} missing evidence`);
    }
  }
  const openBlockers = (verdict.findings ?? []).filter(
    (f) => f.severity === 'blocker' || f.severity === 'major',
  );
  if (verdict.verdict === 'approve' && openBlockers.length > 0) {
    errors.push('approve with open blocker or major finding');
  }
  if (verdict.verdict === 'approve') {
    const checks = verdict.checks ?? {};
    for (const [k, v] of Object.entries(checks)) {
      if (v === 'unverified') {
        errors.push(`check ${k} is unverified`);
      }
      if (v === 'fail') {
        errors.push(`check ${k} is fail`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

export function requiredStages({ ticketSize, securityRelevant }) {
  const stages = ['fast'];
  if (ticketSize === 'M' || ticketSize === 'L' || securityRelevant) {
    stages.push('deep');
  }
  if (ticketSize === 'L' || securityRelevant) {
    stages.push('second');
  }
  return stages;
}

export function filterVerdictsForTicket(verdicts, { sha, ticketId }) {
  return verdicts.filter((v) => v.ticket === ticketId && v.headSha === sha);
}

export function inferTicketIdFromVerdicts(verdicts, sha) {
  const onSha = verdicts.filter((v) => v.headSha === sha);
  const tickets = [...new Set(onSha.map((v) => v.ticket).filter(Boolean))];
  if (tickets.length === 1) return tickets[0];
  return null;
}

export function evaluateVerdictApproval({
  sha,
  ticketId,
  ticketSize = 'M',
  securityRelevant = false,
  verdicts,
}) {
  const errors = [];
  const scoped = filterVerdictsForTicket(verdicts, { sha, ticketId });
  const stages = requiredStages({ ticketSize, securityRelevant });
  const byStage = new Map();
  for (const v of scoped) {
    const val = validateVerdict(v, { expectedSha: sha, expectedTicket: ticketId });
    if (!val.valid) {
      errors.push(`invalid ${v.stage} verdict: ${val.errors.join('; ')}`);
      continue;
    }
    if (v.verdict !== 'approve') {
      errors.push(`stage ${v.stage} verdict is ${v.verdict}`);
      continue;
    }
    byStage.set(v.stage, v);
  }
  for (const stage of stages) {
    if (!byStage.has(stage)) {
      errors.push(`missing required stage ${stage}`);
    }
  }
  return { approved: errors.length === 0, errors, requiredStages: stages };
}

export function loadVerdictsFromDir(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const raw = readFileSync(join(dir, name), 'utf8');
    out.push(JSON.parse(raw));
  }
  return out;
}

function parseArgs(argv) {
  const opts = { repoRoot: process.cwd() };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--pr') opts.pr = Number(argv[++i]);
    else if (argv[i] === '--sha') opts.sha = argv[++i];
    else if (argv[i] === '--ticket') opts.ticketId = argv[++i];
    else if (argv[i] === '--verdicts-dir') opts.verdictsDir = argv[++i];
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv);
  if (!opts.sha) {
    console.error('missing --sha');
    process.exit(20);
  }
  const verdicts = loadVerdictsFromDir(opts.verdictsDir ?? join(opts.repoRoot, '.loop-verdicts'));
  const ticketId = opts.ticketId ?? inferTicketIdFromVerdicts(verdicts, opts.sha);
  if (!ticketId) {
    console.error('missing --ticket (could not infer from verdicts)');
    process.exit(20);
  }
  const result = evaluateVerdictApproval({
    sha: opts.sha,
    ticketId,
    ticketSize: ticketSizeFromBrief(opts.repoRoot, ticketId),
    securityRelevant: ticketSecurityRelevant(opts.repoRoot, ticketId),
    verdicts,
  });
  if (!result.approved) {
    console.error(result.errors.join('\n'));
    process.exit(1);
  }
  process.exit(0);
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  main();
}