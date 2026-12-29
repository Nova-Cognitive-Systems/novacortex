/**
 * Session dates and the reader context of the LongMemEval harness.
 *
 *   parseSessionDate      a session date of the data set as an instant
 *   rankContext           the returned memories in the order of the search
 *   chronologicalContext  the returned memories as a timeline
 *   buildContext          one of the two, by name
 *
 * A context builder gets the returned memories and nothing else.
 */

/** The values of `--context-order`. */
export const CONTEXT_ORDERS = ['rank', 'chronological'];

const SESSION_DATE = /^\s*(\d{4})\/(\d{2})\/(\d{2})(?:\s+\([A-Za-z]{2,9}\.?\))?\s+(\d{2}):(\d{2})\s*$/;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (value, width = 2) => String(value).padStart(width, '0');

/**
 * A session date of the data set, `2023/05/20 (Sat) 02:21`, as an instant.
 * The weekday is optional and is not compared with the date. The data set
 * names no time zone; the date is read as UTC. Returns `null` for everything
 * else, also for a day or a time that does not exist.
 */
export function parseSessionDate(text) {
  if (typeof text !== 'string') return null;
  const match = SESSION_DATE.exec(text);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  if (hour > 23 || minute > 59) return null;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
  // Date.UTC carries a day that does not exist into the next month.
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

/** An instant in the form of the data set, in UTC: the inverse of `parseSessionDate`. */
function formatSessionDate(ms) {
  const date = new Date(ms);
  return `${pad(date.getUTCFullYear(), 4)}/${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())} (${WEEKDAYS[date.getUTCDay()]}) ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

/** Milliseconds of a Date, or of a date string as a JSON file carries it; NaN for everything else. */
function timeOf(value) {
  if (value instanceof Date) return value.getTime();
  return typeof value === 'string' ? new Date(value).getTime() : Number.NaN;
}

/**
 * The event time of a memory: its source time, unless that is the time the
 * memory was created. The store writes the time of the create as the source
 * time of a memory that is stored without one; that says when the turn was
 * stored and not when it took place. NaN when there is no event time.
 */
function eventTimeOf(memory) {
  const source = timeOf(memory?.metadata?.source?.timestamp);
  return source === timeOf(memory?.createdAt) ? Number.NaN : source;
}

/** Each returned memory once, at the place it first has in the rank. */
function distinctMemories(results) {
  const seen = new Set();
  const memories = [];
  for (const result of results) {
    const memory = result.memory;
    const key = memory.id?.id === undefined ? `content\0${memory.content}` : `id\0${memory.id.namespace ?? ''}\0${memory.id.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    memories.push(memory);
  }
  return memories;
}

/**
 * The context in the order of the search: the ranked page first, the
 * neighbour turns after it, each memory as one numbered block. This is the
 * string the harness built before it had a second order; it must not change
 * by a byte.
 */
export function rankContext(results) {
  return results
    .map((r, i) => `[${i + 1}] ${r.memory.content}`)
    .join('\n');
}

/**
 * The context as a timeline. The returned memories are grouped by session.
 * Sessions with an event time come first, oldest first; two sessions with the
 * same time keep their rank order. Sessions without an event time and
 * memories without a session follow in rank order. Inside a session the turns
 * are in the order they were stored. Each group starts with one header line;
 * each memory is one numbered block, as in the rank order. A memory that is
 * returned twice appears once. No memory is left out and no text is cut.
 */
export function chronologicalContext(results) {
  const groups = [];
  const bySession = new Map();
  distinctMemories(results).forEach((memory, position) => {
    const sessionId = memory.metadata?.source?.sessionId;
    const hasSession = typeof sessionId === 'string' && sessionId.length > 0;
    const key = hasSession ? `${memory.id?.namespace ?? ''}\0${sessionId}` : null;
    let group = key === null ? undefined : bySession.get(key);
    if (!group) {
      group = { hasSession, time: Number.NaN, turns: [] };
      groups.push(group);
      if (key !== null) bySession.set(key, group);
    }
    const time = eventTimeOf(memory);
    if (!Number.isNaN(time) && !(group.time <= time)) group.time = time;
    const created = timeOf(memory.createdAt);
    group.turns.push({ memory, position, created: Number.isNaN(created) ? Infinity : created });
  });

  // Array.prototype.sort is stable: what compares equal keeps its rank order.
  const dated = groups.filter((group) => group.hasSession && !Number.isNaN(group.time));
  dated.sort((a, b) => a.time - b.time);
  const rest = groups.filter((group) => !dated.includes(group));

  const lines = [];
  let session = 0;
  let block = 0;
  for (const group of [...dated, ...rest]) {
    if (group.hasSession) {
      session += 1;
      lines.push(`=== Session ${session}: ${Number.isNaN(group.time) ? 'no date' : formatSessionDate(group.time)} ===`);
    } else {
      lines.push('=== No session ===');
    }
    group.turns.sort((a, b) => (a.created === b.created ? a.position - b.position : a.created - b.created));
    for (const turn of group.turns) {
      block += 1;
      lines.push(`[${block}] ${turn.memory.content}`);
    }
  }
  return lines.join('\n');
}

/** The context for one value of `--context-order`. */
export function buildContext(results, order) {
  if (order === 'rank') return rankContext(results);
  if (order === 'chronological') return chronologicalContext(results);
  throw new Error(`unknown context order ${order}`);
}
