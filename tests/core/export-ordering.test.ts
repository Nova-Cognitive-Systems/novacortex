/**
 * An export is complete and free of duplicates while the namespace changes.
 * The pager reads 1,000 records per page, so 2,101 memories cross two page
 * boundaries. Each scenario makes its change exactly at these boundaries.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MemoryService,
  MemoryType,
  RelationType,
  acquireSurrealHandle,
  embeddedSurrealUrl,
  type Memory,
} from '../../packages/core/src/index.js';
import { runMemoryDecay } from '../../packages/shell/src/services/decay.js';

const PAGE_SIZE = 1000;
const TOTAL = 2101;
const SEED_CHUNK = 50;
const SCENARIO_TIMEOUT_MS = 120_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const dataDir = mkdtempSync(join(tmpdir(), 'nc-export-ordering-'));
const connection = {
  url: embeddedSurrealUrl(dataDir),
  user: 'root',
  pass: 'root',
  namespace: 'memory',
  database: 'stack',
};

let service: MemoryService;

beforeAll(async () => {
  service = new MemoryService({
    surrealdb: connection,
    vectorStore: { kind: 'surreal' },
    embedding: { useEnvFallback: false },
  });
  await service.connect();
});

afterAll(async () => {
  await service?.disconnect();
  rmSync(dataDir, { recursive: true, force: true });
});

type Query = (statement: string, bindings?: Record<string, unknown>) => PromiseLike<unknown[]>;

interface Boundary {
  /** Ids the export has read so far, in the order of the reads. */
  exported: string[];
  /** Ids of the page just read. */
  page: string[];
  /** Stored ids the export has not read yet, ascending. */
  pending: string[];
}

/**
 * Runs one export and calls `change` after every full page, before the export
 * gets the rows. `change` returns how many records it touched.
 */
async function exportWithChanges<T>(
  namespace: string,
  run: () => Promise<T>,
  change: (boundary: Boundary) => Promise<number>,
): Promise<{ result: T; pageReads: number; changes: number }> {
  const handle = await acquireSurrealHandle(connection);
  const db = handle.db as unknown as { query: Query };
  const original = db.query;
  const query: Query = (statement, bindings) => original.call(handle.db, statement, bindings);
  const exported: string[] = [];
  let changing = false;
  let pageReads = 0;
  let changes = 0;

  const readPage = async (statement: string, bindings?: Record<string, unknown>): Promise<unknown[]> => {
    const reply = await query(statement, bindings);
    const page = (reply[0] as Array<{ memoryId: string }>).map((row) => row.memoryId);
    pageReads += 1;
    exported.push(...page);
    if (page.length === PAGE_SIZE) {
      changing = true;
      try {
        const seen = new Set(exported);
        const pending = (await storedIds(namespace, query)).filter((id) => !seen.has(id));
        changes += await change({ exported: [...exported], page, pending });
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
  const handle = await acquireSurrealHandle(connection);
  try {
    const reply = await handle.db.query<[string[]]>(statement, { namespace });
    return reply[0].sort();
  } finally {
    await handle.release();
  }
}

async function seed(
  namespace: string,
  options: { total?: number; fields?: (index: number) => { salience?: number; decayRate?: number } } = {},
): Promise<Memory[]> {
  const total = options.total ?? TOTAL;
  const memories: Memory[] = [];
  for (let start = 0; start < total; start += SEED_CHUNK) {
    const size = Math.min(SEED_CHUNK, total - start);
    memories.push(...await Promise.all(Array.from({ length: size }, (_, index) => service.createMemory({
      content: `synthetic memory ${start + index} of ${namespace}`,
      memoryType: MemoryType.SEMANTIC,
      namespace,
      salience: 5,
      ...options.fields?.(start + index),
    }))));
  }
  return memories;
}

/** Moves exported records to the end of the salience order and unread ones to its start. */
function reorderBySalience(namespace: string): (boundary: Boundary) => Promise<number> {
  return async ({ page, pending }) => {
    const lowered = page.slice(0, 10);
    const raised = pending.slice(0, 10);
    for (const id of lowered) await service.updateMemory({ id, namespace }, { salience: 1 });
    for (const id of raised) await service.updateMemory({ id, namespace }, { salience: 9 });
    return lowered.length + raised.length;
  };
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

function isStrictlyAscending(ids: readonly string[]): boolean {
  return ids.every((id, index) => index === 0 || ids[index - 1]! < id);
}

const idsOf = (memories: readonly Memory[]): string[] => memories.map((memory) => memory.id.id);

async function pmfIds(namespace: string): Promise<string[]> {
  return (await service.exportNamespacePMF(namespace)).memories.map((memory) => memory.id);
}

describe('export while the salience changes between two pages', () => {
  it('exportNamespacePMF returns every memory exactly once', async () => {
    const ns = 'export_salience_pmf';
    await seed(ns);

    const { result, pageReads, changes } = await exportWithChanges(ns, () => pmfIds(ns), reorderBySalience(ns));

    expect(pageReads).toBeGreaterThanOrEqual(3);
    expect(changes).toBeGreaterThan(0);
    expect(difference(result, await storedIds(ns))).toEqual(COMPLETE);
    expect(result).toHaveLength(TOTAL);
  }, SCENARIO_TIMEOUT_MS);

  it('exportNamespace returns every memory exactly once', async () => {
    const ns = 'export_salience_json';
    await seed(ns);

    const { result, pageReads, changes } = await exportWithChanges(
      ns,
      () => service.exportNamespace(ns),
      reorderBySalience(ns),
    );

    expect(pageReads).toBeGreaterThanOrEqual(3);
    expect(changes).toBeGreaterThan(0);
    expect(difference(idsOf(result.memories), await storedIds(ns))).toEqual(COMPLETE);
    expect(result.memories).toHaveLength(TOTAL);
  }, SCENARIO_TIMEOUT_MS);

  it('exportNamespaceDiff returns every memory exactly once', async () => {
    const ns = 'export_salience_diff';
    const since = new Date(Date.now() - DAY_MS);
    await seed(ns);

    const { result, pageReads, changes } = await exportWithChanges(
      ns,
      () => service.exportNamespaceDiff(ns, since),
      reorderBySalience(ns),
    );

    expect(pageReads).toBeGreaterThanOrEqual(3);
    expect(changes).toBeGreaterThan(0);
    expect(difference(idsOf(result.memories), await storedIds(ns))).toEqual(COMPLETE);
    expect(result.count).toBe(TOTAL);
  }, SCENARIO_TIMEOUT_MS);

  it('a decay run between two pages neither drops nor repeats a memory', async () => {
    const ns = 'export_decay';
    const groupSize = 40;
    const step = Math.floor(TOTAL / groupSize);
    const isMember = (index: number): boolean => index % step === 0 && index < groupSize * step;
    const seeded = await seed(ns, {
      fields: (index) => (isMember(index) ? { salience: 9, decayRate: 0.5 } : { salience: 5, decayRate: 0 }),
    });
    const inGroup = new Set(idsOf(seeded.filter((_, index) => isMember(index))));
    const inTenDays = new Date(Date.now() + 10 * DAY_MS);
    const clock = { now: () => inTenDays };
    let updated = 0;

    const { result, pageReads, changes } = await exportWithChanges(ns, () => pmfIds(ns), async () => {
      const run = await runMemoryDecay(service, clock, { namespace: ns });
      updated += run.updated;
      return run.updated;
    });

    const after = await service.listMemoriesById({ namespace: ns, limit: TOTAL });
    const salienceOf = (member: boolean): number[] => after
      .filter((memory) => inGroup.has(memory.id.id) === member)
      .map((memory) => memory.metadata.effectiveSalience);
    expect(updated).toBe(groupSize);
    expect(salienceOf(true)).toHaveLength(groupSize);
    expect(Math.max(...salienceOf(true))).toBeLessThan(Math.min(...salienceOf(false)));
    expect(pageReads).toBeGreaterThanOrEqual(3);
    expect(changes).toBeGreaterThan(0);
    expect(difference(result, await storedIds(ns))).toEqual(COMPLETE);
    expect(result).toHaveLength(TOTAL);
  }, SCENARIO_TIMEOUT_MS);
});

describe('export while records come and go between two pages', () => {
  it('deleting an exported record does not skip a later one', async () => {
    const ns = 'export_delete';
    await seed(ns);
    const before = await storedIds(ns);

    const { result, pageReads, changes } = await exportWithChanges(ns, () => pmfIds(ns), async ({ page }) => {
      const removed = page.slice(0, 5);
      for (const id of removed) expect(await service.deleteMemory({ id, namespace: ns })).toBe(true);
      return removed.length;
    });

    const after = await storedIds(ns);
    expect(pageReads).toBeGreaterThanOrEqual(3);
    expect(changes).toBeGreaterThan(0);
    expect(after).toHaveLength(TOTAL - changes);
    expect(difference(result, after).missing).toEqual([]);
    expect(difference(result, before)).toEqual(COMPLETE);
  }, SCENARIO_TIMEOUT_MS);

  it('creating a record does not repeat an exported one', async () => {
    const ns = 'export_create';
    await seed(ns);
    const before = await storedIds(ns);
    const created: string[] = [];

    const { result, pageReads, changes } = await exportWithChanges(ns, () => pmfIds(ns), async () => {
      const memory = await service.createMemory({
        content: `synthetic memory created during the export ${created.length}`,
        memoryType: MemoryType.SEMANTIC,
        namespace: ns,
        salience: 9,
      });
      created.push(memory.id.id);
      return 1;
    });

    expect(pageReads).toBeGreaterThanOrEqual(3);
    expect(changes).toBeGreaterThan(0);
    expect(difference(result.filter((id) => !created.includes(id)), before)).toEqual(COMPLETE);
    for (const id of created) {
      expect(result.filter((candidate) => candidate === id).length).toBeLessThanOrEqual(1);
    }
  }, SCENARIO_TIMEOUT_MS);
});

describe('order and content of an export', () => {
  it('two exports of an unchanged namespace return the same strictly ascending ids', async () => {
    const ns = 'export_unchanged';
    const seeded = await seed(ns);
    for (const [index, memory] of seeded.slice(0, 20).entries()) {
      await service.updateMemory(memory.id, { salience: index % 10 });
    }

    const first = idsOf((await service.exportNamespace(ns)).memories);
    const second = idsOf((await service.exportNamespace(ns)).memories);
    const pmf = await pmfIds(ns);
    const diff = await service.exportNamespaceDiff(ns, new Date(0));
    const createdAt = diff.memories.map((memory) => memory.createdAt.getTime());

    expect(first).toHaveLength(TOTAL);
    expect(second).toEqual(first);
    expect(isStrictlyAscending(first)).toBe(true);
    expect(isStrictlyAscending(pmf)).toBe(true);
    expect(pmf).toEqual(first);
    expect(difference(idsOf(diff.memories), first)).toEqual(COMPLETE);
    expect(createdAt).toEqual([...createdAt].sort((a, b) => b - a));
  }, SCENARIO_TIMEOUT_MS);

  it('contains invalidated memories and relations, and nothing of a second namespace', async () => {
    const ns = 'export_content';
    const other = 'export_content_other';
    const [superseded, current] = await seed(ns, { total: 3 });
    await seed(other, { total: 3 });
    await service.updateMemory(superseded!.id, { invalidatedAt: new Date() });
    await service.createRelation(current!.id, superseded!.id, RelationType.SUPERSEDES, 0.9, false, {});
    const stored = await storedIds(ns);

    const json = await service.exportNamespace(ns);
    const pmf = await service.exportNamespacePMF(ns);
    const diff = await service.exportNamespaceDiff(ns, new Date(0));

    expect(stored).toHaveLength(3);
    expect(difference(idsOf(json.memories), stored)).toEqual(COMPLETE);
    expect(difference(pmf.memories.map((memory) => memory.id), stored)).toEqual(COMPLETE);
    expect(difference(idsOf(diff.memories), stored)).toEqual(COMPLETE);
    expect(json.memories.every((memory) => memory.id.namespace === ns)).toBe(true);
    expect(pmf.memories.every((memory) => memory.namespace === ns)).toBe(true);
    expect(diff.memories.every((memory) => memory.id.namespace === ns)).toBe(true);
    expect(json.memories.find((memory) => memory.id.id === superseded!.id.id)?.invalidatedAt).toBeInstanceOf(Date);
    expect(json.relations).toHaveLength(1);
    expect(pmf.relations).toHaveLength(1);
  }, SCENARIO_TIMEOUT_MS);

  it('the diff export still leaves out memories created before `since`', async () => {
    const ns = 'export_since';
    const [early] = await seed(ns, { total: 1 });
    const since = new Date(early!.createdAt.getTime() + 1);
    while (Date.now() <= since.getTime()) await new Promise((resolve) => setTimeout(resolve, 1));
    const later = await service.createMemory({
      content: 'synthetic memory created after the mark',
      memoryType: MemoryType.SEMANTIC,
      namespace: ns,
    });

    const diff = await service.exportNamespaceDiff(ns, since);

    expect(idsOf(diff.memories)).toEqual([later.id.id]);
  }, SCENARIO_TIMEOUT_MS);

  it('searchMemories still returns the highest effective salience first', async () => {
    const ns = 'export_search_order';
    const seeded = await seed(ns, { total: 5 });
    const salience = [3, 9, 1, 7, 5];
    for (const [index, memory] of seeded.entries()) {
      await service.updateMemory(memory.id, { salience: salience[index]! });
    }

    const found = await service.searchMemories({ namespace: ns });

    expect(found.map((memory) => memory.metadata.effectiveSalience)).toEqual([9, 7, 5, 3, 1]);
  }, SCENARIO_TIMEOUT_MS);
});
