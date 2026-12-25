/**
 * Builds the synthetic legacy fixture: what `GET /memories/export/:namespace/pmf`
 * of a v1.3.2 instance returns for three namespaces with 200 memories in total.
 * Field layout, graph block, Merkle root and checksum follow the v1.3.2 exporter.
 *
 * Every value is derived from an index. There is no clock and no random source,
 * so a second run writes the same bytes:
 *
 *   node tests/migration/fixtures/build-legacy-fixture.mjs
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'legacy-v1.3.2');

/** Time of the synthetic export. */
export const EXPORTED_AT = '2025-09-30T12:00:00.000Z';

const NAMESPACES = [
  { name: 'fixture-notes', code: 'A', count: 110, supersedes: 8, related: 10 },
  { name: 'fixture-projects', code: 'B', count: 60, supersedes: 5, related: 6 },
  { name: 'fixture-archive', code: 'C', count: 30, supersedes: 3, related: 2 },
];

const MEMORY_TYPES = ['semantic', 'episodic', 'procedural', 'working'];
const SOURCE_TYPES = ['api', 'conversation', 'document', 'extraction'];
const TAG_POOL = ['alpha', 'beta', 'gamma', 'delta', 'synthetic', 'résumé'];
const EXTRA_TYPES = ['supports', 'part_of', 'references', 'temporal_before', 'contradicts', 'causes'];
const START_MS = Date.parse('2025-03-01T08:00:00.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const iso = (ms) => new Date(ms).toISOString();
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const memoryId = (code, index) => `01J5K2M4N6${code}${String(index).padStart(15, '0')}`;
const relationId = (code, index) => `01J5K2M4N7${code}${String(index).padStart(15, '0')}`;

function sentence(label, index) {
  const tag = `${label}-${String(index).padStart(3, '0')}`;
  switch (index % 4) {
    case 0: return `Fixture note ${tag}: the cat sleeps on the sofa in room ${index}.`;
    case 1: return `Fixture note ${tag}: ships leave the harbour on tide ${index}.`;
    case 2: return `Fixture note ${tag}: the review deadline falls in week ${index}.`;
    default: return `Fixture note ${tag}: the greenhouse thermostat holds level ${index}, naïve café ☕.`;
  }
}

function tagsFor(index) {
  const tags = [];
  for (let slot = 0; slot < index % 4; slot += 1) tags.push(TAG_POOL[(index + slot * 2) % TAG_POOL.length]);
  return [...new Set(tags)];
}

function buildMemory(space, label, index) {
  const created = START_MS + (space.code.charCodeAt(0) - 65) * DAY + index * 37 * MINUTE;
  const salience = 1 + ((index * 7) % 9);
  const decayRate = index % 10 === 0 ? 0.05 : index % 10 === 5 ? 0 : 30;
  const sourceType = SOURCE_TYPES[index % 4];
  const content = sentence(label, index);
  return {
    id: memoryId(space.code, index),
    namespace: space.name,
    content,
    contentHash: sha256(content),
    memoryType: MEMORY_TYPES[(index + Math.floor(index / 4)) % 4],
    created: iso(created),
    accessed: iso(created + ((index % 9) + 1) * DAY),
    version: 1 + (index % 3),
    metadata: {
      confidence: [1, 0.9, 0.75, 0.6][index % 4],
      salience,
      decayRate,
      effectiveSalience: Number((salience * [1, 0.959, 0.5, 0.25][index % 4]).toFixed(4)),
      tags: tagsFor(index),
      entities: index % 6 === 0 ? [{ name: `Entity ${label} ${index}`, type: 'concept', confidence: 0.8 }] : [],
      signals: index % 8 === 0 ? [{ keyword: 'fixture', weight: 0.7, extractedAt: iso(created) }] : [],
      source: {
        type: sourceType,
        sessionId: sourceType === 'conversation' ? `fixture-session-${index % 5}` : null,
        documentId: sourceType === 'document' ? `fixture-document-${index % 7}` : null,
        agentId: index % 3 === 0 ? 'fixture-agent' : null,
        timestamp: iso(created),
      },
    },
  };
}

function relation(id, from, to, type, options = {}) {
  return {
    id,
    from: from.id,
    fromNs: from.namespace,
    to: to.id,
    toNs: to.namespace,
    type,
    strength: options.strength ?? 1,
    bidirectional: options.bidirectional ?? false,
    metadata: options.metadata ?? {},
    created: iso(Date.parse(from.created) + 5 * MINUTE),
  };
}

/** The graph block of a v1.3.2 export. */
function graphOf(memories, relations) {
  const degree = new Map();
  for (const rel of relations) {
    degree.set(rel.from, (degree.get(rel.from) ?? 0) + 1);
    degree.set(rel.to, (degree.get(rel.to) ?? 0) + 1);
  }
  const degrees = [...degree.values()];
  const parent = new Map();
  const find = (node) => {
    if (!parent.has(node)) parent.set(node, node);
    if (parent.get(node) !== node) parent.set(node, find(parent.get(node)));
    return parent.get(node);
  };
  for (const memory of memories) find(memory.id);
  for (const rel of relations) parent.set(find(rel.from), find(rel.to));
  const nodes = memories.length;
  const edges = relations.length;
  return {
    nodes,
    edges,
    density: nodes > 1 ? edges / (nodes * (nodes - 1)) : 0,
    components: new Set(memories.map((memory) => find(memory.id))).size,
    avgDegree: degrees.length > 0 ? degrees.reduce((sum, value) => sum + value, 0) / degrees.length : 0,
    hubNodes: [...degree.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => id),
  };
}

function crc32(text) {
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i += 1) {
    let c = (crc ^ text.charCodeAt(i)) & 0xff;
    for (let bit = 0; bit < 8; bit += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Checksum input of v1.3.2: content hash, type, salient metadata and the supersession time. */
function checksumPayload(memories, relations) {
  return JSON.stringify({
    memories: memories
      .map((memory) => {
        const meta = memory.metadata;
        const salient = `${meta.confidence},${meta.salience},${meta.decayRate},${[...meta.tags].sort().join(',')}`;
        return `${memory.contentHash}|${memory.memoryType}|${salient}||${memory.invalidated ?? ''}`;
      })
      .sort(),
    relations: relations
      .map((rel) => `${rel.fromNs}:${rel.from}->${rel.toNs}:${rel.to}:${rel.type}:${rel.strength}:${rel.bidirectional}`)
      .sort(),
  });
}

/** Wraps memories and relations into a PMF 1.1 document with a valid header. */
export function sealPmf(namespace, memories, relations, created = EXPORTED_AT) {
  return {
    header: {
      magic: 'NCPMF',
      version: '1.1',
      created,
      source: { namespace },
      integrity: {
        memoryCount: memories.length,
        relationCount: relations.length,
        embeddingDim: 0,
        merkleRoot: sha256(memories.map((memory) => memory.contentHash).sort().join('')),
        checksum: crc32(checksumPayload(memories, relations)).toString(16).padStart(8, '0'),
      },
    },
    graph: graphOf(memories, relations),
    memories,
    relations,
  };
}

/** One document per namespace, keyed by namespace, as the legacy instance exports them. */
export function buildLegacyFixture() {
  const bySpace = new Map();
  const relations = [];

  for (const space of NAMESPACES) {
    const label = space.name.replace('fixture-', '');
    const memories = [];
    for (let index = 0; index < space.count; index += 1) memories.push(buildMemory(space, label, index));
    let serial = 0;
    const next = () => relationId(space.code, serial++);

    // A newer memory supersedes an older one. The older one stays stored with its end time.
    for (let pair = 0; pair < space.supersedes; pair += 1) {
      const newer = memories[pair * 3 + 2];
      const { metadata, ...head } = memories[pair * 3 + 1];
      const older = { ...head, invalidated: iso(Date.parse(newer.created) + MINUTE), metadata };
      memories[pair * 3 + 1] = older;
      relations.push(relation(next(), newer, older, 'supersedes', { metadata: { reason: 'synthetic revision' } }));
    }
    for (let pair = 0; pair < space.related; pair += 1) {
      const from = memories[space.count - 1 - pair];
      const to = memories[space.count - 2 - pair * 2];
      relations.push(relation(next(), from, to, 'related_to', { strength: 0.4 + (pair % 6) / 10, bidirectional: true }));
    }
    EXTRA_TYPES.forEach((type, slot) => {
      const from = memories[(slot * 5 + 3) % space.count];
      const to = memories[(slot * 5 + 8) % space.count];
      relations.push(relation(next(), from, to, type, { strength: 0.5 + slot / 20 }));
    });
    bySpace.set(space.name, memories);
  }

  // Relations across namespaces show up in the export of both namespaces.
  const notes = bySpace.get('fixture-notes');
  const projects = bySpace.get('fixture-projects');
  for (let slot = 0; slot < 4; slot += 1) {
    relations.push(relation(relationId('X', slot), projects[slot * 9 + 4], notes[slot * 11 + 7], 'references', { strength: 0.8 }));
  }
  relations.push(relation(relationId('X', 4), projects[40], notes[60], 'related_to', { strength: 0.6, bidirectional: true }));

  const documents = {};
  for (const space of NAMESPACES) {
    const memories = bySpace.get(space.name);
    const touching = relations.filter((rel) => rel.fromNs === space.name || rel.toNs === space.name);
    documents[space.name] = sealPmf(space.name, memories, touching);
  }
  return documents;
}

/** Top level indented, one memory or relation per line, so a diff stays readable. */
export function serialize(document) {
  const rows = (list) => (list.length === 0 ? '[]' : `[\n${list.map((entry) => `    ${JSON.stringify(entry)}`).join(',\n')}\n  ]`);
  return [
    '{',
    `  "header": ${JSON.stringify(document.header)},`,
    `  "graph": ${JSON.stringify(document.graph)},`,
    `  "memories": ${rows(document.memories)},`,
    `  "relations": ${rows(document.relations)}`,
    '}',
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  for (const [namespace, document] of Object.entries(buildLegacyFixture())) {
    const file = path.join(FIXTURE_DIR, `${namespace}.pmf.json`);
    writeFileSync(file, serialize(document));
    process.stdout.write(`${path.relative(process.cwd(), file)}: ${document.memories.length} memories, ${document.relations.length} relations\n`);
  }
}
