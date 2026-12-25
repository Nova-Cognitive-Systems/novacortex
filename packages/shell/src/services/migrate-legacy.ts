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
import { createHash } from 'node:crypto';
import { MemoryType, RelationType } from '@memory-stack/core';
import type { MemoryRuntime } from './memory-runtime.js';

export class LegacyImportError extends Error {
  constructor(readonly status: 400 | 409, message: string) {
    super(message);
    this.name = 'LegacyImportError';
  }
}

export interface LegacyImportResult {
  namespaces: string[];
  /** `diverged`: the legacy id is stored with other content and was not overwritten. */
  memories: { total: number; created: number; unchanged: number; diverged: number };
  /** `deferred`: an end of the relation is not stored yet; import its namespace and repeat. */
  relations: { total: number; created: number; unchanged: number; deferred: number };
}

type Row = Record<string, unknown>;
type Db = MemoryRuntime['db'];

const CHUNK = 500;
const MEMORY_TYPES = new Set<string>(Object.values(MemoryType));
const RELATION_TYPES = new Set<string>(Object.values(RelationType));

function fail(message: string): never {
  throw new LegacyImportError(400, message);
}

function isRow(value: unknown): value is Row {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) fail(`${what} must be a non-empty string`);
  return value;
}

function finite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${what} must be a number`);
  return value;
}

function isoDate(value: unknown, what: string): string {
  const date = typeof value === 'string' || value instanceof Date ? new Date(value) : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) fail(`${what} must be an ISO 8601 date`);
  return date.toISOString();
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const key = (namespace: string, id: string): string => `${namespace}\u0000${id}`;

/** CRC32 as v1.3.2 computes it: over the low byte of each UTF-16 unit. */
function crc32(value: string): string {
  let crc = 0xffffffff;
  for (let i = 0; i < value.length; i += 1) {
    let c = (crc ^ value.charCodeAt(i)) & 0xff;
    for (let bit = 0; bit < 8; bit += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

/** The checksums a v1.x export may carry: 1.3 with the supersession time, 1.1.x, 1.1.0 and 1.0.x. */
function checksums(memories: Row[], relations: Row[]): string[] {
  const salient = (memory: Row, withInvalidated: boolean): string => {
    const meta = isRow(memory['metadata']) ? memory['metadata'] : {};
    const tags = Array.isArray(meta['tags']) ? [...meta['tags']].sort().join(',') : '';
    const vector = memory['embedding'];
    const embedding = Array.isArray(vector) && vector.length > 0 ? sha256(JSON.stringify(vector)) : '';
    const line = `${memory['contentHash']}|${memory['memoryType']}|${meta['confidence']},${meta['salience']},${meta['decayRate']},${tags}|${embedding}`;
    return withInvalidated ? `${line}|${memory['invalidated'] ?? ''}` : line;
  };
  const edge = (r: Row): string => `${r['fromNs']}:${r['from']}->${r['toNs']}:${r['to']}:${r['type']}`;
  const wide = relations.map((r) => `${edge(r)}:${r['strength']}:${r['bidirectional']}`).sort();
  return [
    JSON.stringify({ memories: memories.map((m) => salient(m, true)).sort(), relations: wide }),
    JSON.stringify({ memories: memories.map((m) => salient(m, false)).sort(), relations: wide }),
    JSON.stringify({ memories: memories.map((m) => String(m['contentHash'])).sort(), relations: relations.map(edge).sort() }),
    JSON.stringify({ memories, relations }),
  ].map(crc32);
}

interface MemoryRecord {
  memoryId: string;
  namespace: string;
  contentHash: string;
  params: Row;
}

interface RelationRecord {
  relationId: string;
  from: { namespace: string; id: string };
  to: { namespace: string; id: string };
  params: Row;
}

function memoryRecord(entry: unknown, index: number, anchor: string): MemoryRecord {
  const at = `memories[${index}]`;
  if (!isRow(entry) || !isRow(entry['metadata'])) fail(`${at} must be an object with metadata`);
  const meta = entry['metadata'];
  const memoryId = text(entry['id'], `${at}.id`);
  const namespace = text(entry['namespace'], `${at}.namespace`);
  if (typeof entry['content'] !== 'string') fail(`${at}.content must be a string`);
  const content = entry['content'];
  const contentHash = text(entry['contentHash'], `${at}.contentHash`);
  if (sha256(content) !== contentHash) fail(`Integrity check failed: content hash mismatch for memory ${memoryId}`);
  const memoryType = text(entry['memoryType'], `${at}.memoryType`);
  if (!MEMORY_TYPES.has(memoryType)) fail(`${at}.memoryType is not a memory type`);
  const version = finite(entry['version'], `${at}.version`);
  if (!Number.isInteger(version) || version < 1) fail(`${at}.version must be a positive integer`);
  const createdAt = isoDate(entry['created'], `${at}.created`);
  const source = isRow(meta['source']) ? meta['source'] : {};
  const sourceType = source['type'] == null ? 'api' : text(source['type'], `${at}.metadata.source.type`);
  const salience = finite(meta['salience'], `${at}.metadata.salience`);
  const stringList = (value: unknown, what: string): string[] => {
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) fail(`${what} must be a list of strings`);
    return value as string[];
  };
  const rowList = (value: unknown, what: string): Row[] => {
    if (!Array.isArray(value) || !value.every(isRow)) fail(`${what} must be a list of objects`);
    return value as Row[];
  };
  const entities = rowList(meta['entities'] ?? [], `${at}.metadata.entities`).map((entity, n) => ({
    name: text(entity['name'], `${at}.metadata.entities[${n}].name`),
    type: text(entity['type'], `${at}.metadata.entities[${n}].type`),
    confidence: finite(entity['confidence'], `${at}.metadata.entities[${n}].confidence`),
  }));
  const signals = rowList(meta['signals'] ?? [], `${at}.metadata.signals`).map((signal, n) => ({
    keyword: text(signal['keyword'], `${at}.metadata.signals[${n}].keyword`),
    weight: finite(signal['weight'], `${at}.metadata.signals[${n}].weight`),
    extractedAt: isoDate(signal['extractedAt'], `${at}.metadata.signals[${n}].extractedAt`),
  }));
  return {
    memoryId,
    namespace,
    contentHash,
    params: {
      memoryId,
      namespace,
      content,
      contentHash,
      memoryType,
      createdAt,
      accessedAt: isoDate(entry['accessed'] ?? createdAt, `${at}.accessed`),
      version,
      invalidatedAt: entry['invalidated'] == null ? null : isoDate(entry['invalidated'], `${at}.invalidated`),
      sourceType,
      sessionId: optionalText(source['sessionId']),
      documentId: optionalText(source['documentId']),
      agentId: optionalText(source['agentId']),
      sourceTimestamp: source['timestamp'] == null ? createdAt : isoDate(source['timestamp'], `${at}.metadata.source.timestamp`),
      confidence: finite(meta['confidence'], `${at}.metadata.confidence`),
      salience,
      decayRate: finite(meta['decayRate'], `${at}.metadata.decayRate`),
      effectiveSalience: meta['effectiveSalience'] == null ? salience : finite(meta['effectiveSalience'], `${at}.metadata.effectiveSalience`),
      anchor,
      tags: stringList(meta['tags'] ?? [], `${at}.metadata.tags`),
      entities,
      signals,
    },
  };
}

function relationRecord(entry: unknown, index: number): RelationRecord {
  const at = `relations[${index}]`;
  if (!isRow(entry)) fail(`${at} must be an object`);
  const relationId = text(entry['id'], `${at}.id`);
  const from = { namespace: text(entry['fromNs'], `${at}.fromNs`), id: text(entry['from'], `${at}.from`) };
  const to = { namespace: text(entry['toNs'], `${at}.toNs`), id: text(entry['to'], `${at}.to`) };
  const relationType = text(entry['type'], `${at}.type`);
  if (!RELATION_TYPES.has(relationType)) fail(`${at}.type is not a relation type`);
  if (typeof entry['bidirectional'] !== 'boolean') fail(`${at}.bidirectional must be a boolean`);
  return {
    relationId,
    from,
    to,
    params: {
      relationId,
      fromMemoryId: from.id,
      fromNamespace: from.namespace,
      toMemoryId: to.id,
      toNamespace: to.namespace,
      relationType,
      strength: finite(entry['strength'], `${at}.strength`),
      bidirectional: entry['bidirectional'],
      metadata: isRow(entry['metadata']) ? entry['metadata'] : {},
      createdAt: isoDate(entry['created'], `${at}.created`),
    },
  };
}

/** Checks the whole document before the first write. Nothing of a refused document is stored. */
function readDocument(pmf: unknown, now: Date): { memories: MemoryRecord[]; relations: RelationRecord[] } {
  if (!isRow(pmf) || !isRow(pmf['header']) || !isRow(pmf['header']['integrity'])) fail('Body must be a PMF document with a header');
  const { header } = pmf;
  const integrity = header['integrity'] as Row;
  if (header['magic'] !== 'NCPMF') fail('Invalid PMF format: magic mismatch');
  if (!Array.isArray(pmf['memories']) || !Array.isArray(pmf['relations'])) fail('A PMF document needs `memories` and `relations`');
  const rawMemories = pmf['memories'] as Row[];
  const rawRelations = pmf['relations'] as Row[];
  if (integrity['memoryCount'] !== rawMemories.length || integrity['relationCount'] !== rawRelations.length) {
    fail('Integrity check failed: the header counts do not match the document');
  }
  // Decay starts at the export. A time in the future would stop it.
  const exported = Math.min(Date.parse(isoDate(header['created'], 'header.created')), now.getTime());
  const anchor = new Date(exported).toISOString();
  const memories = rawMemories.map((entry, index) => memoryRecord(entry, index, anchor));
  const relations = rawRelations.map((entry, index) => relationRecord(entry, index));
  if (new Set(memories.map((m) => key(m.namespace, m.memoryId))).size !== memories.length) fail('A memory id occurs twice in the document');
  if (new Set(relations.map((r) => r.relationId)).size !== relations.length) fail('A relation id occurs twice in the document');
  const merkleRoot = sha256(memories.map((m) => m.contentHash).sort().join(''));
  if (merkleRoot !== integrity['merkleRoot']) fail('Integrity check failed: Merkle root mismatch');
  if (!checksums(rawMemories, rawRelations).includes(String(integrity['checksum']))) fail('Integrity check failed: checksum mismatch');
  return { memories, relations };
}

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

async function storedHashes(db: Db, namespace: string): Promise<Map<string, string>> {
  const result = await db.query<[Array<{ memoryId: string; contentHash: string }>]>(
    'SELECT memoryId, contentHash FROM memories WHERE namespace = $namespace',
    { namespace },
  );
  return new Map((result[0] ?? []).map((row) => [row.memoryId, row.contentHash]));
}

async function storedRelationIds(db: Db, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let start = 0; start < ids.length; start += CHUNK) {
    const result = await db.query<[Array<{ relationId: string }>]>(
      'SELECT relationId FROM memory_relations WHERE relationId IN $ids',
      { ids: ids.slice(start, start + CHUNK) },
    );
    for (const row of result[0] ?? []) found.add(row.relationId);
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
    relations: { total: relations.length, created: 0, unchanged: 0, deferred: 0 },
  };

  return service.withNamespacesHeld(result.namespaces, async () => {
    const stored = new Map<string, Map<string, string>>();
    const hashes = async (namespace: string): Promise<Map<string, string>> => {
      if (!stored.has(namespace)) stored.set(namespace, await storedHashes(db, namespace));
      return stored.get(namespace)!;
    };

    // Same content under another id means the namespace was filled by another import. Storing it again would double it.
    const inDocument = new Set(memories.map((memory) => key(memory.namespace, memory.memoryId)));
    const twins: string[] = [];
    for (const namespace of result.namespaces) {
      const holders = new Map<string, string>();
      for (const [id, hash] of await hashes(namespace)) if (!inDocument.has(key(namespace, id))) holders.set(hash, id);
      const known = await hashes(namespace);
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
      const known = await hashes(memory.namespace);
      let hash = known.get(memory.memoryId);
      if (hash === undefined) {
        try {
          await retried(() => db.query(createMemory(memory.params['invalidatedAt'] != null), memory.params));
          known.set(memory.memoryId, memory.contentHash);
          result.memories.created += 1;
          continue;
        } catch (error) {
          if (!isDuplicate(error)) throw error;
          // Another import stored it in the meantime.
          hash = (await storedHashes(db, memory.namespace)).get(memory.memoryId);
          if (hash === undefined) throw error;
          known.set(memory.memoryId, hash);
        }
      }
      if (hash === memory.contentHash) result.memories.unchanged += 1;
      else result.memories.diverged += 1;
    }

    const present = await storedRelationIds(db, relations.map((relation) => relation.relationId));
    for (const relation of relations) {
      if (present.has(relation.relationId)) {
        result.relations.unchanged += 1;
        continue;
      }
      const ends = [relation.from, relation.to];
      const complete = (await Promise.all(ends.map(async (end) => (await hashes(end.namespace)).has(end.id)))).every(Boolean);
      if (!complete) {
        result.relations.deferred += 1;
        continue;
      }
      try {
        await retried(() => db.query(CREATE_RELATION, relation.params));
        result.relations.created += 1;
      } catch (error) {
        if (!isDuplicate(error)) throw error;
        result.relations.unchanged += 1;
      }
    }
    return result;
  });
}
