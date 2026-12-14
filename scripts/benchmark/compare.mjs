#!/usr/bin/env node
/**
 * Compare a vault benchmark result JSON against a baseline.
 * Exit 0 pass, 10 regression, 11 target not reached, 20 harness error.
 */
import fs from 'node:fs';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((a, i, all) =>
      a.startsWith('--')
        ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? 'true' : all[i + 1]]
        : []
    )
    .filter((p) => p.length)
);

/**
 * @param {unknown} doc
 * @returns {doc is { schema: number, summary: { F: number, P: number, T: number, Z: number, total: number } }}
 */
function validateResult(doc) {
  if (!doc || typeof doc !== 'object') return false;
  const d = /** @type {Record<string, unknown>} */ (doc);
  if (d.schema !== 1) return false;
  const s = d.summary;
  if (!s || typeof s !== 'object') return false;
  const sum = /** @type {Record<string, unknown>} */ (s);
  for (const k of ['F', 'P', 'T', 'Z', 'total']) {
    if (typeof sum[k] !== 'number') return false;
  }
  return true;
}

/**
 * @param {{ summary: { F: number, P: number, T: number, Z: number, total: number } }} result
 * @param {{ summary: { F: number, P: number, T: number, Z: number, total: number } }} baseline
 * @param {{ targetTotal?: number, targetZ?: number }} opts
 * @returns {0 | 10 | 11 | 20}
 */
export function compareResults(result, baseline, opts = {}) {
  if (!validateResult(result) || !validateResult(baseline)) return 20;

  if (result.summary.total < baseline.summary.total) return 10;

  for (const t of ['F', 'P', 'T', 'Z']) {
    const drop = baseline.summary[t] - result.summary[t];
    if (drop > 1) return 10;
  }

  if (opts.targetTotal !== undefined && result.summary.total < opts.targetTotal) return 11;
  if (opts.targetZ !== undefined && result.summary.Z < opts.targetZ) return 11;

  return 0;
}

function main() {
  const resultPath = args.result;
  const baselinePath = args.baseline;
  if (!resultPath || !baselinePath) {
    console.error('Usage: node compare.mjs --result <json> --baseline <json> [--target-total N] [--target-z N]');
    process.exit(20);
  }

  let result;
  let baseline;
  try {
    result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  } catch {
    process.exit(20);
  }

  const code = compareResults(result, baseline, {
    targetTotal: args['target-total'] ? parseInt(args['target-total'], 10) : undefined,
    targetZ: args['target-z'] ? parseInt(args['target-z'], 10) : undefined,
  });
  process.exit(code);
}

main();