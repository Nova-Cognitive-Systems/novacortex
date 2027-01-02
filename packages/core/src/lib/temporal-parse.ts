/**
 * Deterministic temporal normalization for text queries — no LLM, no locale
 * service. Recognizes a small, unambiguous set of English time expressions
 * and maps them to a time window. Anything it does not positively recognize
 * is left untouched.
 *
 * Point expressions ("yesterday", "last Saturday", "two months ago") carry
 * both a lower and an upper bound. Range expressions ("last week") keep the
 * historical lower bound only, so existing `parseTemporal` callers stay
 * compatible.
 */

export interface ParsedTemporal {
  /** Lower bound derived from the expression (inclusive). */
  createdAfter?: Date;
  /** Upper bound derived from a point expression (exclusive). */
  createdBefore?: Date;
  /** Calendar dates (`YYYY/MM/DD`) the expression resolves to, for query expansion. */
  dateTokens?: string[];
  /** The query with the recognized expression removed (never empty). */
  cleaned: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const WEEKDAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

const WORD_NUMBERS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

const startOfUtcDay = (d: Date): Date =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

const startOfLocalDay = (d: Date): Date => {
  const out = new Date(d);
  out.setHours(0, 0, 0, 0);
  return out;
};

const addUtcDays = (d: Date, days: number): Date => new Date(d.getTime() + days * DAY_MS);

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

/** `YYYY/MM/DD` of an instant, in UTC. Matches the LongMemEval date prefix. */
export function utcDateToken(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}`;
}

function dateTokensBetween(after: Date, before: Date): string[] {
  const tokens: string[] = [];
  let cursor = startOfUtcDay(after);
  const end = before.getTime();
  // Cap the expansion so a wide range cannot flood the lexical query.
  while (cursor.getTime() < end && tokens.length < 7) {
    tokens.push(utcDateToken(cursor));
    cursor = addUtcDays(cursor, 1);
  }
  return tokens;
}

function parseCount(raw: string): number | null {
  if (/^\d{1,3}$/.test(raw)) return parseInt(raw, 10);
  const word = WORD_NUMBERS[raw.toLowerCase()];
  return word ?? null;
}

function addUtcMonths(d: Date, months: number): Date {
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + months;
  const day = d.getUTCDate();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, lastDay), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
}

interface Rule {
  pattern: RegExp;
  apply: (now: Date, match: RegExpMatchArray) => Omit<ParsedTemporal, 'cleaned'> | null;
}

const RULES: Rule[] = [
  {
    pattern: /\blast\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i,
    apply: (now, match) => {
      const weekday = WEEKDAYS[match[1]!.toLowerCase()];
      if (weekday === undefined) return null;
      const today = startOfUtcDay(now);
      const delta = (today.getUTCDay() - weekday + 7) % 7 || 7;
      const day = addUtcDays(today, -delta);
      const before = addUtcDays(day, 1);
      return { createdAfter: day, createdBefore: before, dateTokens: [utcDateToken(day)] };
    },
  },
  {
    pattern: /\b(?:(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+)?(days?|weeks?|months?)\s+ago\b/i,
    apply: (now, match) => {
      const count = match[1] ? parseCount(match[1]) : 1;
      if (count === null || count <= 0) return null;
      const unit = match[2]!.toLowerCase();
      let target: Date;
      if (unit.startsWith('day')) target = addUtcDays(startOfUtcDay(now), -count);
      else if (unit.startsWith('week')) target = addUtcDays(startOfUtcDay(now), -count * 7);
      else target = startOfUtcDay(addUtcMonths(now, -count));
      // One day of slack on each side: "two months ago" is rarely an exact midnight.
      const after = addUtcDays(target, -1);
      const before = addUtcDays(target, 2);
      return { createdAfter: after, createdBefore: before, dateTokens: dateTokensBetween(after, before) };
    },
  },
  {
    pattern: /\btoday\b/i,
    apply: (now) => {
      const day = startOfUtcDay(now);
      return { createdAfter: day, createdBefore: addUtcDays(day, 1), dateTokens: [utcDateToken(day)] };
    },
  },
  {
    pattern: /\byesterday\b/i,
    apply: (now) => {
      const today = startOfUtcDay(now);
      const day = addUtcDays(today, -1);
      return { createdAfter: day, createdBefore: today, dateTokens: [utcDateToken(day)] };
    },
  },
  {
    pattern: /\b(?:in the |within the )?last (\d{1,3}) days?\b/i,
    apply: (now, match) => ({ createdAfter: new Date(now.getTime() - parseInt(match[1]!, 10) * DAY_MS) }),
  },
  {
    pattern: /\b(?:in the |within the )?last week\b/i,
    apply: (now) => ({ createdAfter: new Date(now.getTime() - 7 * DAY_MS) }),
  },
  {
    pattern: /\b(?:in the |within the )?past week\b/i,
    apply: (now) => ({ createdAfter: new Date(now.getTime() - 7 * DAY_MS) }),
  },
  {
    pattern: /\bthis week\b/i,
    apply: (now) => ({ createdAfter: new Date(startOfLocalDay(now).getTime() - ((now.getDay() + 6) % 7) * DAY_MS) }),
  },
  {
    pattern: /\b(?:in the |within the )?(?:last|past) few months\b/i,
    apply: (now) => ({ createdAfter: new Date(now.getTime() - 90 * DAY_MS) }),
  },
  {
    pattern: /\b(?:in the |within the )?last month\b/i,
    apply: (now) => ({ createdAfter: new Date(now.getTime() - 30 * DAY_MS) }),
  },
  {
    pattern: /\b(?:in the |within the )?past month\b/i,
    apply: (now) => ({ createdAfter: new Date(now.getTime() - 30 * DAY_MS) }),
  },
  {
    pattern: /\bthis month\b/i,
    apply: (now) => ({ createdAfter: new Date(now.getFullYear(), now.getMonth(), 1) }),
  },
  {
    pattern: /\b(?:in the |within the )?last year\b/i,
    apply: (now) => ({ createdAfter: new Date(now.getTime() - 365 * DAY_MS) }),
  },
  {
    pattern: /\brecently\b/i,
    apply: (now) => ({ createdAfter: new Date(now.getTime() - 14 * DAY_MS) }),
  },
];

/**
 * Extract a temporal window from a query. Returns the original query
 * unchanged when no expression is recognized. Only the FIRST match is applied.
 *
 * The historical `N days ago` rule stays a lower bound of `now - N days` so
 * existing `parseTemporal` callers keep their filter. Point expressions that
 * name a calendar day also set `createdBefore` and `dateTokens`.
 */
export function parseTemporalQuery(query: string, now: Date = new Date()): ParsedTemporal {
  // Dedicated "N days ago" stays first among the old numeric rules and keeps
  // the historical lower bound. The newer unit-aware "ago" rule sits above
  // it and would otherwise steal "10 days ago". Handle the historical form
  // before the new rule when the unit is days and the count is digits.
  const historicalDaysAgo = query.match(/\b(\d{1,3}) days? ago\b/i);
  const newerAgo = query.match(/\b(?:(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+)?(days?|weeks?|months?)\s+ago\b/i);
  const weekday = query.match(/\blast\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);

  if (weekday) {
    const applied = RULES[0]!.apply(now, weekday);
    if (applied) {
      const cleaned = query.replace(RULES[0]!.pattern, ' ').replace(/\s+/g, ' ').trim();
      return { ...applied, cleaned: cleaned.length > 0 ? cleaned : query };
    }
  }

  if (newerAgo && !(historicalDaysAgo && newerAgo[2]!.toLowerCase().startsWith('day') && /^\d{1,3}$/.test(historicalDaysAgo[1]!))) {
    const applied = RULES[1]!.apply(now, newerAgo);
    if (applied) {
      const cleaned = query.replace(RULES[1]!.pattern, ' ').replace(/\s+/g, ' ').trim();
      return { ...applied, cleaned: cleaned.length > 0 ? cleaned : query };
    }
  }

  for (const rule of RULES.slice(2)) {
    const match = query.match(rule.pattern);
    if (!match) continue;
    const applied = rule.apply(now, match);
    if (!applied) continue;
    const cleaned = query.replace(rule.pattern, ' ').replace(/\s+/g, ' ').trim();
    return {
      ...applied,
      cleaned: cleaned.length > 0 ? cleaned : query,
    };
  }

  // Historical "N days ago": lower bound only, plus a date token for boost.
  if (historicalDaysAgo) {
    const count = parseInt(historicalDaysAgo[1]!, 10);
    const createdAfter = new Date(now.getTime() - count * DAY_MS);
    const target = addUtcDays(startOfUtcDay(now), -count);
    const cleaned = query.replace(/\b(\d{1,3}) days? ago\b/i, ' ').replace(/\s+/g, ' ').trim();
    return {
      createdAfter,
      dateTokens: [utcDateToken(target)],
      cleaned: cleaned.length > 0 ? cleaned : query,
    };
  }

  return { cleaned: query };
}

/** True when `instant` lies in `[after, before)`. Missing bounds are open. */
export function inTemporalWindow(instant: Date, window: { createdAfter?: Date; createdBefore?: Date }): boolean {
  const ms = instant.getTime();
  if (window.createdAfter && ms < window.createdAfter.getTime()) return false;
  if (window.createdBefore && ms >= window.createdBefore.getTime()) return false;
  return true;
}
