/**
 * Import of a PMF export of a v1.3.2 instance.
 *
 * The regular PMF import stores the content under fresh ids with the time of
 * the import. A migration has to keep the record: this import stores every
 * memory and relation under its legacy id, with its timestamps, version,
 * supersession time and salience. A record that is already stored under its
 * legacy id is left as it is, so the import can be repeated and continues
 * after an interruption.
 *
 * Vectors are not copied. The embedding backfill creates them afterwards.
 * PMF does not carry the start of the decay; decay continues from the time of
 * the export.
 */
import type { MemoryRuntime } from './memory-runtime.js';
import { key, LegacyImportError, memoryPrint, readDocument, relationPrint, type RelationRecord, type Row } from './migrate-legacy-pmf.js';

export { LegacyImportError };

export interface LegacyImportResult {
  namespaces: string[];
  /**
   * `diverged`: the legacy id is stored with other content, another type, other tags, salience, confidence,
   * decay rate or supersession time and was not overwritten.
   */
  memories: { total: number; created: number; unchanged: number; diverged: number };
  /**
   * `deferred`: an end of the relation is not stored yet; import its namespace and repeat.
   * `diverged`: the legacy id is stored with other ends, another type, strength or direction and was not overwritten.
   */
  relations: { total: number; created: number; unchanged: number; deferred: number; diverged: number };
}

type Db = MemoryRuntime['db'];

const CHUNK = 500;

/** A concurrent writer makes the embedded engine refuse a statement that can be repeated. */
async function retried<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= 4 || !/conflict|can be retried|failed transaction/i.test(message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
    }
  }
}

const isDuplicate = (error: unknown): boolean => (
  /already (contains|exists)/i.test(error instanceof Error ? error.message : String(error))
);

/** A memory that was never superseded has no `invalidatedAt` field, as in a row the adapter writes. */
const createMemory = (superseded: boolean): string => `CREATE memories CONTENT {
  memoryId: $memoryId, namespace: $namespace, content: $content, contentHash: $contentHash, memoryType: $memoryType,
  createdAt: <datetime> $createdAt, accessedAt: <datetime> $accessedAt, version: $version,${superseded ? `
  invalidatedAt: <datetime> $invalidatedAt,` : ''}
  metadata: {
    source: { type: $sourceType, sessionId: $sessionId, documentId: $documentId, agentId: $agentId, timestamp: <datetime> $sourceTimestamp },
    confidence: $confidence, salience: $salience, decayRate: $decayRate,
    lastDecayCalculation: <datetime> $anchor, effectiveSalience: $effectiveSalience,
    tags: $tags, entities: $entities, signals: $signals
  }
}`;

// The record id is the legacy relation id: a second writer of the same relation is refused by the store.
const CREATE_RELATION = `CREATE type::record('memory_relations', $relationId) CONTENT {
  relationId: $relationId, fromMemoryId: $fromMemoryId, fromNamespace: $fromNamespace,
  toMemoryId: $toMemoryId, toNamespace: $toNamespace, relationType: $relationType, strength: $strength,
  bidirectional: $bidirectional, metadata: $metadata, createdAt: <datetime> $createdAt
}`;

const queues = new WeakMap<object, Map<string, Promise<void>>>();

/**
 * Imports that share a namespace run one after the other. A client that gives
 * up does not stop its import, so a repeated run would otherwise race the
 * first one for every memory. The second one waits and finds them stored.
 */
async function inTurn<T>(db: Db, namespaces: string[], work: () => Promise<T>): Promise<T> {
  let tails = queues.get(db);
  if (!tails) queues.set(db, tails = new Map());
  const earlier = namespaces.map((namespace) => tails.get(namespace));
  let release = (): void => {};
  const mine = new Promise<void>((resolve) => { release = resolve; });
  for (const namespace of namespaces) tails.set(namespace, mine);
  await Promise.all(earlier);
  try {
    return await work();
  } finally {
    for (const namespace of namespaces) if (tails.get(namespace) === mine) tails.delete(namespace);
    release();
  }
}

interface Stored { contentHash: string; print: string }

/** The stored memories of a namespace, or the one with this id, each with its comparable attributes. */
async function storedMemories(db: Db, namespace: string, memoryId?: string): Promise<Map<string, Stored>> {
  const result = await db.query<[Row[]]>(
    `SELECT memoryId, contentHash, memoryType, invalidatedAt, metadata.confidence AS confidence, metadata.salience AS salience,
       metadata.decayRate AS decayRate, metadata.tags AS tags
     FROM memories WHERE namespace = $namespace${memoryId === undefined ? '' : ' AND memoryId = $memoryId'}`,
    { namespace, memoryId },
  );
  return new Map((result[0] ?? []).map((row) => [String(row['memoryId']), { contentHash: String(row['contentHash']), print: memoryPrint(row) }]));
}

/** The stored relations among these ids, each with its comparable attributes. */
async function storedRelations(db: Db, ids: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (let start = 0; start < ids.length; start += CHUNK) {
    const result = await db.query<[Row[]]>(
      `SELECT relationId, fromMemoryId, fromNamespace, toMemoryId, toNamespace, relationType, strength, bidirectional
       FROM memory_relations WHERE relationId IN $ids`,
      { ids: ids.slice(start, start + CHUNK) },
    );
    for (const row of result[0] ?? []) found.set(String(row['relationId']), relationPrint(row));
  }
  return found;
}

export async function importLegacyPmf(
  runtime: Pick<MemoryRuntime, 'service' | 'db'>,
  pmf: unknown,
  now: Date = new Date(),
): Promise<LegacyImportResult> {
  const { memories, relations } = readDocument(pmf, now);
  const { db, service } = runtime;
  const result: LegacyImportResult = {
    namespaces: [...new Set(memories.map((memory) => memory.namespace))].sort(),
    memories: { total: memories.length, created: 0, unchanged: 0, diverged: 0 },
    relations: { total: relations.length, created: 0, unchanged: 0, deferred: 0, diverged: 0 },
  };

  return inTurn(db, result.namespaces, () => service.withNamespacesHeld(result.namespaces, async () => {
    const stored = new Map<string, Map<string, Stored>>();
    const held = async (namespace: string): Promise<Map<string, Stored>> => {
      if (!stored.has(namespace)) stored.set(namespace, await storedMemories(db, namespace));
      return stored.get(namespace)!;
    };

    // Same content under another id means the namespace was filled by another import. Storing it again would double it.
    const inDocument = new Set(memories.map((memory) => key(memory.namespace, memory.memoryId)));
    const twins: string[] = [];
    for (const namespace of result.namespaces) {
      const known = await held(namespace);
      const holders = new Set<string>();
      for (const [id, memory] of known) if (!inDocument.has(key(namespace, id))) holders.add(memory.contentHash);
      for (const memory of memories) {
        if (memory.namespace !== namespace || known.has(memory.memoryId)) continue;
        if (holders.has(memory.contentHash)) twins.push(memory.memoryId);
      }
    }
    if (twins.length > 0) {
      throw new LegacyImportError(409, `${twins.length} memories are already stored under another id (first: ${twins[0]}). `
        + 'Nothing was imported. Migrate into an instance that does not hold this content yet.');
    }

    for (const memory of memories) {
      const known = await held(memory.namespace);
      let found = known.get(memory.memoryId);
      if (found === undefined) {
        try {
          await retried(() => db.query(createMemory(memory.params['invalidatedAt'] != null), memory.params));
          known.set(memory.memoryId, { contentHash: memory.contentHash, print: memory.print });
          result.memories.created += 1;
          continue;
        } catch (error) {
          if (!isDuplicate(error)) throw error;
          // Another writer stored it in the meantime. Only this one is read again; the loaded ids stay in use.
          found = (await storedMemories(db, memory.namespace, memory.memoryId)).get(memory.memoryId);
          if (found === undefined) throw error;
          known.set(memory.memoryId, found);
        }
      }
      if (found.print === memory.print) result.memories.unchanged += 1;
      else result.memories.diverged += 1;
    }

    const present = await storedRelations(db, relations.map((relation) => relation.relationId));
    const settle = (relation: RelationRecord, print: string | undefined): void => {
      if (print === relation.print) result.relations.unchanged += 1;
      else result.relations.diverged += 1;
    };
    for (const relation of relations) {
      if (present.has(relation.relationId)) {
        settle(relation, present.get(relation.relationId));
        continue;
      }
      const ends = [relation.from, relation.to];
      const complete = (await Promise.all(ends.map(async (end) => (await held(end.namespace)).has(end.id)))).every(Boolean);
      if (!complete) {
        result.relations.deferred += 1;
        continue;
      }
      try {
        await retried(() => db.query(CREATE_RELATION, relation.params));
        result.relations.created += 1;
      } catch (error) {
        if (!isDuplicate(error)) throw error;
        // Another import stored it in the meantime.
        settle(relation, (await storedRelations(db, [relation.relationId])).get(relation.relationId));
      }
    }
    return result;
  }));
}
