#!/usr/bin/env node
/**
 * Compare a vault-benchmark result with a baseline.
 *
 * Exit 0  baseline held and every supplied target reached
 * Exit 10 regression: total hits drop, or a question type loses more than 1 hit
 * Exit 11 no regression, but a target was not reached
 * Exit 20 harness error (missing file, invalid JSON, unusable schema)
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TYPES = ['F', 'P', 'T', 'Z'];

export function compareReports(result, baseline, options = {}) {
  const problem = schemaProblem(result) || schemaProblem(baseline);
  if (problem) return { code: 20, reason: problem };
  const typeLoss = TYPES.some((type) => baseline.summary[type] - result.summary[type] > 1);
  const totalDrop = result.summary.total < baseline.summary.total;
  if (totalDrop || typeLoss) {
    return { code: 10, reason: totalDrop ? 'regression total' : 'regression type' };
  }
  if (options.targetTotal != null && result.summary.total < options.targetTotal) {
    return { code: 11, reason: 'target total missed' };
  }
  if (options.targetZ != null && result.summary.Z < options.targetZ) {
    return { code: 11, reason: 'target z missed' };
  }
  return { code: 0, reason: 'passed' };
}

function schemaProblem(report) {
  if (!report || typeof report !== 'object') return 'schema';
  if (report.schema !== 1) return 'schema';
  const summary = report.summary;
  if (!summary || typeof summary !== 'object') return 'schema';
  if (typeof summary.total !== 'number' || !Number.isFinite(summary.total)) return 'schema';
  if (!TYPES.every((type) => typeof summary[type] === 'number' && Number.isFinite(summary[type]))) return 'schema';
  if (!Array.isArray(report.questions)) return 'schema';
  return null;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[key] = true;
    else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function readJson(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { error: 'missing file' };
  }
  try {
    return { value: JSON.parse(raw) };
  } catch {
    return { error: 'invalid json' };
  }
}

function numberArg(value) {
  if (value == null || value === true) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args.result !== 'string' || typeof args.baseline !== 'string') {
    console.error('harness error: result and baseline are required; corpus not available');
    process.exit(20);
  }
  const result = readJson(args.result);
  const baseline = readJson(args.baseline);
  if (result.error || baseline.error) {
    console.error(`harness error: ${result.error || baseline.error}`);
    process.exit(20);
  }
  const targetTotal = numberArg(args['target-total']);
  const targetZ = numberArg(args['target-z']);
  if (Number.isNaN(targetTotal) || Number.isNaN(targetZ)) {
    console.error('harness error: target is not a number');
    process.exit(20);
  }
  const outcome = compareReports(result.value, baseline.value, { targetTotal, targetZ });
  if (outcome.code === 20) console.error(`harness error: ${outcome.reason}`);
  else console.log(`compare: exit ${outcome.code} ${outcome.reason}`);
  process.exit(outcome.code);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) main();
