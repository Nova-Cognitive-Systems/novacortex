#!/usr/bin/env node
/**
 * Retrieval coverage for the LongMemEval harness.
 *
 * Coverage says how much of the evidence of a question is in what a search
 * returned: ranked hits and neighbour turns, because that is what a reader
 * would see. It needs no reader, no judge and no model call.
 *
 *   questionCoverage   one question and one result list
 *   summarizeCoverage  records of a run, per question type and overall
 *   compareCoverage    a result file against a baseline file, paired by id
 *
 * Command line:
 *
 *   node coverage.mjs --result <result.json> --baseline <baseline.json>
 *     [--variant <name>] [--min-gain <type>:<metric>:<points>]...
 *   node coverage.mjs --result <result.json> --write-baseline <baseline.json>
 *
 * Exit 0  baseline held and every --min-gain reached
 * Exit 10 regression: a share of a question type drops by more than 2 points,
 *         or the mean context tokens rise by more than 5 percent and no
 *         reached --min-gain allows it
 * Exit 11 no regression, but a --min-gain was not reached
 * Exit 20 harness error (missing file, invalid JSON, no summary, no paired
 *         question, malformed --min-gain)
 *
 * A share is a fraction between 0 and 1. A point is one hundredth of it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Characters of one stored chunk. A shorter turn stays one memory. */
export const TURN_CAP = 8000;
/** Overlap between consecutive chunks of a long turn. */
export const TURN_CHUNK_OVERLAP = 200;
/** Chunks stored for one turn; a leftover tail replaces the last chunk. */
export const TURN_CHUNK_MAX = 8;

/** The shares of a question type that a comparison guards. */
export const SHARE_METRICS = ['anySession', 'allSessions', 'allAnswerTurns'];
/** What `--min-gain` can name. */
export const GAIN_METRICS = [...SHARE_METRICS, 'answerTurnRecall'];

export const MAX_SHARE_DROP_POINTS = 2;
export const MAX_TOKEN_RISE = 0.05;
const EPSILON = 1e-9;

/**
 * Split a turn the same way the product chunker does: windows of TURN_CAP
 * characters, overlap TURN_CHUNK_OVERLAP, at most TURN_CHUNK_MAX chunks.
 * Kept here so coverage can run without loading the core build.
 */
export function chunkTurnContent(text) {
  if (typeof text !== 'string' || text.length === 0) return [''];
  if (text.length <= TURN_CAP) return [text];
  const chunks = [];
  let start = 0;
  while (start < text.length && chunks.length < TURN_CHUNK_MAX) {
    let end = Math.min(text.length, start + TURN_CAP);
    if (end < text.length) {
      const slice = text.slice(start, end);
      const breakAt = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf('. '), slice.lastIndexOf(' '));
      if (breakAt >= Math.floor(TURN_CAP * 0.6)) end = start + breakAt + 1;
    }
    chunks.push(text.slice(start, end));
    if (end >= text.length) break;
    start = Math.max(end - TURN_CHUNK_OVERLAP, start + 1);
  }
  if (start < text.length && chunks.length === TURN_CHUNK_MAX) {
    const tail = text.slice(Math.max(0, text.length - TURN_CAP));
    if (chunks[chunks.length - 1] !== tail) chunks[chunks.length - 1] = tail;
  }
  return chunks;
}

/** The content strings the harness stores for one turn of a session. */
export function storedTurnTexts(date, turn) {
  const chunks = chunkTurnContent(turn.content);
  if (chunks.length === 1) return [`[${date ?? ''}] ${turn.role}: ${chunks[0]}`];
  return chunks.map((chunk, index) => `[${date ?? ''}] ${turn.role} (${index + 1}/${chunks.length}): ${chunk}`);
}

/** The first stored string of a turn. Short turns have only this one. */
export function storedTurnText(date, turn) {
  return storedTurnTexts(date, turn)[0];
}

function isStoredTurn(turn) {
  return typeof turn?.content === 'string' && turn.content.trim().length > 0;
}

function sessionIdAt(question, index) {
  return question.haystack_session_ids?.[index] ?? `s${index}`;
}

function sessionsOf(result) {
  const metadata = result?.memory?.metadata ?? {};
  const ids = new Set(Array.isArray(metadata.tags) ? metadata.tags : []);
  if (metadata.source?.sessionId) ids.add(metadata.source.sessionId);
  return ids;
}

/** Characters of the answer context and of the question, divided by four. */
export function contextTokensApprox(question, results) {
  const context = results.map((result, index) => `[${index + 1}] ${result.memory.content}`).join('\n');
  return Math.round((context.length + String(question.question ?? '').length) / 4);
}

/**
 * Coverage of one question for one result list.
 *
 * Sessions are matched by tag or by `source.sessionId`. An answer turn is
 * matched by content: the stored string of the turn is built again and looked
 * up among the returned contents. `options.verbatim` says whether the store
 * holds turns verbatim. Without it, a result list in which no content is a
 * turn of the history counts as not verbatim. The answer-turn fields are then
 * `null`. `allAnswerTurns` is also `null` when no turn is marked.
 */
export function questionCoverage(question, results, options = {}) {
  const list = Array.isArray(results) ? results : [];
  const evidence = new Set(question.answer_session_ids ?? []);
  const sessionsSeen = new Set();
  const contents = new Set();
  let ranked = 0;
  for (const result of list) {
    if (typeof result?.score === 'number') ranked += 1;
    if (typeof result?.memory?.content === 'string') contents.add(result.memory.content);
    for (const id of sessionsOf(result)) if (evidence.has(id)) sessionsSeen.add(id);
  }

  const answerTexts = new Set();
  let anyTurnReturned = false;
  const sessions = question.haystack_sessions ?? [];
  for (let index = 0; index < sessions.length; index += 1) {
    const inEvidence = evidence.has(sessionIdAt(question, index));
    for (const turn of sessions[index] ?? []) {
      if (!isStoredTurn(turn)) continue;
      const texts = storedTurnTexts(question.haystack_dates?.[index], turn);
      if (!anyTurnReturned && texts.some((text) => contents.has(text))) anyTurnReturned = true;
      if (inEvidence && turn.has_answer === true) answerTexts.add(texts.join('\0'));
    }
  }

  const verbatim = options.verbatim ?? (list.length === 0 || anyTurnReturned);
  let answerTurns = null;
  let answerTurnsHit = null;
  let allAnswerTurns = null;
  if (verbatim) {
    answerTurns = answerTexts.size;
    answerTurnsHit = 0;
    for (const packed of answerTexts) {
      const texts = packed.split('\0');
      // A long turn is stored as chunks. The turn counts as hit only when a
      // gold chunk is returned. When the answer text sits in one or more
      // chunks, those chunks are the gold chunks. Otherwise every chunk of
      // the turn has to be returned: one sibling chunk is not the gold chunk.
      const answer = typeof question.answer === 'string' ? question.answer.trim().toLowerCase() : '';
      const gold = answer.length > 0 ? texts.filter((text) => text.toLowerCase().includes(answer)) : [];
      const needed = gold.length > 0 ? gold : texts;
      const hit = gold.length > 0
        ? needed.some((text) => contents.has(text))
        : needed.every((text) => contents.has(text));
      if (hit) answerTurnsHit += 1;
    }
    allAnswerTurns = answerTurns > 0 ? answerTurnsHit === answerTurns : null;
  }

  return {
    evidenceSessions: evidence.size,
    sessionsHit: sessionsSeen.size,
    anySession: sessionsSeen.size > 0,
    allSessions: evidence.size > 0 && sessionsSeen.size === evidence.size,
    answerTurns,
    answerTurnsHit,
    allAnswerTurns,
    ranked,
    returned: list.length,
    contextTokensApprox: contextTokensApprox(question, list),
  };
}

export function isAbstention(record) {
  return String(record?.question_id ?? '').endsWith('_abs');
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function share(count, total) {
  return total > 0 ? count / total : 0;
}

function summarizeGroup(rows) {
  const marked = rows.filter((row) => typeof row.answerTurns === 'number' && row.answerTurns > 0);
  const latency = rows
    .map((row) => row.searchMs)
    .filter((value) => typeof value === 'number')
    .sort((a, b) => a - b);
  const tokens = rows
    .map((row) => row.contextTokensApprox)
    .filter((value) => typeof value === 'number')
    .sort((a, b) => a - b);
  return {
    n: rows.length,
    anySession: share(rows.filter((row) => row.anySession).length, rows.length),
    allSessions: share(rows.filter((row) => row.allSessions).length, rows.length),
    nAnswerTurns: marked.length,
    allAnswerTurns: share(marked.filter((row) => row.allAnswerTurns === true).length, marked.length),
    answerTurnRecall: share(marked.reduce((sum, row) => sum + row.answerTurnsHit / row.answerTurns, 0), marked.length),
    contextTokensApprox: rows.length
      ? Math.round(rows.reduce((sum, row) => sum + (row.contextTokensApprox ?? 0), 0) / rows.length)
      : 0,
    contextTokensP95: percentile(tokens, 95),
    searchLatencyMs: { p50: percentile(latency, 50), p95: percentile(latency, 95) },
  };
}

/**
 * Summary of one variant over the records of a run. Abstention questions are
 * counted in `nAbstention` and are not part of the shares. Questions without
 * a marked turn are not part of the answer-turn shares (`nAnswerTurns` is the
 * number of questions that are). Records without coverage for the variant,
 * for example failed questions, are left out.
 */
export function summarizeCoverage(records, variant = 'default') {
  const rows = [];
  const byType = new Map();
  let nAbstention = 0;
  for (const record of Array.isArray(records) ? records : []) {
    const fields = record?.coverage?.[variant];
    if (!fields || typeof fields !== 'object') continue;
    if (isAbstention(record)) {
      nAbstention += 1;
      continue;
    }
    rows.push(fields);
    const type = String(record.question_type ?? 'unknown');
    if (!byType.has(type)) byType.set(type, []);
    byType.get(type).push(fields);
  }
  const types = [...byType.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    n: rows.length,
    nAbstention,
    overall: summarizeGroup(rows),
    perType: Object.fromEntries(types.map((type) => [type, summarizeGroup(byType.get(type))])),
  };
}

/** The coverage fields of a record that two runs over the same store must share. */
function stableFields(fields) {
  const { searchMs: _searchMs, ...rest } = fields;
  return JSON.stringify(Object.keys(rest).sort().map((key) => [key, rest[key]]));
}

function fileProblem(file, label) {
  if (!file || typeof file !== 'object') return `${label} is not an object`;
  if (!file.summary || typeof file.summary !== 'object') return `${label} has no summary`;
  if (!Array.isArray(file.records)) return `${label} has no records`;
  return null;
}

/** Parse `<type>:<metric>:<points>`. The type may itself contain a colon. */
export function parseMinGain(text) {
  if (text && typeof text === 'object') return text;
  const parts = String(text).split(':');
  if (parts.length < 3) return null;
  const points = Number(parts[parts.length - 1]);
  const metric = parts[parts.length - 2];
  const type = parts.slice(0, -2).join(':');
  if (!type || !GAIN_METRICS.includes(metric) || !Number.isFinite(points) || parts[parts.length - 1].trim() === '') return null;
  return { type, metric, points };
}

function groupOf(summary, type) {
  return type === 'overall' ? summary.overall : summary.perType[type];
}

/**
 * Compare a result file with a baseline file for one variant. Both files need
 * a `summary` and `records`; the shares are computed again from the records
 * that both files have, so a run over fewer questions can be compared.
 *
 * `options.minGain` is a list of `<type>:<metric>:<points>` strings. The type
 * is a question type or `overall`; the metric is one of GAIN_METRICS.
 */
export function compareCoverage(result, baseline, options = {}) {
  const problem = fileProblem(result, 'result') || fileProblem(baseline, 'baseline');
  if (problem) return { code: 20, reason: problem };
  const variant = options.variant ?? 'default';

  const gains = [];
  for (const raw of options.minGain ?? []) {
    const gain = parseMinGain(raw);
    if (!gain) return { code: 20, reason: `malformed min-gain ${String(raw)}` };
    gains.push(gain);
  }

  const baselineById = new Map();
  for (const record of baseline.records) {
    if (record?.coverage?.[variant]) baselineById.set(String(record.question_id), record);
  }
  const pairedResult = [];
  const pairedBaseline = [];
  let differing = 0;
  for (const record of result.records) {
    const other = baselineById.get(String(record?.question_id));
    if (!other || !record?.coverage?.[variant]) continue;
    pairedResult.push(record);
    pairedBaseline.push(other);
    if (stableFields(record.coverage[variant]) !== stableFields(other.coverage[variant])) differing += 1;
  }
  if (pairedResult.length === 0) return { code: 20, reason: `no paired question with variant ${variant}` };

  const before = summarizeCoverage(pairedBaseline, variant);
  const after = summarizeCoverage(pairedResult, variant);
  const shared = { variant, paired: pairedResult.length, differing, before, after };

  for (const gain of gains) {
    if (!groupOf(before, gain.type) || !groupOf(after, gain.type)) {
      return { ...shared, code: 20, reason: `min-gain names the unknown question type ${gain.type}` };
    }
  }

  const regressions = [];
  for (const [type, old] of Object.entries(before.perType)) {
    const now = after.perType[type];
    if (!now) continue;
    for (const metric of SHARE_METRICS) {
      if (metric === 'allAnswerTurns' && (old.nAnswerTurns === 0 || now.nAnswerTurns === 0)) continue;
      const dropPoints = (old[metric] - now[metric]) * 100;
      if (dropPoints > MAX_SHARE_DROP_POINTS + EPSILON) regressions.push({ type, metric, before: old[metric], after: now[metric] });
    }
  }

  const gainResults = gains.map((gain) => {
    const gained = (groupOf(after, gain.type)[gain.metric] - groupOf(before, gain.type)[gain.metric]) * 100;
    return { ...gain, gained, reached: gained + EPSILON >= gain.points };
  });
  const allGainsReached = gainResults.every((gain) => gain.reached);

  const tokens = { before: before.overall.contextTokensApprox, after: after.overall.contextTokensApprox };
  const tokenRise = tokens.after > tokens.before * (1 + MAX_TOKEN_RISE) + EPSILON;
  const tokenRiseAllowed = gainResults.length > 0 && allGainsReached;

  const detail = { ...shared, regressions, gains: gainResults, tokens, tokenRise };
  if (regressions.length > 0) {
    const first = regressions[0];
    return { ...detail, code: 10, reason: `regression ${first.type} ${first.metric}` };
  }
  if (tokenRise && !tokenRiseAllowed) return { ...detail, code: 10, reason: 'regression context tokens' };
  if (!allGainsReached) {
    const missed = gainResults.find((gain) => !gain.reached);
    return { ...detail, code: 11, reason: `min-gain missed ${missed.type} ${missed.metric}` };
  }
  return { ...detail, code: 0, reason: 'passed' };
}

/**
 * The part of a retrieval-only result that is committed as a baseline: the
 * public configuration, the summary, and per question the id, the type, the
 * abstention flag and the coverage fields. No text of the data set.
 */
export function baselineOf(result) {
  const { config, n, errors, retrievalOnly, coverage, embedding } = result.summary;
  return {
    schema: 1,
    config,
    summary: { n, errors, retrievalOnly, ...(embedding ? { embedding } : {}), coverage },
    records: result.records.map((record) => ({
      question_id: record.question_id,
      question_type: record.question_type,
      abstention: isAbstention(record),
      coverage: record.coverage ?? {},
    })),
  };
}

function parseArgs(argv) {
  const args = { 'min-gain': [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    const value = next === undefined || next.startsWith('--') ? true : next;
    if (value !== true) i += 1;
    if (key === 'min-gain') args['min-gain'].push(value);
    else args[key] = value;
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

const pct = (value) => `${(value * 100).toFixed(1)}%`;

function printGroup(name, before, after) {
  const cell = (metric, format) => `${format(before[metric])} -> ${format(after[metric])}`;
  console.log(
    `${name} (n ${after.n}, with marked turns ${after.nAnswerTurns}): ` +
      `anySession ${cell('anySession', pct)}, allSessions ${cell('allSessions', pct)}, ` +
      `allAnswerTurns ${cell('allAnswerTurns', pct)}, answerTurnRecall ${cell('answerTurnRecall', pct)}, ` +
      `contextTokens ${cell('contextTokensApprox', String)}`,
  );
}

function fail(message) {
  console.error(`harness error: ${message}`);
  process.exit(20);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args.result !== 'string') fail('result is required');
  const result = readJson(args.result);
  if (result.error) fail(result.error);

  if (args['write-baseline'] !== undefined) {
    if (typeof args['write-baseline'] !== 'string') fail('write-baseline needs a file');
    const problem = fileProblem(result.value, 'result');
    if (problem) fail(problem);
    if (result.value.summary.retrievalOnly !== true) fail('a baseline is written from a retrieval-only result');
    const baseline = baselineOf(result.value);
    fs.writeFileSync(args['write-baseline'], `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`coverage: baseline written, ${baseline.records.length} questions, variants ${Object.keys(baseline.summary.coverage ?? {}).join(', ')}`);
    return;
  }

  if (typeof args.baseline !== 'string') fail('result and baseline are required');
  if (args.variant === true) fail('variant needs a name');
  if (args['min-gain'].some((value) => value === true)) fail('min-gain needs <type>:<metric>:<points>');
  const baseline = readJson(args.baseline);
  if (baseline.error) fail(baseline.error);

  const outcome = compareCoverage(result.value, baseline.value, {
    variant: typeof args.variant === 'string' ? args.variant : undefined,
    minGain: args['min-gain'],
  });
  if (outcome.code === 20) fail(outcome.reason);

  console.log(`variant ${outcome.variant}: ${outcome.paired} paired questions, ${outcome.differing} with different coverage fields`);
  printGroup('overall', outcome.before.overall, outcome.after.overall);
  for (const type of Object.keys(outcome.after.perType)) {
    printGroup(type, outcome.before.perType[type], outcome.after.perType[type]);
  }
  for (const gain of outcome.gains) {
    console.log(`min-gain ${gain.type} ${gain.metric}: ${gain.gained.toFixed(1)} of ${gain.points} points, ${gain.reached ? 'reached' : 'not reached'}`);
  }
  console.log(`coverage: exit ${outcome.code} ${outcome.reason}`);
  process.exit(outcome.code);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) main();
