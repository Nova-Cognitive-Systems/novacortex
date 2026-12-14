import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runVerdict } from './check-verdict.mjs';
import { loadTicket, makeResult, parseArgs, runCli } from './lib.mjs';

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
  if (!existsSync(verdictDir)) return { verdicts: [], unreadable: [] };
  const verdicts = [];
  const unreadable = [];
  for (const name of readdirSync(verdictDir).filter((item) => item.endsWith('.json'))) {
    try {
      verdicts.push(JSON.parse(readFileSync(path.join(verdictDir, name), 'utf8')));
    } catch {
      unreadable.push(name);
    }
  }
  return { verdicts, unreadable };
}

function latestByStage(verdicts, ticket) {
  const map = new Map();
  for (const verdict of verdicts) {
    if (!verdict || verdict.ticket !== ticket || !verdict.stage || !verdict.verdict) continue;
    const round = Number(verdict.round ?? 1);
    const prev = map.get(verdict.stage);
    if (!prev || round >= Number(prev.round ?? 1)) map.set(verdict.stage, verdict);
  }
  return map;
}

function approvedSet(map) {
  if (map.size === 0) return false;
  for (const verdict of map.values()) {
    if (verdict.verdict !== 'approve') return false;
  }
  return true;
}

function latestVerdict(map) {
  let best = null;
  for (const verdict of map.values()) {
    if (!best || Number(verdict.round ?? 1) >= Number(best.round ?? 1)) best = verdict;
  }
  return best;
}

function flagsOf(map) {
  const flags = [];
  for (const verdict of map.values()) {
    const list = Array.isArray(verdict.riskFlags) ? verdict.riskFlags : [];
    for (const flag of list) {
      if (flag && !flags.includes(flag)) flags.push(String(flag));
    }
  }
  return flags.length ? flags.join(', ') : 'none';
}

function requiredStages(ticketId) {
  try {
    const ticket = loadTicket(process.cwd(), ticketId);
    const listed = ticket.front.reviewStages;
    if (Array.isArray(listed) && listed.length) return listed.map(String);
    const stages = ['fast'];
    const size = String(ticket.front.size ?? '');
    const security = ticket.front.securityRelevant === true;
    if (size === 'M' || size === 'L' || security) stages.push('deep');
    if (size === 'L' || security) stages.push('second');
    return stages;
  } catch {
    return ['fast', 'deep', 'second'];
  }
}

function chosenSha(list) {
  let best = null;
  for (const verdict of list) {
    if (!verdict?.headSha) continue;
    const round = Number(verdict.round ?? 1);
    if (!best) {
      best = verdict;
      continue;
    }
    const bestRound = Number(best.round ?? 1);
    if (round > bestRound) best = verdict;
    else if (round === bestRound && best.verdict === 'approve' && verdict.verdict !== 'approve') best = verdict;
  }
  return best?.headSha || '';
}

function verdictSet(ticket, sha, verdicts) {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-digest-verdict-'));
  try {
    verdicts.forEach((verdict, index) => {
      writeFileSync(path.join(dir, `${index}.json`), `${JSON.stringify(verdict)}\n`);
    });
    const brief = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      `../../docs/loop/tickets/${ticket}.md`,
    );
    try {
      return runVerdict({
        sha,
        ticket,
        verdicts: dir,
        brief: existsSync(brief) ? brief : undefined,
        repo: process.cwd(),
      });
    } catch (err) {
      const evidence = err instanceof Error ? err.message : String(err);
      return { approved: false, evidence };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function blockingProblems(map) {
  const problems = [];
  for (const verdict of map.values()) {
    for (const finding of verdict.findings ?? []) {
      if (!finding || typeof finding !== 'object') continue;
      if (finding.blocking === true || finding.severity === 'blocker' || finding.severity === 'major') {
        problems.push('blocker');
      }
    }
    const checks = verdict.checks && typeof verdict.checks === 'object' ? verdict.checks : {};
    for (const [name, status] of Object.entries(checks)) {
      if (status === 'unverified' || status === 'fail') problems.push(`${name} ${status}`);
    }
  }
  return problems;
}

function reportCi(input, ticket, sha, fallback) {
  const files = [
    path.join(input, 'reports', `${ticket}.json`),
    path.join(input, 'loop-ci-report.json'),
  ];
  for (const file of files) {
    if (!existsSync(file)) continue;
    try {
      const report = JSON.parse(readFileSync(file, 'utf8'));
      if (report.ticket && report.ticket !== ticket) continue;
      if (report.headSha && sha && report.headSha !== sha) continue;
      const statuses = (report.checks ?? []).map((check) => check.status);
      if (!statuses.length) continue;
      if (statuses.includes('fail')) return 'fail';
      if (statuses.includes('flaky')) return 'flaky';
      return 'pass';
    } catch {
      /* try the next report */
    }
  }
  return fallback ?? 'na';
}

function render(batchId, batch, verdicts, input) {
  const prs = [];
  const openItems = [...(batch.openItems ?? [])];
  for (const pr of batch.prs ?? []) {
    const mine = verdicts.filter((verdict) => verdict && verdict.ticket === pr.ticket && verdict.stage && verdict.verdict);
    const sha = (typeof pr.sha === 'string' && pr.sha) ? pr.sha : chosenSha(mine);
    const same = sha ? mine.filter((verdict) => verdict.headSha === sha) : [];
    const map = latestByStage(same, pr.ticket);
    const stages = requiredStages(pr.ticket);
    const missing = stages.filter((stage) => map.get(stage)?.verdict !== 'approve');
    if (map.size === 0 || missing.length || !approvedSet(map)) {
      const latest = latestVerdict(map);
      const flags = map.size ? flagsOf(map) : 'none';
      const kind = map.size === 0
        ? 'missing'
        : (latest?.verdict === 'approve' ? 'incomplete' : (latest?.verdict || 'open'));
      const detail = map.size === 0
        ? `${pr.sha || sha || 'missing'} no verdict file`
        : `${latest?.headSha || sha || 'missing'}${missing.length ? ` missing ${missing.join(' ')}` : ''}${flags === 'none' ? '' : ` ${flags}`}`;
      openItems.push({ kind, ticket: pr.ticket, text: detail });
      continue;
    }
    const blocked = blockingProblems(map);
    const ci = reportCi(input, pr.ticket, sha, pr.ci);
    if (blocked.length || ci === 'fail' || ci === 'flaky') {
      const reason = blocked.length ? blocked.join(' ') : `ci ${ci}`;
      openItems.push({ kind: blocked.length ? 'invalid' : 'ci', ticket: pr.ticket, text: `${sha} ${reason}` });
      continue;
    }
    const verdictResult = verdictSet(pr.ticket, sha, same);
    if (!verdictResult.approved) {
      openItems.push({
        kind: 'invalid',
        ticket: pr.ticket,
        text: `${sha} ${String(verdictResult.evidence || 'verdict rejected').slice(0, 180)}`,
      });
      continue;
    }
    const latest = latestVerdict(map);
    let rounds = 0;
    for (const verdict of map.values()) rounds = Math.max(rounds, Number(verdict.round ?? 1));
    prs.push({
      ...pr,
      rounds: rounds || pr.rounds || 1,
      fast: map.get('fast')?.verdict || 'na',
      deep: map.get('deep')?.verdict || 'na',
      second: map.get('second')?.verdict || 'na',
      ci,
      sha: latest?.headSha || sha || pr.sha || 'missing',
      riskFlags: flagsOf(map),
      summary: pr.summary ?? '',
    });
  }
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
  const loaded = loadVerdicts(input);
  if (loaded.unreadable.length) {
    const extra = loaded.unreadable.map((name) => ({
      kind: 'invalid',
      ticket: batch.sample || 'digest',
      text: `unreadable verdict file ${name}`,
    }));
    batch.openItems = [...(batch.openItems ?? []), ...extra];
  }
  const text = render(batchId, batch, loaded.verdicts, input);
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
