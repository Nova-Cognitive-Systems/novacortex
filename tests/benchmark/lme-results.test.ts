/**
 * K.24: acceptance tests for LongMemEval lane coverage, full run and docs.
 *
 * Reads committed files only; no network calls.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const lmeDir = join(repoRoot, 'scripts/benchmark/longmemeval');
const coverageFullPath = join(lmeDir, 'coverage-full.json');
const laneResultPath = join(lmeDir, 'results-substrate-lane.json');
const officialResultPath = join(lmeDir, 'results-substrate-lane-sonnet-5.6.json');
const publishedGpt4oPath = join(lmeDir, 'results-substrate-v131-gpt4o.json');
const docPath = join(repoRoot, 'docs/benchmarks/longmemeval.md');

const EXPECTED_VARIANTS = ['default', 'limit15', 'limit20', 'rerank10', 'rerank15', 'rerank20'] as const;

const ALLOWED_COVERAGE_RECORD_KEYS = new Set([
  'question_id',
  'question_type',
  'abstention',
  'coverage',
  'ingestMs',
  'searchMs',
  'retrievalMode',
  'retrievalHit',
  'contextTokensApprox',
  'totalMs',
  'error',
]);

const ALLOWED_COVERAGE_VARIANT_KEYS = new Set([
  'evidenceSessions',
  'sessionsHit',
  'anySession',
  'allSessions',
  'answerTurns',
  'answerTurnsHit',
  'allAnswerTurns',
  'ranked',
  'returned',
  'contextTokensApprox',
  'searchMs',
]);

const PUBLISHED_HASHES: Record<string, string> = {
  'results-intelligence-knowledge-update.json': 'cb79f600f492b89aac03b883c9689593c6a8fcd60f65a870f6453157d13aa1c9',
  'results-substrate-local-qwen8b.json': 'c0aa7b4495f3636efa391ec868de97d89778f552f70ca34bcf41f5782fb1701b',
  'results-substrate-run1.json': 'fea8de8111bdaf17000c57a5930493f6765ac21764ca6b288407cd0a4370b941',
  'results-substrate-v131-gpt4o.json': '62a863f6b555ecc663c81c7a9899ecc07ad16e55ff59c9bd2f929405cfa3340a',
  'results-substrate-v131-gpt5mini.json': '27081a5bcf4f40084858fe178d70d4b237d9cae706684c777905ad7563542a54',
};

const BASE_HEADLINE_SHA256 = '95c05b7821ac88c7bfbc6898515545ae528072a8dd1d3a23b06bce92fa367aeb';

const ALLOWED_URL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  'arxiv.org',
  'huggingface.co',
  'github.com',
  'novacortex.dev',
  'keepachangelog.com',
  'semver.org',
  'www.youtube.com',
]);

const ABSOLUTE_PATH_RE = /(?:^|[\s"'(`=])(?:\/(?:workspace|home|Users|tmp|var|etc|root|opt|srv)\/|C:\\)/;
const SECRET_RE = /(?:sk-[a-zA-Z0-9_-]{20,}|ghp_[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|openrouter-key|Bearer\s+[A-Za-z0-9._-]{20,})/;
const URL_RE = /(?:https?|wss?):\/\/([^\s/"')`>]+)/gi;

const CATEGORIES = [
  'temporal-reasoning',
  'knowledge-update',
  'multi-session',
  'single-session-user',
  'single-session-assistant',
  'single-session-preference',
] as const;

interface CoverageGroup {
  n: number;
  anySession: number;
  allSessions: number;
  nAnswerTurns: number;
  allAnswerTurns: number;
  answerTurnRecall: number;
  contextTokensApprox: number;
  searchLatencyMs?: { p50: number; p95: number };
}

interface CoverageVariantSummary {
  n: number;
  nAbstention: number;
  overall: CoverageGroup;
  perType: Record<string, CoverageGroup>;
}

interface CoverageFullFile {
  summary: {
    config: Record<string, unknown>;
    n: number;
    errors: number;
    retrievalOnly: boolean;
    coverage: Record<string, CoverageVariantSummary>;
  };
  records: Array<Record<string, unknown>>;
}

interface LaneResultFile {
  summary: {
    config: Record<string, unknown>;
    n: number;
    errors: number;
    accuracy: number;
    perCategory: Record<string, { n: number; accuracy: number }>;
    retrievalRecallAtK: number;
    avgContextTokens: number;
    searchLatencyMs: { p50: number; p95: number };
  };
  records: Array<Record<string, unknown>>;
}

function sha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

function pct1(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function diffPts1(a: number, b: number): string {
  const diff = (a - b) * 100;
  const rounded = Math.abs(diff) < 0.05 ? 0 : diff;
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(1)}`;
}

function extractLaneSection(markdown: string): string {
  const startMarker = '<!-- K24_LANE_START -->';
  const endMarker = '<!-- K24_LANE_END -->';
  const start = markdown.indexOf(startMarker);
  const end = markdown.indexOf(endMarker);
  expect(start, 'missing K24_LANE_START marker in docs/benchmarks/longmemeval.md').toBeGreaterThanOrEqual(0);
  expect(end, 'missing K24_LANE_END marker in docs/benchmarks/longmemeval.md').toBeGreaterThan(start);
  return markdown.slice(start + startMarker.length, end);
}

function extractHeadlineSection(markdown: string): string {
  const match = markdown.match(/## Headline:[\s\S]*?(?=\n## )/);
  expect(match, 'missing ## Headline: section in docs/benchmarks/longmemeval.md').not.toBeNull();
  return match![0];
}

function checkNoUnsafeStrings(value: unknown, pathLabel: string, allowLongKeys: Set<string>): void {
  if (typeof value === 'string') {
    const key = pathLabel.split('.').pop() ?? '';
    if (!allowLongKeys.has(key)) {
      expect(value.length, `string too long at ${pathLabel}`).toBeLessThanOrEqual(160);
    }
    expect(ABSOLUTE_PATH_RE.test(value), `absolute path at ${pathLabel}: ${value.slice(0, 80)}`).toBe(false);
    expect(SECRET_RE.test(value), `secret pattern at ${pathLabel}`).toBe(false);
    for (const match of value.matchAll(URL_RE)) {
      const host = match[1].split(':')[0].toLowerCase();
      expect(ALLOWED_URL_HOSTS.has(host), `disallowed URL host ${host} at ${pathLabel}`).toBe(true);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => checkNoUnsafeStrings(item, `${pathLabel}[${idx}]`, allowLongKeys));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      checkNoUnsafeStrings(v, `${pathLabel}.${k}`, allowLongKeys);
    }
  }
}

function parseMarkdownTableRows(section: string, headingPattern: RegExp): string[][] {
  const headingMatch = section.match(headingPattern);
  expect(headingMatch, `missing heading matching ${headingPattern}`).not.toBeNull();
  const afterHeading = section.slice(headingMatch!.index! + headingMatch![0].length);
  const lines = afterHeading.split('\n');
  const rows: string[][] = [];
  let inTable = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('|')) {
      inTable = true;
      if (/^\|\s*[-:]+/.test(trimmed)) continue;
      rows.push(
        trimmed
          .slice(1, trimmed.endsWith('|') ? -1 : undefined)
          .split('|')
          .map((cell) => cell.trim())
      );
    } else if (inTable) {
      break;
    }
  }
  return rows;
}

function sameReaderPublished(): string[] {
  return Object.keys(PUBLISHED_HASHES).map((file) => {
    const data = JSON.parse(readFileSync(join(lmeDir, file), 'utf8')) as { summary: { config?: { reader?: string } } };
    return data.summary.config?.reader ?? '';
  });
}
describe('K.24 LongMemEval lane coverage, results and documentation', () => {
  it('keeps all five published result files unchanged', () => {
    for (const [file, expectedHash] of Object.entries(PUBLISHED_HASHES)) {
      const content = readFileSync(join(lmeDir, file));
      expect(sha256(content), `published file modified: ${file}`).toBe(expectedHash);
    }
  });

  it('has a valid coverage-full.json with 500 records, expected variants and allowed fields only', () => {
    expect(existsSync(coverageFullPath), 'scripts/benchmark/longmemeval/coverage-full.json is missing').toBe(true);
    const data = JSON.parse(readFileSync(coverageFullPath, 'utf8')) as CoverageFullFile;
    expect(data.summary.n).toBe(500);
    expect(data.summary.errors).toBe(0);
    expect(data.summary.retrievalOnly).toBe(true);
    expect(data.records).toHaveLength(500);

    for (const variant of EXPECTED_VARIANTS) {
      expect(data.summary.coverage[variant], `missing variant summary: ${variant}`).toBeDefined();
      expect(data.summary.coverage[variant].n + data.summary.coverage[variant].nAbstention).toBe(500);
    }

    for (const record of data.records) {
      for (const key of Object.keys(record)) {
        expect(ALLOWED_COVERAGE_RECORD_KEYS.has(key), `unexpected record field: ${key}`).toBe(true);
      }
      const cov = record.coverage as Record<string, Record<string, unknown>>;
      for (const variant of EXPECTED_VARIANTS) {
        expect(cov[variant], `missing variant ${variant} on ${String(record.question_id)}`).toBeDefined();
        for (const vKey of Object.keys(cov[variant])) {
          expect(ALLOWED_COVERAGE_VARIANT_KEYS.has(vKey), `unexpected coverage field: ${vKey}`).toBe(true);
        }
      }
    }

    checkNoUnsafeStrings(data, 'coverage-full', new Set());
  });

  it('matches the coverage table and configuration table in docs/benchmarks/longmemeval.md', () => {
    const md = readFileSync(docPath, 'utf8');
    const laneSection = extractLaneSection(md);
    expect(ABSOLUTE_PATH_RE.test(laneSection), 'absolute path in lane section').toBe(false);
    expect(SECRET_RE.test(laneSection), 'secret pattern in lane section').toBe(false);
    for (const match of laneSection.matchAll(URL_RE)) {
      const host = match[1].split(':')[0].toLowerCase();
      expect(ALLOWED_URL_HOSTS.has(host), `disallowed URL host in lane section: ${host}`).toBe(true);
    }

    const covData = JSON.parse(readFileSync(coverageFullPath, 'utf8')) as CoverageFullFile;
    const covRows = parseMarkdownTableRows(laneSection, /###\s+Full coverage/i);
    expect(covRows.length).toBeGreaterThan(EXPECTED_VARIANTS.length);

    for (const variant of EXPECTED_VARIANTS) {
      const row = covRows.find((r) => r[0].replace(/`/g, '') === variant);
      expect(row, `missing coverage table row for ${variant}`).toBeDefined();
      const s = covData.summary.coverage[variant];
      const ms = s.perType['multi-session'];
      expect(row!.join(' | ')).toContain(pct1(s.overall.anySession));
      expect(row!.join(' | ')).toContain(pct1(s.overall.allSessions));
      expect(row!.join(' | ')).toContain(pct1(s.overall.allAnswerTurns));
      expect(row!.join(' | ')).toContain(pct1(ms.allAnswerTurns));
    }

    const activeConfig = existsSync(laneResultPath)
      ? (JSON.parse(readFileSync(laneResultPath, 'utf8')) as LaneResultFile).summary.config
      : covData.summary.config;
    const cfgRows = parseMarkdownTableRows(laneSection, /###\s+Lane configuration/i);
    const cfgMap = new Map(
      cfgRows.slice(1).map((r) => [r[0].replace(/`/g, ''), r[1].replace(/`/g, '')])
    );

    const requiredConfigKeys = ['mode', 'topk', 'expand', 'rerank', 'protocol', 'judgePrompts', 'eventTime', 'contextOrder'];
    for (const key of requiredConfigKeys) {
      if (activeConfig[key] !== undefined) {
        expect(cfgMap.has(key), `configuration table missing key ${key}`).toBe(true);
        expect(cfgMap.get(key), `configuration table mismatch for ${key}`).toBe(String(activeConfig[key]));
      }
    }
  });

  it('validates results-substrate-lane.json and the headline rule consistently', () => {
    const md = readFileSync(docPath, 'utf8');
    const laneSection = extractLaneSection(md);
    const headlineSection = extractHeadlineSection(md);
    const headlineUnchanged = sha256(headlineSection) === BASE_HEADLINE_SHA256;

    if (!existsSync(laneResultPath)) {
      expect(laneSection.toLowerCase()).toContain('no full run was approved');
      expect(laneSection).not.toMatch(/###\s+Full run accuracy/i);
      expect(headlineUnchanged, 'headline changed without results-substrate-lane.json').toBe(true);
      return;
    }

    const lane = JSON.parse(readFileSync(laneResultPath, 'utf8')) as LaneResultFile;
    const published = JSON.parse(readFileSync(publishedGpt4oPath, 'utf8')) as LaneResultFile;

    expect(lane.summary.n).toBe(500);
    expect(lane.records).toHaveLength(500);
    expect(lane.summary.errors).toBeLessThanOrEqual(5);
    checkNoUnsafeStrings(lane, 'results-substrate-lane', new Set(['hypothesis']));

    const accRows = parseMarkdownTableRows(laneSection, /###\s+Full run accuracy/i);
    const overallRow = accRows.find((r) => /overall/i.test(r[0]));
    expect(overallRow, 'missing overall row in accuracy table').toBeDefined();
    expect(overallRow!.join(' | ')).toContain(pct1(lane.summary.accuracy));
    expect(overallRow!.join(' | ')).toContain(pct1(published.summary.accuracy));
    expect(overallRow!.join(' | ')).toContain(diffPts1(lane.summary.accuracy, published.summary.accuracy));

    for (const cat of CATEGORIES) {
      const row = accRows.find((r) => r[0].replace(/`|\*/g, '').trim() === cat);
      expect(row, `missing accuracy row for ${cat}`).toBeDefined();
      const laneAcc = lane.summary.perCategory[cat].accuracy;
      const pubAcc = published.summary.perCategory[cat].accuracy;
      expect(row!.join(' | ')).toContain(pct1(laneAcc));
      expect(row!.join(' | ')).toContain(pct1(pubAcc));
      expect(row!.join(' | ')).toContain(diffPts1(laneAcc, pubAcc));
    }

    if (!headlineUnchanged) {
      // The current headline is the official Sonnet 5.6 run when that record exists.
      const current = existsSync(officialResultPath)
        ? (JSON.parse(readFileSync(officialResultPath, 'utf8')) as LaneResultFile)
        : lane;
      expect(current.summary.accuracy, 'headline changed below 86.0% overall').toBeGreaterThanOrEqual(0.86);
      for (const cat of CATEGORIES) {
        const laneAcc = current.summary.perCategory[cat].accuracy;
        const pubAcc = published.summary.perCategory[cat].accuracy;
        expect(laneAcc - pubAcc, `headline changed with >2pt drop on ${cat}`).toBeGreaterThanOrEqual(-0.02);
      }
    }
  });
  function cleanCell(cell: string): string {
    return cell.replace(/[`*]/g, '').trim();
  }

  function flattenConfig(value: Record<string, unknown>, prefix = ''): Array<[string, string]> {
    const entries: Array<[string, string]> = [];
    for (const [key, item] of Object.entries(value)) {
      const name = prefix ? `${prefix}.${key}` : key;
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        entries.push(...flattenConfig(item as Record<string, unknown>, name));
      } else {
        entries.push([name, typeof item === 'string' ? item : JSON.stringify(item)]);
      }
    }
    return entries;
  }

  it('checks every value of the public configuration against the configuration table', () => {
    const laneSection = extractLaneSection(readFileSync(docPath, 'utf8'));
    const active = (existsSync(laneResultPath)
      ? JSON.parse(readFileSync(laneResultPath, 'utf8'))
      : JSON.parse(readFileSync(coverageFullPath, 'utf8'))) as LaneResultFile | CoverageFullFile;
    const rows = parseMarkdownTableRows(laneSection, /###\s+Lane configuration/i).slice(1);
    const cfg = new Map(rows.map((row) => [cleanCell(row[0]), cleanCell(row[1])]));
    expect(cfg.size, 'duplicate configuration rows').toBe(rows.length);
    for (const [key, value] of flattenConfig(active.summary.config)) {
      expect(cfg.has(key), `configuration table missing key ${key}`).toBe(true);
      expect(cfg.get(key), `configuration table mismatch for ${key}`).toBe(value);
    }
    const cov = JSON.parse(readFileSync(coverageFullPath, 'utf8')) as {
      summary: { embedding: { model: string }; rerank?: { model: string } };
    };
    expect(cfg.get('embedding model')).toBe(`${cov.summary.embedding.model}, 384 dimensions`);
    expect(cfg.get('reranker model')).toBe(cov.summary.rerank?.model);
    expect(cfg.get('harness commit')).toBe('1170ee4');
  });

  it('checks every cell of the coverage table against coverage-full.json', () => {
    const laneSection = extractLaneSection(readFileSync(docPath, 'utf8'));
    const cov = JSON.parse(readFileSync(coverageFullPath, 'utf8')) as CoverageFullFile & {
      summary: { rerank?: { model: string } };
    };
    const rows = parseMarkdownTableRows(laneSection, /###\s+Full coverage/i);
    const options = cov.summary.config.searchOptions as Record<string, Record<string, unknown>>;
    expect(rows[0]).toEqual([
      'Variant', 'limit', 'reranker', 'Any evidence session', 'Every evidence session',
      'Every answer turn', 'Multi-session, every answer turn', 'Context tokens (mean, approx.)',
      'Search p50 / p95 (ms)',
    ]);
    const expected = Object.entries(cov.summary.coverage).map(([name, summary]) => {
      const o = summary.overall;
      const opt = options[name];
      return [
        name,
        String(opt.limit),
        opt.rerank ? 'local English' : 'off',
        pct1(o.anySession),
        pct1(o.allSessions),
        pct1(o.allAnswerTurns),
        pct1(summary.perType['multi-session'].allAnswerTurns),
        String(o.contextTokensApprox),
        `${o.searchLatencyMs!.p50} / ${o.searchLatencyMs!.p95}`,
      ];
    });
    expect(rows.slice(1).map((row) => row.map(cleanCell))).toEqual(expected);
  });

  it('checks every cell of the accuracy table and labels a comparison with a different reader', () => {
    const laneSection = extractLaneSection(readFileSync(docPath, 'utf8'));
    if (!existsSync(laneResultPath)) return;
    const lane = JSON.parse(readFileSync(laneResultPath, 'utf8')) as LaneResultFile;
    const published = JSON.parse(readFileSync(publishedGpt4oPath, 'utf8')) as LaneResultFile;
    const rows = parseMarkdownTableRows(laneSection, /###\s+Full run accuracy/i);
    expect(rows[0]).toEqual([
      'Metric',
      `Lane (${String(lane.summary.config.reader)})`,
      `Published v1.3.1 (${String(published.summary.config.reader)}, different reader)`,
      'Difference (points, not like-for-like)',
    ]);
    expect(sameReaderPublished().filter((reader) => reader === lane.summary.config.reader)).toEqual([]);
    expect(laneSection).toContain('No published full run uses the same reader as the lane run');

    const share = (name: string, a: number, b: number): string[] => [name, pct1(a), pct1(b), diffPts1(a, b)];
    const expected: string[][] = [
      share('overall', lane.summary.accuracy, published.summary.accuracy),
      ...CATEGORIES.map((cat) => share(cat, lane.summary.perCategory[cat].accuracy, published.summary.perCategory[cat].accuracy)),
      share('retrieval recall (session)', lane.summary.retrievalRecallAtK, published.summary.retrievalRecallAtK),
      ['mean context tokens', String(lane.summary.avgContextTokens), String(published.summary.avgContextTokens), ''],
      [
        'search latency p50 / p95 (ms)',
        `${lane.summary.searchLatencyMs.p50} / ${lane.summary.searchLatencyMs.p95}`,
        `${published.summary.searchLatencyMs.p50} / ${published.summary.searchLatencyMs.p95}`,
        '',
      ],
    ];
    expect(rows.slice(1).map((row) => row.map(cleanCell))).toEqual(expected);

    const abstention = (data: LaneResultFile): string => {
      const records = data.records.filter((r) => String(r.question_id).endsWith('_abs'));
      return `${records.filter((r) => r.correct).length}/${records.length}`;
    };
    expect(laneSection).toContain(
      `Abstention: lane ${abstention(lane)}, published v1.3.1 (different reader) ${abstention(published)}.`,
    );
    const tokens = (lane.summary as unknown as { tokens: Record<'reader' | 'judge', { in: number; out: number }> }).tokens;
    expect(laneSection).toContain(
      `Token counters of the lane run: reader ${tokens.reader.in} input and ${tokens.reader.out} output; judge ${tokens.judge.in} input and ${tokens.judge.out} output.`,
    );
  });

  it('does not print accuracy numbers of runs without a committed result file', () => {
    const laneSection = extractLaneSection(readFileSync(docPath, 'utf8'));
    expect(laneSection).not.toMatch(/Old config, (equivalence|official) judge/i);
    for (const paragraph of laneSection.split(/\n\s*\n/)) {
      if (/K\.21 mini|K\.22 pair|old-config rerun/i.test(paragraph)) {
        const prose = paragraph;
        expect(prose, 'accuracy of an uncommitted run').not.toMatch(/\d+(?:\.\d+)?\s*(?:percent|%)|\b\d+\/\d+\b/);
        expect(paragraph).toContain('not committed');
      }
    }
  });

  it('does not state outcomes or token counters of uncommitted runs in the documentation', () => {
    const laneSection = extractLaneSection(readFileSync(docPath, 'utf8'));
    const readme = readFileSync(join(lmeDir, 'README.md'), 'utf8');
    const readmeStart = readme.indexOf('## Lane configuration (K.24)');
    expect(readmeStart).toBeGreaterThanOrEqual(0);
    const changelog = readFileSync(join(repoRoot, 'CHANGELOG.md'), 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('- LongMemEval retrieval lane (K.18 to K.24)'));
    expect(changelog).toHaveLength(1);
    const documents = [laneSection, readme.slice(readmeStart), changelog[0]];
    for (const document of documents) {
      expect(document).not.toMatch(/\bK\.21 mini|\bK\.22 pair|\bmini (?:set|check|run)|old[- ]config(?:uration)?|old configuration|regrad|non-committed|not committed/i);
      expect(document).not.toMatch(/chronological order did not|based on that check|10 tokens and a verdict/i);
      for (const counter of ['3348582', '113475', '90882', '97828', '468338', '20606', '18895', '697805', '24221', '20259', '710231', '23424', '19628']) {
        expect(document).not.toContain(counter);
      }
    }
  });
});

describe('Official LongMemEval_S result with the claude-sonnet-5.6 reader', () => {
  interface Official extends LaneResultFile {
    summary: LaneResultFile['summary'] & {
      tokens: { reader: { in: number; out: number }; judge: { in: number; out: number } };
    };
  }
  const read = (path: string): Official => JSON.parse(readFileSync(path, 'utf8')) as Official;
  const clean = (v: string): string => v.replace(/[`*]/g, '').trim();
  const section = (): string => {
    const md = readFileSync(docPath, 'utf8');
    const start = md.indexOf('## Official full run (claude-sonnet-5.6 reader)');
    expect(start).toBeGreaterThanOrEqual(0);
    return md.slice(start);
  };

  it('records the full run and keeps the K.24 result as the previous entry', () => {
    const current = read(officialResultPath);
    const previous = read(laneResultPath);
    expect(current.summary.n).toBe(500);
    expect(current.records).toHaveLength(500);
    expect(new Set(current.records.map((r) => r.question_id)).size).toBe(500);
    expect(current.summary.errors).toBe(0);
    expect(current.records.filter((r) => r.error)).toHaveLength(0);
    const correct = current.records.filter((r) => r.correct).length;
    expect(correct).toBe(452);
    expect(current.summary.accuracy).toBe(correct / 500);
    expect(previous.summary.accuracy).toBe(411 / 500);
    expect(sha256(readFileSync(laneResultPath))).toBe('6e87b8680b8b3663a3ac9243f841bea4ef508609b5145f50f7efc74ff18d0ea8');
    expect(current.summary.config).toMatchObject({
      mode: 'substrate',
      topk: 20,
      expand: 2,
      rerank: 'local',
      reader: 'anthropic/claude-sonnet-5.6',
      judge: 'anthropic/claude-sonnet-4.5',
      readerMaxTokens: 8000,
      providerZdr: 'on',
      protocol: 'v2',
      judgePrompts: 'official',
      eventTime: 'on',
      contextOrder: 'rank',
    });
    checkNoUnsafeStrings(current, 'results-substrate-lane-sonnet-5.6', new Set(['hypothesis']));
  });

  it('documents the official headline, configuration, accuracy and token counters', () => {
    const current = read(officialResultPath);
    const previous = read(laneResultPath);
    const headline = extractHeadlineSection(readFileSync(docPath, 'utf8'));
    const sec = section();
    expect(headline.split('\n')[0]).toContain(pct1(current.summary.accuracy));
    expect(headline.split('\n')[0]).toContain('claude-sonnet-5.6');
    expect(headline).toContain('452/500 = 90.4%');
    expect(headline).toContain('411/500 = 82.2%');
    expect(sec).toContain('452/500 = 90.4%');

    const cfg = new Map(parseMarkdownTableRows(sec, /###\s+Official run configuration/).slice(1).map((r) => [clean(r[0]), clean(r[1])]));
    const check = (value: Record<string, unknown>, prefix = ''): void => {
      for (const [key, item] of Object.entries(value)) {
        const name = prefix ? prefix + '.' + key : key;
        if (item !== null && typeof item === 'object') check(item as Record<string, unknown>, name);
        else expect(cfg.get(name), 'configuration mismatch for ' + name).toBe(typeof item === 'string' ? item : JSON.stringify(item));
      }
    };
    check(current.summary.config);
    expect(cfg.get('harness commit')).toBe('24bfb56');

    const rows = parseMarkdownTableRows(sec, /###\s+Official run accuracy/);
    const get = (name: string): string[] => (rows.find((r) => clean(r[0]) === name) ?? []).map(clean);
    const a = current.summary;
    const b = previous.summary;
    const share = (name: string, x: number, y: number): string[] => [name, pct1(x), pct1(y), diffPts1(x, y)];
    expect(get('overall')).toEqual(share('overall', a.accuracy, b.accuracy));
    expect(get('retrieval recall (session)')).toEqual(share('retrieval recall (session)', a.retrievalRecallAtK, b.retrievalRecallAtK));
    for (const cat of CATEGORIES) {
      const x = a.perCategory[cat];
      const y = b.perCategory[cat];
      expect(get(cat)).toEqual(share(cat, x.accuracy, y.accuracy));
      const count = (d: Official): number => d.records.filter((r) => r.question_type === cat && r.correct).length;
      expect(count(current) / x.n).toBe(x.accuracy);
      expect(sec).toContain('| ' + [cat, x.n, count(current), count(previous)].join(' | ') + ' |');
      expect(headline).toContain('| ' + cat + ' | ' + pct1(x.accuracy) + ' (' + count(current) + '/' + x.n + ')');
    }
    const abs = (d: Official): string => {
      const rs = d.records.filter((r) => r.abstention);
      return rs.filter((r) => r.correct).length + '/' + rs.length;
    };
    expect(sec).toContain('Abstention: official lane ' + abs(current) + ', previous K.24 ' + abs(previous) + '.');
    expect(sec).toContain('Errors: ' + a.errors + '.');
    const t = a.tokens;
    const line = 'Token counters of the official lane run: reader ' + t.reader.in + ' input and ' + t.reader.out + ' output; judge ' + t.judge.in + ' input and ' + t.judge.out + ' output.';
    expect(sec).toContain(line);
    expect(headline).toContain(line);
    expect(ABSOLUTE_PATH_RE.test(sec)).toBe(false);
    expect(SECRET_RE.test(sec)).toBe(false);

    const readme = readFileSync(join(lmeDir, 'README.md'), 'utf8');
    expect(readme).toContain('Current official result: **452/500 = 90.4%**');
    expect(readme).toContain('results-substrate-lane-sonnet-5.6.json');
  });
});
