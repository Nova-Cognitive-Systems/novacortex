import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeResult, parseArgs, runCli } from './lib.mjs';

const TEMPLATE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../loop/review/DIGEST-TEMPLATE.md',
);

function lineCount(text) {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (!body) return 0;
  return body.split('\n').length;
}

function fillScalars(text, data) {
  return text.replace(/\{\{([A-Za-z0-9_.]+)\}\}/g, (_, key) => {
    let current = data;
    for (const part of key.split('.')) {
      if (current == null) return '';
      current = current[part];
    }
    return current == null ? '' : String(current);
  });
}

function fillEach(text, key, items) {
  const re = new RegExp(`\\{\\{#each ${key}\\}\\}\\n?([\\s\\S]*?)\\{\\{/each\\}\\}`, 'g');
  return text.replace(re, (_, inner) => {
    if (!items.length) return '- none\n';
    return items.map((item) => fillScalars(inner, item)).join('');
  });
}

function templateBody(markdown) {
  const start = markdown.indexOf('## Template');
  const slice = start >= 0 ? markdown.slice(start) : markdown;
  const match = slice.match(/```markdown\r?\n([\s\S]*?)```/);
  if (!match) throw new Error('digest template block not found');
  return match[1].endsWith('\n') ? match[1] : `${match[1]}\n`;
}

function loadVerdicts(dir) {
  const verdictDir = path.join(dir, 'verdicts');
  if (!existsSync(verdictDir)) return [];
  return readdirSync(verdictDir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(path.join(verdictDir, name), 'utf8')));
}

function render(batchId, batch, verdicts) {
  const shaByTicket = new Map();
  for (const verdict of verdicts) {
    if (verdict?.ticket && verdict.headSha && !shaByTicket.has(verdict.ticket)) {
      shaByTicket.set(verdict.ticket, verdict.headSha);
    }
  }
  const prs = (batch.prs ?? []).map((pr) => ({
    ...pr,
    sha: pr.sha || shaByTicket.get(pr.ticket) || 'missing',
    riskFlags: pr.riskFlags && String(pr.riskFlags).trim() ? pr.riskFlags : 'none',
    summary: pr.summary ?? '',
  }));
  const openItems = batch.openItems ?? [];
  const root = {
    batch: batchId,
    date: batch.date ?? '',
    prCount: prs.length,
    gateStatus: batch.gateStatus ?? 'na',
    baselineName: batch.baselineName ?? 'none',
    base: batch.base ?? {},
    now: batch.now ?? {},
    delta: batch.delta ?? {},
    portGate: batch.portGate ?? { ported: 0, deviating: 0, open: 40 },
    regression: batch.regression ?? 'na',
    sample: batch.sample ?? 'none',
    missedBlockers: batch.missedBlockers ?? 0,
    separateApprovals: batch.separateApprovals ?? 'none',
  };
  let body = templateBody(readFileSync(TEMPLATE, 'utf8'));
  body = fillEach(body, 'prs', prs);
  body = fillEach(body, 'openItems', openItems);
  body = fillScalars(body, root);
  if (lineCount(body) > 70) {
    const shorter = prs.map((pr) => ({ ...pr, summary: String(pr.summary).split('. ')[0] }));
    body = templateBody(readFileSync(TEMPLATE, 'utf8'));
    body = fillEach(body, 'prs', shorter);
    body = fillEach(body, 'openItems', openItems);
    body = fillScalars(body, root);
  }
  return body.endsWith('\n') ? body : `${body}\n`;
}

export function runDigest(args) {
  const started = Date.now();
  const batchId = args.batch;
  if (!batchId) throw new Error('--batch is required');
  const input = args.input ? path.resolve(args.input) : process.cwd();
  const batchPath = path.join(input, 'batch.json');
  if (!existsSync(batchPath)) throw new Error(`batch.json not found in ${input}`);
  const batch = JSON.parse(readFileSync(batchPath, 'utf8'));
  const verdicts = loadVerdicts(input);
  const text = render(batchId, batch, verdicts);
  const lines = lineCount(text);
  const out = args.out
    ? path.resolve(args.out)
    : path.resolve(process.cwd(), `digest-${batchId}.md`);
  if (lines > 70) {
    return makeResult('digest', 'fail', `digest is ${lines} lines`, started);
  }
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, text);
  return makeResult('digest', 'pass', `${lines} lines written to ${path.basename(out)}`, started);
}

runCli(import.meta.url, (args) => {
  const parsed = args.batch ? args : parseArgs(process.argv.slice(2));
  return runDigest(parsed);
});
