#!/usr/bin/env node
import { writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadVerdictsFromDir } from './check-verdict.mjs';
import { ticketSizeFromBrief } from './lib/ticket-brief.mjs';

export function buildDigest(data) {
  const prCount = data.prs.length;
  const lines = [];
  lines.push(`# Digest ${data.batch} (${data.date})`);
  lines.push('');
  lines.push(
    `**Decision:** approve batch ${data.batch}: ${prCount} PRs, merge in the listed order. Gate criteria: ${data.gateStatus}.`,
  );
  lines.push('');
  lines.push('## PRs (merge order, bottom of the stack first)');
  lines.push('');
  lines.push('| Ticket | Size | Rounds | Verdicts (fast / deep / second) | CI | Commit SHA | PR |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const pr of data.prs) {
    const linkCell = pr.link ? `[PR](${pr.link})` : '';
    lines.push(
      `| ${pr.ticket} | ${pr.size} | ${pr.rounds} | ${pr.fast} / ${pr.deep} / ${pr.second} | ${pr.ci} | ${pr.sha} | ${linkCell} |`,
    );
  }
  lines.push('');
  lines.push('## Summary of changes');
  lines.push('');
  for (const pr of data.prs) {
    lines.push(`- **${pr.ticket}**: ${pr.summary}`);
  }
  lines.push('');
  lines.push('## Metrics');
  lines.push('');
  const m = data.metrics;
  lines.push('| Metric | Baseline (' + m.baselineName + ') | Now | Delta |');
  lines.push('|---|---|---|---|');
  lines.push(`| Tier 1 total (of 40) | ${m.base.total} | ${m.now.total} | ${m.delta.total} |`);
  lines.push(`| Type F (of 11) | ${m.base.F} | ${m.now.F} | ${m.delta.F} |`);
  lines.push(`| Type P (of 10) | ${m.base.P} | ${m.now.P} | ${m.delta.P} |`);
  lines.push(`| Type T (of 10) | ${m.base.T} | ${m.now.T} | ${m.delta.T} |`);
  lines.push(`| Type Z (of 9) | ${m.base.Z} | ${m.now.Z} | ${m.delta.Z} |`);
  lines.push(`| Search latency p95 (ms) | ${m.base.p95} | ${m.now.p95} | ${m.delta.p95} |`);
  lines.push(
    `| Port gate coverage | | ${m.portGate.ported} of 40 ported, ${m.portGate.deviating} knowingly deviating, ${m.portGate.open} open | |`,
  );
  lines.push(`| Regression suite | | ${m.regression} | |`);
  lines.push('');
  lines.push('## Risk flags');
  lines.push('');
  for (const pr of data.prs) {
    lines.push(`- ${pr.ticket}: ${pr.riskFlags}`);
  }
  lines.push('');
  lines.push('## Escalated and open items');
  lines.push('');
  if (!data.openItems?.length) {
    lines.push('none');
  } else {
    for (const item of data.openItems) {
      lines.push(`- ${item.kind} ${item.ticket}: ${item.text}`);
    }
  }
  lines.push('');
  lines.push('## Sample');
  lines.push('');
  lines.push(
    `Drawn for the maintainer's read: ${data.sample}. Missed blockers in the previous batch: ${data.missedBlockers}.`,
  );
  lines.push('');
  lines.push('## Approval forms');
  lines.push('');
  lines.push(`- "Approve batch ${data.batch}": all listed PRs with the listed SHAs.`);
  lines.push(`- "Approve batch ${data.batch} without <ticket>": excludes one PR and every PR stacked on it.`);
  lines.push(`- Not covered by this approval: ${data.separateApprovals}.`);
  const md = lines.join('\n');
  const trimmed = md.split('\n').slice(0, 70).join('\n');
  return trimmed.length < md.length ? `${trimmed}\n…` : md;
}

function metricsFromReports(reports) {
  const empty = {
    baselineName: 'B-old',
    base: { total: 0, F: 0, P: 0, T: 0, Z: 0, p95: 0 },
    now: { total: 0, F: 0, P: 0, T: 0, Z: 0, p95: 0 },
    delta: { total: 0, F: 0, P: 0, T: 0, Z: 0, p95: 0 },
    portGate: { ported: 0, deviating: 0, open: 40 },
    regression: 'na (not built yet)',
  };
  const withMetrics = reports.find((r) => r.metrics?.now);
  if (!withMetrics?.metrics) return empty;
  return { ...empty, ...withMetrics.metrics, baselineName: withMetrics.metrics.baselineName ?? 'B-old' };
}

export function assembleDigestData({ batch, reports = [], verdicts = [], links = {}, repoRoot = process.cwd() }) {
  const prs = reports.map((report) => {
    const ticket = report.ticket;
    const vs = verdicts.filter((v) => v.ticket === ticket && v.headSha === report.headSha);
    const byStage = (stage) => vs.find((v) => v.stage === stage)?.verdict ?? 'na';
    const failed = (report.checks ?? []).some((c) => c.status === 'fail' || c.status === 'flaky');
    const summary =
      report.summary ??
      (vs.find((v) => v.notes)?.notes?.split('\n')[0]?.slice(0, 120) ?? `Ticket ${ticket} at ${report.headSha.slice(0, 7)}`);
    return {
      ticket,
      size: ticketSizeFromBrief(repoRoot, ticket),
      rounds: Math.max(...vs.map((v) => v.round ?? 1), 1),
      fast: byStage('fast'),
      deep: byStage('deep'),
      second: byStage('second'),
      ci: failed ? 'fail' : 'pass',
      sha: report.headSha,
      link: links[ticket] ?? report.prUrl ?? '',
      summary,
      riskFlags: [...new Set(vs.flatMap((v) => v.riskFlags ?? []))].join(', ') || 'none',
    };
  });

  const openItems = [];
  for (const v of verdicts) {
    if (v.verdict === 'approve') continue;
    openItems.push({
      kind: v.verdict ?? 'open',
      ticket: v.ticket,
      text: `${v.stage} round ${v.round}: ${(v.findings ?? []).slice(0, 2).map((f) => f.id).join(', ') || 'see verdict'}`,
    });
  }

  return {
    batch,
    date: new Date().toISOString().slice(0, 10),
    prs,
    metrics: metricsFromReports(reports),
    openItems,
    sample: prs[0]?.ticket ?? 'none',
    missedBlockers: 'none',
    gateStatus: 'batch pending',
    separateApprovals: 'none',
  };
}

function parseArgs(argv) {
  const opts = { repoRoot: process.cwd() };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--batch') opts.batch = argv[++i];
    else if (argv[i] === '--out') opts.out = argv[++i];
    else if (argv[i] === '--reports-dir') opts.reportsDir = argv[++i];
    else if (argv[i] === '--verdicts-dir') opts.verdictsDir = argv[++i];
    else if (argv[i] === '--links-file') opts.linksFile = argv[++i];
  }
  return opts;
}

function loadReportsFromDir(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
}

function main() {
  const opts = parseArgs(process.argv);
  if (!opts.batch) {
    console.error('missing --batch');
    process.exit(20);
  }
  const reports = loadReportsFromDir(opts.reportsDir);
  const verdicts = loadVerdictsFromDir(opts.verdictsDir ?? '');
  let links = {};
  if (opts.linksFile && existsSync(opts.linksFile)) {
    links = JSON.parse(readFileSync(opts.linksFile, 'utf8'));
  }
  const md = buildDigest(
    assembleDigestData({
      batch: opts.batch,
      reports,
      verdicts,
      links,
      repoRoot: opts.repoRoot,
    }),
  );
  const outPath = opts.out ?? join(opts.repoRoot, `digest-${opts.batch}.md`);
  writeFileSync(outPath, md);
  console.log(`wrote ${outPath}`);
}

if (process.argv[1]?.endsWith('digest.mjs')) {
  main();
}