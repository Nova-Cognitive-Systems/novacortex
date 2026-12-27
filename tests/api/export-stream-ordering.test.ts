/**
 * The NDJSON export holds every memory exactly once while the namespace
 * changes. The route reads 200 records per page, so 450 memories cross two
 * page boundaries. The change is made through the REST API at each of them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acquireSurrealHandle, embeddedSurrealUrl } from '@novacortex/core';
import { createMemory, restClient, type RestClient } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';

const PAGE_SIZE = 200;
const TOTAL = 450;
const SEED_CHUNK = 25;
const SCENARIO_TIMEOUT_MS = 120_000;

let server: ShellServer;
let rest: RestClient;

beforeAll(async () => {
  server = await startShellServer({ license: 'enterprise' });
  rest = restClient(server);
}, SCENARIO_TIMEOUT_MS);

afterAll(async () => {
  await server?.stop();
});

type Query = (statement: string, bindings?: Record<string, unknown>) => PromiseLike<unknown[]>;

interface Line {
  id: { id: string; namespace: string };
  invalidatedAt?: string | null;
  relations: unknown[];
}

interface Boundary {
  /** Ids of the page just read. */
  page: string[];
  /** Stored ids the export has not read yet, ascending. */
  pending: string[];
}

/** The shared connection of the test shell. */
function shellStore() {
  return acquireSurrealHandle({
    url: embeddedSurrealUrl(server.dataDir),
    user: 'root',
    pass: 'root',
    namespace: 'novacortex',
    database: 'main',
  });
}

/**
 * Runs one export and calls `change` after every full page, before the route
 * gets the rows. `change` returns how many records it touched.
 */
async function exportWithChanges<T>(
  namespace: string,
  run: () => Promise<T>,
  change: (boundary: Boundary) => Promise<number>,
): Promise<{ result: T; pageReads: number; changes: number }> {
  const handle = await shellStore();
  const db = handle.db as unknown as { query: Query };
  const original = db.query;
  const query: Query = (statement, bindings) => original.call(handle.db, statement, bindings);
  const seen = new Set<string>();
  let changing = false;
  let pageReads = 0;
  let changes = 0;

  const readPage = async (statement: string, bindings?: Record<string, unknown>): Promise<unknown[]> => {
    const reply = await query(statement, bindings);
    const page = (reply[0] as Array<{ memoryId: string }>).map((row) => row.memoryId);
    pageReads += 1;
    for (const id of page) seen.add(id);
    if (page.length === PAGE_SIZE) {
      changing = true;
      try {
        const pending = (await storedIds(namespace, query)).filter((id) => !seen.has(id));
        changes += await change({ page, pending });
      } finally {
        changing = false;
      }
    }
    return reply;
  };

  db.query = (statement, bindings) => {
    const isPageRead = !changing
      && statement.trimStart().startsWith('SELECT * FROM memories')
      && statement.includes('LIMIT $limit')
      && Object.values(bindings ?? {}).includes(namespace);
    return isPageRead ? readPage(statement, bindings) : query(statement, bindings);
  };
  try {
    const result = await run();
    return { result, pageReads, changes };
  } finally {
    db.query = original;
    await handle.release();
  }
}

/** Ids in the store, ascending, read without the export path. */
async function storedIds(namespace: string, query?: Query): Promise<string[]> {
  const statement = 'SELECT VALUE memoryId FROM memories WHERE namespace = $namespace';
  if (query) return ((await query(statement, { namespace }))[0] as string[]).sort();
  const handle = await shellStore();
  try {
    const reply = await handle.db.query<[string[]]>(statement, { namespace });
    return reply[0].sort();
  } finally {
    await handle.release();
  }
}

async function seed(namespace: string, total: number): Promise<string[]> {
  const ids: string[] = [];
  for (let start = 0; start < total; start += SEED_CHUNK) {
    const size = Math.min(SEED_CHUNK, total - start);
    ids.push(...await Promise.all(Array.from({ length: size }, (_, index) => (
      createMemory(rest, namespace, `synthetic memory ${start + index} of ${namespace}`)
    ))));
  }
  return ids;
}

async function patch(namespace: string, id: string, body: Record<string, unknown>): Promise<void> {
  const reply = await rest('PATCH', `/memories/${namespace}/${id}`, { body });
  if (reply.status !== 200) throw new Error(`update failed with ${reply.status}: ${reply.text}`);
}

async function stream(namespace: string): Promise<Line[]> {
  const reply = await rest('GET', `/memories/export/${namespace}/stream`);
  expect(reply.status).toBe(200);
  expect(reply.headers.get('content-type')).toContain('application/x-ndjson');
  expect(reply.text.endsWith('\n')).toBe(true);
  return reply.text.slice(0, -1).split('\n').map((line) => JSON.parse(line) as Line);
}

function difference(actual: readonly string[], expected: readonly string[]) {
  const seen = new Set(actual);
  const wanted = new Set(expected);
  return {
    missing: expected.filter((id) => !seen.has(id)),
    repeated: actual.filter((id, index) => actual.indexOf(id) !== index),
    unknown: actual.filter((id) => !wanted.has(id)),
  };
}

const COMPLETE = { missing: [], repeated: [], unknown: [] };

const idsOf = (lines: readonly Line[]): string[] => lines.map((line) => line.id.id);

describe('GET /memories/export/:namespace/stream', () => {
  it('holds every memory exactly once while the salience changes between two pages', async () => {
    const ns = 'stream_salience';
    await seed(ns, TOTAL);

    const { result, pageReads, changes } = await exportWithChanges(ns, () => stream(ns), async ({ page, pending }) => {
      const lowered = page.slice(0, 5);
      const raised = pending.slice(0, 5);
      for (const id of lowered) await patch(ns, id, { salience: 1 });
      for (const id of raised) await patch(ns, id, { salience: 9 });
      return lowered.length + raised.length;
    });

    expect(pageReads).toBeGreaterThanOrEqual(3);
    expect(changes).toBeGreaterThan(0);
    expect(difference(idsOf(result), await storedIds(ns))).toEqual(COMPLETE);
    expect(result).toHaveLength(TOTAL);
  }, SCENARIO_TIMEOUT_MS);

  it('returns the lines in strictly ascending order of the memory id', async () => {
    const ns = 'stream_order';
    const seeded = await seed(ns, TOTAL);
    for (const [index, id] of seeded.slice(0, 10).entries()) await patch(ns, id, { salience: index });

    const ids = idsOf(await stream(ns));

    expect(ids).toHaveLength(TOTAL);
    expect(ids.every((id, index) => index === 0 || ids[index - 1]! < id)).toBe(true);
  }, SCENARIO_TIMEOUT_MS);

  it('contains an invalidated memory and nothing of a second namespace', async () => {
    const ns = 'stream_content';
    const other = 'stream_content_other';
    const [superseded] = await seed(ns, 3);
    await seed(other, 3);
    await patch(ns, superseded!, { invalidatedAt: new Date().toISOString() });

    const lines = await stream(ns);

    expect(difference(idsOf(lines), await storedIds(ns))).toEqual(COMPLETE);
    expect(lines).toHaveLength(3);
    expect(lines.every((line) => line.id.namespace === ns)).toBe(true);
    expect(typeof lines.find((line) => line.id.id === superseded)?.invalidatedAt).toBe('string');
  }, SCENARIO_TIMEOUT_MS);

  it('writes an empty relations list, also for a relation into another namespace', async () => {
    const ns = 'stream_relations';
    const other = 'stream_relations_other';
    const [from, inside] = await seed(ns, 2);
    const [outside] = await seed(other, 1);
    for (const [toMemoryId, toNamespace] of [[inside, ns], [outside, other]]) {
      const reply = await rest('POST', '/memories/relations', {
        body: { fromMemoryId: from, fromNamespace: ns, toMemoryId, toNamespace, relationType: 'related_to' },
      });
      expect(reply.status).toBe(201);
    }

    const lines = await stream(ns);

    expect(lines).toHaveLength(2);
    expect(lines.map((line) => line.relations)).toEqual([[], []]);
    expect(JSON.stringify(lines)).not.toContain(outside);
  }, SCENARIO_TIMEOUT_MS);
});
