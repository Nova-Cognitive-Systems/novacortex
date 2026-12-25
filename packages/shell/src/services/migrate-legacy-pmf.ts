/**
 * Reads a PMF export of a v1.x instance for the legacy import: checks the
 * document as a whole and turns its memories and relations into the values
 * the store takes. Nothing here touches the store.
 */
import { createHash } from 'node:crypto';
import { MemoryType, RelationType } from '@memory-stack/core';

export class LegacyImportError extends Error {
  constructor(readonly status: 400 | 409, message: string) {
    super(message);
    this.name = 'LegacyImportError';
  }
}

export type Row = Record<string, unknown>;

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
export const key = (namespace: string, id: string): string => `${namespace}\u0000${id}`;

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

export interface MemoryRecord {
  memoryId: string;
  namespace: string;
  contentHash: string;
  /** Content, type, salient metadata and supersession time: what has to be equal for a stored memory to be unchanged. */
  print: string;
  params: Row;
}

/**
 * The attributes of a memory that the PMF checksum covers, in one comparable
 * string. Takes the values as they are stored: the time may be a date object
 * of the store.
 */
export function memoryPrint(row: Row): string {
  const at = row['invalidatedAt'];
  const date = at == null ? null : typeof at === 'string' || at instanceof Date ? new Date(at) : (at as { toDate(): Date }).toDate();
  return JSON.stringify([
    row['contentHash'], row['memoryType'], row['confidence'], row['salience'], row['decayRate'],
    Array.isArray(row['tags']) ? [...row['tags']].sort() : [], date === null ? null : date.getTime(),
  ]);
}

export interface RelationRecord {
  relationId: string;
  from: { namespace: string; id: string };
  to: { namespace: string; id: string };
  /** Ends, type, strength and direction: what has to be equal for a stored relation to be the same one. */
  print: string;
  params: Row;
}

/** The attributes of a relation that the PMF checksum covers, in one comparable string. */
export function relationPrint(row: Row): string {
  return JSON.stringify([
    row['fromNamespace'], row['fromMemoryId'], row['toNamespace'], row['toMemoryId'],
    row['relationType'], row['strength'], row['bidirectional'],
  ]);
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
  const params: Row = {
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
  };
  return { memoryId, namespace, contentHash, print: memoryPrint(params), params };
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
  const params: Row = {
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
  };
  return { relationId, from, to, print: relationPrint(params), params };
}

/** Checks the whole document before the first write. Nothing of a refused document is stored. */
export function readDocument(pmf: unknown, now: Date): { memories: MemoryRecord[]; relations: RelationRecord[] } {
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
