/**
 * K.14: a v1.3.2 instance moves to v2 through its PMF exports.
 *
 * The fixture is what a v1.3.2 instance exports for three namespaces with 200
 * synthetic memories. The first block drives the import route of the shell,
 * the second block the command `novacortex migrate-v2` against a stand-in for
 * the legacy REST API and against the exported files.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startEmbeddingStub, type EmbeddingStub } from '../helpers/mcp.js';
import { mintToken, restClient, type RestCall, type RestClient, type RestReply } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';
import { EXPORTED_AT, FIXTURE_DIR, buildLegacyFixture, sealPmf, serialize } from './fixtures/build-legacy-fixture.mjs';
import { startLegacyStub, type LegacyStub } from './fixtures/legacy-stub.js';
import { startTargetProxy, startTargetStub, type TargetStub } from './fixtures/target-stub.js';

interface PmfMemory {
  id: string;
  namespace: string;
  content: string;
  contentHash: string;
  memoryType: string;
  created: string;
  accessed: string;
  version: number;
  invalidated?: string;
  metadata: {
    confidence: number;
    salience: number;
    decayRate: number;
    effectiveSalience: number;
    tags: string[];
    entities: unknown[];
    signals: unknown[];
    source: { type: string; sessionId?: string | null; documentId?: string | null; agentId?: string | null; timestamp: string };
  };
}

interface PmfRelation {
  id: string;
  from: string;
  fromNs: string;
  to: string;
  toNs: string;
  type: string;
  strength: number;
  bidirectional: boolean;
  metadata?: Record<string, unknown>;
  created: string;
}

interface Pmf {
  header: { created: string; integrity: Record<string, unknown> };
  memories: PmfMemory[];
  relations: PmfRelation[];
}

const NAMESPACES = ['fixture-archive', 'fixture-notes', 'fixture-projects'];
const fixtureFile = (namespace: string): string => path.join(FIXTURE_DIR, `${namespace}.pmf.json`);
const fixture: Record<string, Pmf> = Object.fromEntries(
  NAMESPACES.map((namespace) => [namespace, JSON.parse(readFileSync(fixtureFile(namespace), 'utf8')) as Pmf]),
);
const documents = NAMESPACES.map((namespace) => fixture[namespace]!);
const archive = fixture['fixture-archive']!;
const allMemories = documents.flatMap((document) => document.memories);
const allRelations = uniqueRelations(documents);

function uniqueRelations(list: Pmf[]): PmfRelation[] {
  return [...new Map(list.flatMap((document) => document.relations).map((relation) => [relation.id, relation])).values()];
}

function countBy<T>(items: T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/**
 * Memories and relations in a comparable form. `accessed` is left out where a
 * read may have touched a memory: v2 moves it on every read by id.
 */
function rowsOf(list: Pmf[], withAccessed: boolean): { memories: unknown[]; relations: unknown[] } {
  const memories = list
    .flatMap((document) => document.memories)
    .map((memory) => ({
      id: memory.id,
      namespace: memory.namespace,
      content: memory.content,
      contentHash: memory.contentHash,
      memoryType: memory.memoryType,
      created: memory.created,
      ...(withAccessed ? { accessed: memory.accessed } : {}),
      version: memory.version,
      invalidated: memory.invalidated ?? null,
      metadata: {
        confidence: memory.metadata.confidence,
        salience: memory.metadata.salience,
        decayRate: memory.metadata.decayRate,
        effectiveSalience: memory.metadata.effectiveSalience,
        tags: memory.metadata.tags,
        entities: memory.metadata.entities,
        signals: memory.metadata.signals,
        source: {
          type: memory.metadata.source.type,
          sessionId: memory.metadata.source.sessionId ?? null,
          documentId: memory.metadata.source.documentId ?? null,
          agentId: memory.metadata.source.agentId ?? null,
          timestamp: memory.metadata.source.timestamp,
        },
      },
    }))
    .sort((a, b) => `${a.namespace}/${a.id}`.localeCompare(`${b.namespace}/${b.id}`));
  const relations = uniqueRelations(list)
    .map((relation) => ({
      id: relation.id,
      from: relation.from,
      fromNs: relation.fromNs,
      to: relation.to,
      toNs: relation.toNs,
      type: relation.type,
      strength: relation.strength,
      bidirectional: relation.bidirectional,
      metadata: relation.metadata ?? {},
      created: relation.created,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { memories, relations };
}

/** What the target holds, read through its own PMF export. */
async function readTarget(rest: RestClient, namespaces: string[] = NAMESPACES): Promise<Pmf[]> {
  const list: Pmf[] = [];
  for (const namespace of namespaces) {
    const reply = await rest('GET', `/memories/export/${namespace}/pmf`);
    if (reply.status !== 200) throw new Error(`export of ${namespace} failed with ${reply.status}: ${reply.text}`);
    list.push(reply.body as Pmf);
  }
  return list;
}

/** Stored relation rows per memory. An export merges rows with the same id, this read does not. */
async function relationRowCounts(rest: RestClient): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const ends = new Map<string, { namespace: string; id: string }>();
  for (const relation of allRelations) {
    ends.set(`${relation.fromNs}/${relation.from}`, { namespace: relation.fromNs, id: relation.from });
    ends.set(`${relation.toNs}/${relation.to}`, { namespace: relation.toNs, id: relation.to });
  }
  for (const [key, end] of ends) {
    const reply = await rest('GET', `/memories/${end.namespace}/${end.id}/relations`);
    if (reply.status !== 200) throw new Error(`relations of ${key} failed with ${reply.status}: ${reply.text}`);
    counts[key] = reply.body.count as number;
  }
  return counts;
}

function expectedRelationRowCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const relation of allRelations) {
    for (const key of [`${relation.fromNs}/${relation.from}`, `${relation.toNs}/${relation.to}`]) {
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}

// The unregistered tier allows 100 requests per minute and token. These tests
// read every stored relation, so the limiter is off here, as in route-inventory.test.ts.
const savedRateLimit = process.env['API_RATE_LIMIT'];

function rateLimitOff(): void {
  process.env['API_RATE_LIMIT'] = 'off';
}

function rateLimitRestore(): void {
  if (savedRateLimit === undefined) delete process.env['API_RATE_LIMIT'];
  else process.env['API_RATE_LIMIT'] = savedRateLimit;
}

describe('K.14 legacy fixture', () => {
  it('is a v1.3.2 export of 200 synthetic memories in three namespaces', () => {
    const built = buildLegacyFixture() as Record<string, Pmf>;
    for (const namespace of NAMESPACES) {
      expect(readFileSync(fixtureFile(namespace), 'utf8')).toBe(serialize(built[namespace]));
    }
    expect(allMemories.length).toBe(200);
    expect(new Set(allMemories.map((memory) => `${memory.namespace}/${memory.id}`)).size).toBe(200);
    expect(Object.keys(countBy(allMemories, (memory) => memory.namespace)).sort()).toEqual(NAMESPACES);
    expect(allMemories.filter((memory) => memory.invalidated).length).toBeGreaterThan(0);
    expect(allMemories.some((memory) => memory.metadata.tags.length > 1)).toBe(true);
    expect(allMemories.some((memory) => memory.metadata.effectiveSalience < memory.metadata.salience)).toBe(true);
    const types = countBy(allRelations, (relation) => relation.type);
    expect(types['supersedes']).toBe(allMemories.filter((memory) => memory.invalidated).length);
    expect(allRelations.some((relation) => relation.fromNs !== relation.toNs)).toBe(true);
  });
});

describe('K.14 POST /memories/import/legacy', () => {
  let stub: EmbeddingStub;
  let server: ShellServer;
  let rest: RestClient;

  const importLegacy = (document: unknown, call: RestCall = {}): Promise<RestReply> => (
    rest('POST', '/memories/import/legacy', { ...call, body: document })
  );

  beforeAll(async () => {
    rateLimitOff();
    stub = await startEmbeddingStub();
    server = await startShellServer({ env: { EMBEDDING_URL: stub.url, EMBEDDING_API_KEY: stub.apiKey } });
    rest = restClient(server);
  });

  afterAll(async () => {
    await server?.stop();
    await stub?.close();
    rateLimitRestore();
  });

  it('continues an import that a restart cut off', async () => {
    const head = archive.memories.slice(0, 10);
    const headIds = new Set(head.map((memory) => memory.id));
    const complete = archive.relations.filter((relation) => headIds.has(relation.from) && headIds.has(relation.to)).length;
    expect(complete).toBeGreaterThan(0);
    expect(complete).toBeLessThan(archive.relations.length);

    const first = await importLegacy(sealPmf('fixture-archive', head, archive.relations));
    expect(first.status).toBe(200);
    expect(first.body.memories).toMatchObject({ total: head.length, created: head.length, unchanged: 0 });
    expect(first.body.relations).toMatchObject({
      total: archive.relations.length,
      created: complete,
      unchanged: 0,
      deferred: archive.relations.length - complete,
    });

    await server.restart();

    const second = await importLegacy(archive);
    expect(second.status).toBe(200);
    expect(second.body.memories).toMatchObject({
      total: archive.memories.length,
      created: archive.memories.length - head.length,
      unchanged: head.length,
    });
    expect(second.body.relations).toMatchObject({
      total: archive.relations.length,
      created: archive.relations.length - complete,
      unchanged: complete,
      deferred: 0,
    });
    expect(rowsOf(await readTarget(rest, ['fixture-archive']), true)).toEqual(rowsOf([archive], true));
  });

  it('imports every namespace: counts, namespaces and records equal the source', async () => {
    const notes = fixture['fixture-notes']!;
    const projects = fixture['fixture-projects']!;
    const crossing = notes.relations.filter((relation) => relation.fromNs !== relation.toNs).length;
    expect(crossing).toBeGreaterThan(0);

    // The other end of a relation across namespaces is not stored yet: it waits.
    const first = await importLegacy(notes);
    expect(first.status).toBe(200);
    expect(first.body.memories).toMatchObject({ total: notes.memories.length, created: notes.memories.length, unchanged: 0 });
    expect(first.body.relations).toMatchObject({ created: notes.relations.length - crossing, deferred: crossing });

    const second = await importLegacy(projects);
    expect(second.status).toBe(200);
    expect(second.body.memories).toMatchObject({ total: projects.memories.length, created: projects.memories.length });
    expect(second.body.relations).toMatchObject({ created: projects.relations.length, deferred: 0 });

    const again = await importLegacy(notes);
    expect(again.status).toBe(200);
    expect(again.body.relations).toMatchObject({ created: 0, unchanged: notes.relations.length, deferred: 0 });

    const stats = await rest('GET', '/stats');
    expect(stats.body.total).toBe(allMemories.length);
    expect(stats.body.byNamespace).toEqual(countBy(allMemories, (memory) => memory.namespace));
    expect(stats.body.byType).toEqual(countBy(allMemories, (memory) => memory.memoryType));
    expect(rowsOf(await readTarget(rest), true)).toEqual(rowsOf(documents, true));
    expect(await relationRowCounts(rest)).toEqual(expectedRelationRowCounts());
  });

  it('keeps supersession and the decay state', async () => {
    const everything = await rest('GET', '/memories?namespace=fixture-archive&limit=1000&includeInvalidated=true');
    expect(everything.status).toBe(200);
    expect(everything.body.total).toBe(archive.memories.length);
    // Decay continues from the time of the export, not from the time of the import.
    const anchors = new Set((everything.body.data as Array<{ metadata: { lastDecayCalculation: string } }>)
      .map((memory) => memory.metadata.lastDecayCalculation));
    expect([...anchors]).toEqual([EXPORTED_AT]);

    const current = await rest('GET', '/memories?namespace=fixture-archive&limit=1000');
    expect(current.status).toBe(200);
    expect((current.body.data as Array<{ id: { id: string } }>).map((memory) => memory.id.id).sort())
      .toEqual(archive.memories.filter((memory) => !memory.invalidated).map((memory) => memory.id).sort());
  });

  it('a second import changes nothing', async () => {
    const before = rowsOf(await readTarget(rest), true);
    for (const document of documents) {
      const reply = await importLegacy(document);
      expect(reply.status).toBe(200);
      expect(reply.body.memories).toMatchObject({ created: 0, unchanged: document.memories.length, diverged: 0 });
      expect(reply.body.relations).toMatchObject({ created: 0, unchanged: document.relations.length, deferred: 0 });
    }
    expect(rowsOf(await readTarget(rest), true)).toEqual(before);
    expect((await rest('GET', '/stats')).body.byNamespace).toEqual(countBy(allMemories, (memory) => memory.namespace));
    expect(await relationRowCounts(rest)).toEqual(expectedRelationRowCounts());
  });

  it('refuses a document that fails an integrity check and writes nothing', async () => {
    // The header is consistent, but the content does not hash to its declared content hash.
    const forged = {
      ...archive.memories[0]!,
      id: '01J5K2M4N6C000000000000999',
      content: 'Fixture note that is not part of the source.',
    };
    expect((await importLegacy(sealPmf('fixture-archive', [forged], []))).status).toBe(400);

    const wrongChecksum = {
      ...archive,
      header: { ...archive.header, integrity: { ...archive.header.integrity, checksum: '00000000' } },
    };
    expect((await importLegacy(wrongChecksum)).status).toBe(400);
    expect((await importLegacy({ ...archive, memories: archive.memories.slice(1) })).status).toBe(400);
    expect((await importLegacy({ memories: [], relations: [] })).status).toBe(400);

    expect((await rest('GET', '/stats')).body.total).toBe(allMemories.length);
    expect((await rest('GET', '/memories/fixture-archive/01J5K2M4N6C000000000000999')).status).toBe(404);
  });

  it('refuses content that the namespace already holds under another id', async () => {
    const twin = { ...archive.memories[0]!, id: '01J5K2M4N6C000000000000998' };
    const reply = await importLegacy(sealPmf('fixture-archive', [twin], []));
    expect(reply.status).toBe(409);
    expect((await rest('GET', '/stats')).body.total).toBe(allMemories.length);
  });

  it('does not overwrite a memory whose legacy id already holds other content', async () => {
    const original = archive.memories[0]!;
    const content = 'Fixture note archive-000, edited in the source after the first run.';
    const edited = { ...original, content, contentHash: sha256(content) };
    const reply = await importLegacy(sealPmf('fixture-archive', [edited], []));
    expect(reply.status).toBe(200);
    expect(reply.body.memories).toMatchObject({ total: 1, created: 0, unchanged: 0, diverged: 1 });
    const stored = await rest('GET', `/memories/fixture-archive/${original.id}`);
    expect(stored.status).toBe(200);
    expect(stored.body.content).toBe(original.content);
  });

  it('reports a stored relation with another type or other ends as diverged and keeps it', async () => {
    const retyped = { ...archive.relations[0]!, type: archive.relations[0]!.type === 'supports' ? 'causes' : 'supports' };
    const second = archive.relations[1]!;
    const elsewhere = archive.memories.find((memory) => memory.id !== second.from && memory.id !== second.to)!;
    const moved = { ...second, to: elsewhere.id };
    const turned = { ...archive.relations[2]!, from: archive.relations[2]!.to, to: archive.relations[2]!.from };
    const rest3 = archive.relations.slice(3);

    const reply = await importLegacy(sealPmf('fixture-archive', archive.memories, [retyped, moved, turned, ...rest3]));
    expect(reply.status).toBe(200);
    expect(reply.body.relations).toMatchObject({
      total: archive.relations.length,
      created: 0,
      unchanged: rest3.length,
      deferred: 0,
      diverged: 3,
    });
    // Without the time of the last access: an earlier test of this block has read a memory, and a read moves it.
    expect(rowsOf(await readTarget(rest, ['fixture-archive']), false)).toEqual(rowsOf([archive], false));
  });

  it('reports a stored memory with other tags, salience, confidence or decay rate as diverged and keeps it', async () => {
    const changed = archive.memories.map((memory, index) => {
      const { metadata } = memory;
      if (index === 3) return { ...memory, metadata: { ...metadata, tags: [...metadata.tags, 'added-later'] } };
      if (index === 4) return { ...memory, metadata: { ...metadata, salience: metadata.salience + 1 } };
      if (index === 5) return { ...memory, metadata: { ...metadata, confidence: metadata.confidence / 2 } };
      if (index === 6) return { ...memory, metadata: { ...metadata, decayRate: metadata.decayRate + 1 } };
      return memory;
    });

    const reply = await importLegacy(sealPmf('fixture-archive', changed, archive.relations));
    expect(reply.status).toBe(200);
    expect(reply.body.memories).toMatchObject({
      total: archive.memories.length,
      created: 0,
      unchanged: archive.memories.length - 4,
      diverged: 4,
    });
    expect(rowsOf(await readTarget(rest, ['fixture-archive']), false)).toEqual(rowsOf([archive], false));
  });

  it('needs an admin token that is not bound to a namespace', async () => {
    const writer = await mintToken('agent', { agentId: 'fixture-agent' });
    const boundWriter = await mintToken('agent', { agentId: 'fixture-agent', namespaceClaim: 'fixture-archive' });
    const boundAdmin = await mintToken('admin-full', { namespaceClaim: 'fixture-archive' });
    expect((await importLegacy(archive, { token: null })).status).toBe(401);
    expect((await importLegacy(archive, { token: writer })).status).toBe(403);
    expect((await importLegacy(archive, { token: boundWriter })).status).toBe(403);
    expect((await importLegacy(archive, { token: boundAdmin })).status).toBe(403);
  });
});

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], env: Record<string, string>): Promise<CliResult> {
  return new Promise((resolve) => {
    const proc = spawn('node', ['packages/cli/dist/index.js', ...args], {
      env: { ...process.env, ...env },
      cwd: process.cwd(),
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk: Buffer) => { stdout += String(chunk); });
    proc.stderr.on('data', (chunk: Buffer) => { stderr += String(chunk); });
    proc.on('close', (code) => resolve({ code: code ?? 0, stdout, stderr }));
    proc.stdin.end();
  });
}

/** The `data` of the one JSON line a successful `--json` run prints. */
function reportOf(result: CliResult): any {
  const line = result.stdout.trim().split('\n').pop() ?? '';
  try {
    return (JSON.parse(line) as { data?: unknown }).data ?? {};
  } catch {
    return {};
  }
}

/** The `hint` of the one JSON line a failed `--json` run prints on stderr. */
function hintOf(result: CliResult): string {
  const line = result.stderr.trim().split('\n').pop() ?? '';
  try {
    return String((JSON.parse(line) as { hint?: unknown }).hint ?? '');
  } catch {
    return '';
  }
}

/**
 * What v2 exports while its decay run reorders the memories between two
 * pages: the memories at `lost` fall out, as many others come twice, and a
 * relation is exported only with a memory of the namespace that is.
 */
function reorderedExport(document: Pmf, lost: number[]): Pmf {
  const namespace = document.memories[0]!.namespace;
  const gone = new Set(lost.map((index) => document.memories[index]!.id));
  const kept = document.memories.filter((memory) => !gone.has(memory.id));
  const shown = new Set(kept.map((memory) => memory.id));
  return {
    ...document,
    memories: [...kept, ...kept.slice(0, gone.size)],
    relations: document.relations.filter((relation) => (
      (relation.fromNs === namespace && shown.has(relation.from)) || (relation.toNs === namespace && shown.has(relation.to))
    )),
  };
}

/** Memories for an export that takes the import several seconds. */
function bulkMemories(namespace: string, count: number): PmfMemory[] {
  const start = Date.parse('2025-04-01T00:00:00.000Z');
  return Array.from({ length: count }, (_, index) => {
    const content = `Bulk fixture note ${namespace} ${index}: shelf ${index % 97} holds crate ${index}.`;
    const created = new Date(start + index * 1000).toISOString();
    return {
      id: `01J5K2M4N8X${String(index).padStart(15, '0')}`,
      namespace,
      content,
      contentHash: sha256(content),
      memoryType: 'semantic',
      created,
      accessed: created,
      version: 1,
      metadata: {
        confidence: 1,
        salience: 5,
        decayRate: 30,
        effectiveSalience: 5,
        tags: [],
        entities: [],
        signals: [],
        source: { type: 'api', sessionId: null, documentId: null, agentId: null, timestamp: created },
      },
    };
  });
}

describe('K.14 POST /memories/import/legacy, repeated while an import runs', () => {
  let server: ShellServer;
  let rest: RestClient;

  beforeAll(async () => {
    rateLimitOff();
    server = await startShellServer();
    rest = restClient(server);
  });

  afterAll(async () => {
    await server?.stop();
    rateLimitRestore();
  });

  it('a run that is started again right after the client gave up ends well within the time limit', async () => {
    const memories = bulkMemories('fixture-bulk', 4000);
    const document = sealPmf('fixture-bulk', memories, []);

    // The client gives up as soon as the server has stored the first memories. The server goes on.
    const gaveUp = new AbortController();
    const first = fetch(`${server.restUrl}/memories/import/legacy`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${server.adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(document),
      signal: gaveUp.signal,
    }).then((response) => response.status, () => 'aborted');
    while ((await rest('GET', `/memories/fixture-bulk/${memories[0]!.id}`)).status !== 200) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    gaveUp.abort();
    expect(await first).toBe('aborted');

    const started = Date.now();
    const again = await rest('POST', '/memories/import/legacy', { body: document });
    const seconds = (Date.now() - started) / 1000;
    expect(again.status).toBe(200);
    expect(again.body.memories.total).toBe(memories.length);
    expect(again.body.memories.created + again.body.memories.unchanged).toBe(memories.length);
    expect(again.body.memories.unchanged).toBeGreaterThan(0);
    expect(again.body.memories.diverged).toBe(0);
    expect(seconds).toBeLessThan(20);

    const stored = (await readTarget(rest, ['fixture-bulk']))[0]!;
    expect(stored.memories.length).toBe(memories.length);
    expect(new Set(stored.memories.map((memory) => memory.id)).size).toBe(memories.length);
  });

  it('two imports of the same export at once store every memory once', async () => {
    const memories = bulkMemories('fixture-pair', 400);
    const document = sealPmf('fixture-pair', memories, []);

    const replies = await Promise.all([1, 2].map(() => rest('POST', '/memories/import/legacy', { body: document })));
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect(replies.reduce((sum, reply) => sum + reply.body.memories.created, 0)).toBe(memories.length);
    expect(replies.reduce((sum, reply) => sum + reply.body.memories.diverged, 0)).toBe(0);
    // One import after the other: the one that came second found everything stored.
    expect(replies.map((reply) => reply.body.memories.unchanged).sort((a, b) => a - b)).toEqual([0, memories.length]);

    const stored = (await readTarget(rest, ['fixture-pair']))[0]!;
    expect(new Set(stored.memories.map((memory) => memory.id)).size).toBe(memories.length);
    expect(stored.memories.length).toBe(memories.length);
  });
});

describe('K.14 novacortex migrate-v2', () => {
  let stub: EmbeddingStub;
  let legacy: LegacyStub;
  let server: ShellServer;
  let rest: RestClient;
  let home: string;

  const supersededOf = (document: Pmf): number => document.memories.filter((memory) => memory.invalidated).length;
  const relationTypes = Object.fromEntries(
    Object.entries(countBy(allRelations, (relation) => relation.type)).map(([type, count]) => [type, { source: count, target: count }]),
  );

  const migrate = (args: string[], env: Record<string, string> = {}): Promise<CliResult> => runCli(
    ['migrate-v2', ...args, '--json'],
    {
      NOVACORTEX_URL: server.restUrl,
      NOVACORTEX_TOKEN: server.adminToken,
      NOVACORTEX_LEGACY_TOKEN: '',
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      ...env,
    },
  );

  function expectEqualCounts(report: any): void {
    expect(report.countCheck?.ok).toBe(true);
    for (const namespace of NAMESPACES) {
      const document = fixture[namespace]!;
      expect(report.countCheck?.namespaces?.[namespace]?.memories)
        .toEqual({ source: document.memories.length, target: document.memories.length });
      expect(report.countCheck?.namespaces?.[namespace]?.superseded)
        .toEqual({ source: supersededOf(document), target: supersededOf(document) });
    }
    expect(report.countCheck?.relationTypes).toEqual(relationTypes);
  }

  beforeAll(async () => {
    rateLimitOff();
    home = mkdtempSync(path.join(tmpdir(), 'nc-migrate-v2-'));
    stub = await startEmbeddingStub();
    legacy = await startLegacyStub(fixture);
    server = await startShellServer({ env: { EMBEDDING_URL: stub.url, EMBEDDING_API_KEY: stub.apiKey } });
    rest = restClient(server);
  });

  afterAll(async () => {
    await server?.stop();
    await legacy?.close();
    await stub?.close();
    if (home) rmSync(home, { recursive: true, force: true });
    rateLimitRestore();
  });

  it('reads a legacy instance over REST and ends with equal counts', async () => {
    const result = await migrate(['--from', legacy.url], { NOVACORTEX_LEGACY_TOKEN: legacy.token });
    expect(result.code).toBe(0);
    const report = reportOf(result);
    // v1.3.2 lists `default` although it is empty. An empty namespace is not created.
    expect(report.source?.namespaces).toEqual(NAMESPACES);
    expect(report.imported?.memories).toMatchObject({ created: allMemories.length, unchanged: 0 });
    expect(report.imported?.relations).toMatchObject({ created: allRelations.length, unchanged: 0 });
    expectEqualCounts(report);

    expect(rowsOf(await readTarget(rest), false)).toEqual(rowsOf(documents, false));
    expect((await rest('GET', '/stats')).body.byNamespace).toEqual(countBy(allMemories, (memory) => memory.namespace));

    // The source is only read, and every request carries the token.
    expect(legacy.requests.length).toBeGreaterThan(0);
    expect(legacy.requests.filter((request) => !request.startsWith('GET '))).toEqual([]);
    expect(legacy.rejected).toBe(0);
    // Neither token shows up in the output.
    expect(result.stdout + result.stderr).not.toContain(legacy.token);
    expect(result.stdout + result.stderr).not.toContain(server.adminToken);
  });

  it('a second run from the exported files changes nothing', async () => {
    const before = rowsOf(await readTarget(rest), false);
    const result = await migrate(['--from', FIXTURE_DIR]);
    expect(result.code).toBe(0);
    const report = reportOf(result);
    expect(report.imported?.memories).toMatchObject({ created: 0, unchanged: allMemories.length });
    expect(report.imported?.relations).toMatchObject({ created: 0, unchanged: allRelations.length });
    expectEqualCounts(report);

    expect(rowsOf(await readTarget(rest), false)).toEqual(before);
    const stats = await rest('GET', '/stats');
    expect(stats.body.total).toBe(allMemories.length);
    expect(stats.body.byNamespace).toEqual(countBy(allMemories, (memory) => memory.namespace));
    expect(await relationRowCounts(rest)).toEqual(expectedRelationRowCounts());
  });

  it('after the backfill, semantic search finds the fixture notes', async () => {
    type Hit = { memory: { id: { id: string; namespace: string }; content: string } };
    const phrase = 'the cat sleeps on the sofa';
    const wanted = fixture['fixture-notes']!.memories
      .filter((memory) => !memory.invalidated && memory.content.includes(phrase))
      .map((memory) => memory.id)
      .sort();
    expect(wanted.length).toBeGreaterThan(5);

    // No word of the query occurs in a note: a hit can only come from the vector.
    const search = (): Promise<RestReply> => rest('POST', '/search', {
      body: { query: 'kitten dozing settee', namespace: 'fixture-notes', limit: 50 },
    });
    const matching = (reply: RestReply): number => (
      ((reply.body?.data ?? []) as Hit[]).filter((hit) => hit.memory.content.includes(phrase)).length
    );
    // The backfill runs in the background of the shell. Wait until it has reached every note.
    let reply = await search();
    for (let attempt = 0; attempt < 80 && matching(reply) < wanted.length; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      reply = await search();
    }
    expect(reply.status).toBe(200);
    expect(reply.body.mode).not.toBe('text');
    const hits = reply.body.data as Hit[];
    // Every current note about the subject ranks before every other note; superseded ones stay out.
    expect(hits.slice(0, wanted.length).map((hit) => hit.memory.id.id).sort()).toEqual(wanted);
    expect(hits.filter((hit) => hit.memory.id.namespace !== 'fixture-notes')).toEqual([]);
  });

  it('fails loudly when a source relation is missing in the target', async () => {
    const dangling = {
      ...archive.relations[0]!,
      id: '01J5K2M4N7C000000000000999',
      to: '01J5K2M4N6C000000000000999',
    };
    const file = path.join(home, 'dangling.pmf.json');
    writeFileSync(file, JSON.stringify(sealPmf('fixture-archive', archive.memories, [...archive.relations, dangling])));

    const result = await migrate(['--from', file]);
    expect(result.code).toBe(8);
    expect(result.stderr).toContain('count_mismatch');
    expect(result.stdout).not.toContain('"ok":true');
  });

  it('fails loudly when content under a legacy id differs, and does not overwrite it', async () => {
    const original = archive.memories[0]!;
    const content = 'Fixture note archive-000, edited in the source after the first run.';
    const edited = { ...original, content, contentHash: sha256(content) };
    const file = path.join(home, 'edited.pmf.json');
    writeFileSync(file, JSON.stringify(sealPmf('fixture-archive', [edited, ...archive.memories.slice(1)], archive.relations)));

    const result = await migrate(['--from', file]);
    expect(result.code).toBe(8);
    expect(result.stderr).toContain('content_mismatch');
    expect(result.stdout).not.toContain('"ok":true');
    const stored = await rest('GET', `/memories/fixture-archive/${original.id}`);
    expect(stored.body.content).toBe(original.content);
  });

  it('asks for the legacy token and never echoes it', async () => {
    const seen = legacy.requests.length;
    const missing = await migrate(['--from', legacy.url]);
    expect(missing.code).not.toBe(0);
    // Without a token the legacy instance is not contacted at all.
    expect(legacy.requests.length).toBe(seen);

    const wrong = ['not', 'the', 'legacy', 'token'].join('-');
    const refused = await migrate(['--from', legacy.url, '--token', wrong]);
    expect(refused.code).not.toBe(0);
    expect(legacy.rejected).toBeGreaterThan(0);
    expect(refused.stdout + refused.stderr).not.toContain(wrong);
    expect((await rest('GET', '/stats')).body.total).toBe(allMemories.length);
  });

  it('fails loudly when a relation is stored with another type than in the source', async () => {
    const first = archive.relations[0]!;
    const retyped = { ...first, type: first.type === 'supports' ? 'causes' : 'supports' };
    const file = path.join(home, 'retyped.pmf.json');
    writeFileSync(file, JSON.stringify(sealPmf('fixture-archive', archive.memories, [retyped, ...archive.relations.slice(1)])));

    const result = await migrate(['--from', file]);
    expect(result.code).toBe(8);
    expect(result.stderr).toContain('count_mismatch');
    expect(result.stdout).not.toContain('"ok":true');
    expect(rowsOf(await readTarget(rest, ['fixture-archive']), false)).toEqual(rowsOf([archive], false));
  });

  it('fails loudly when tags or salience of a memory changed in the source after the first run', async () => {
    const changed = archive.memories.map((memory, index) => {
      const { metadata } = memory;
      if (index === 3) return { ...memory, metadata: { ...metadata, tags: [...metadata.tags, 'added-later'] } };
      if (index === 4) return { ...memory, metadata: { ...metadata, salience: metadata.salience + 1 } };
      return memory;
    });
    const file = path.join(home, 'retagged.pmf.json');
    writeFileSync(file, JSON.stringify(sealPmf('fixture-archive', changed, archive.relations)));

    const result = await migrate(['--from', file]);
    expect(result.code).toBe(8);
    expect(result.stderr).toContain('record_mismatch');
    expect(result.stderr).toContain('tags');
    expect(result.stderr).toContain('salience');
    expect(result.stdout).not.toContain('"ok":true');
    expect(rowsOf(await readTarget(rest, ['fixture-archive']), false)).toEqual(rowsOf([archive], false));
  });

  it('passes when the target reorders its memories while it is exported', async () => {
    // The target holds the whole fixture. Its exports lose memories 1, 2 and 9 of each namespace, with the relation between 1 and 2.
    // The target exports in its own order, so the three are looked up by their ids.
    const proxy = await startTargetProxy(() => server.restUrl, (document: Pmf) => {
      const ids = [1, 2, 9].map((index) => fixture[document.memories[0]!.namespace]!.memories[index]!.id);
      return reorderedExport(document, ids.map((id) => document.memories.findIndex((memory) => memory.id === id)));
    });
    try {
      const result = await migrate(['--from', FIXTURE_DIR], { NOVACORTEX_URL: proxy.url });
      expect(result.code).toBe(0);
      const report = reportOf(result);
      expectEqualCounts(report);
      expect(report.reread).toEqual({ doubled: 3 * NAMESPACES.length, memories: 3 * NAMESPACES.length, relations: NAMESPACES.length });
      for (const namespace of NAMESPACES) {
        for (const index of [1, 2, 9]) {
          expect(proxy.requests).toContain(`GET /memories/${namespace}/${fixture[namespace]!.memories[index]!.id}`);
        }
      }
    } finally {
      await proxy.close();
    }
  });
});

/**
 * The check at the end of the command, against a target that accepts every
 * import and then holds something else than the source.
 */
describe('K.14 migrate-v2 count check', () => {
  let target: TargetStub;
  let home: string;
  let held: Record<string, Pmf>;

  const run = (): Promise<CliResult> => runCli(['migrate-v2', '--from', FIXTURE_DIR, '--json'], {
    NOVACORTEX_URL: target.url,
    NOVACORTEX_TOKEN: target.token,
    NOVACORTEX_LEGACY_TOKEN: '',
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
  });

  function expectRefused(result: CliResult, error: string): void {
    expect(result.code).toBe(8);
    expect(result.stderr).toContain(error);
    expect(result.stdout).not.toContain('"ok":true');
    // The import went through, the check stopped the run before the backfill.
    expect(target.requests.filter((request) => request === 'POST /memories/import/legacy').length).toBeGreaterThan(0);
    expect(target.requests).not.toContain('POST /memories/embeddings/generate');
  }

  const otherType = (type: string): string => (type === 'semantic' ? 'episodic' : 'semantic');

  beforeAll(async () => {
    home = mkdtempSync(path.join(tmpdir(), 'nc-migrate-v2-check-'));
    target = await startTargetStub();
  });

  beforeEach(() => {
    held = JSON.parse(JSON.stringify(fixture)) as Record<string, Pmf>;
    target.held = held;
    target.requests.length = 0;
  });

  afterAll(async () => {
    await target?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it('passes when the target holds what the source holds', async () => {
    const result = await run();
    expect(result.code).toBe(0);
    expect(reportOf(result).countCheck?.ok).toBe(true);
    expect(target.requests).toContain('POST /memories/embeddings/generate');
  });

  it('fails when a memory has another type in the target', async () => {
    const memory = held['fixture-archive']!.memories[0]!;
    memory.memoryType = otherType(memory.memoryType);
    expectRefused(await run(), 'count_mismatch');
  });

  it('fails when two memories have exchanged their types in the target', async () => {
    const memories = held['fixture-archive']!.memories;
    const first = memories[0]!;
    const second = memories.find((memory) => memory.memoryType !== first.memoryType)!;
    [first.memoryType, second.memoryType] = [second.memoryType, first.memoryType];
    // Every count is equal. Only the comparison record by record can see it.
    expectRefused(await run(), 'record_mismatch');
  });

  it('fails when a relation has another type in the target', async () => {
    const relation = held['fixture-archive']!.relations[0]!;
    relation.type = relation.type === 'supports' ? 'causes' : 'supports';
    expectRefused(await run(), 'count_mismatch');
  });

  it('fails when a relation has other ends in the target', async () => {
    const { memories, relations } = held['fixture-archive']!;
    const relation = relations[0]!;
    relation.to = memories.find((memory) => memory.id !== relation.from && memory.id !== relation.to)!.id;
    expectRefused(await run(), 'record_mismatch');
  });

  it('fails when a relation has another strength or direction flag in the target', async () => {
    held['fixture-archive']!.relations[0]!.strength /= 2;
    expectRefused(await run(), 'record_mismatch');

    held = JSON.parse(JSON.stringify(fixture)) as Record<string, Pmf>;
    target.held = held;
    target.requests.length = 0;
    const relation = held['fixture-archive']!.relations[0]!;
    relation.bidirectional = !relation.bidirectional;
    expectRefused(await run(), 'record_mismatch');
  });

  it('fails when a relation points the other way in the target', async () => {
    const relation = held['fixture-projects']!.relations.find((candidate) => candidate.fromNs !== candidate.toNs)!;
    [relation.from, relation.fromNs, relation.to, relation.toNs] = [relation.to, relation.toNs, relation.from, relation.fromNs];
    for (const twin of held['fixture-notes']!.relations.filter((candidate) => candidate.id === relation.id)) Object.assign(twin, relation);
    expectRefused(await run(), 'record_mismatch');
  });

  it('fails when a memory has other tags in the target', async () => {
    held['fixture-notes']!.memories[7]!.metadata.tags.push('target-only');
    expectRefused(await run(), 'record_mismatch');
  });

  it('fails when a memory has another salience, confidence or decay rate in the target', async () => {
    for (const field of ['salience', 'confidence', 'decayRate'] as const) {
      held = JSON.parse(JSON.stringify(fixture)) as Record<string, Pmf>;
      target.held = held;
      target.requests.length = 0;
      held['fixture-projects']!.memories[2]!.metadata[field] += 0.25;
      expectRefused(await run(), 'record_mismatch');
    }
  });

  it('passes when only the tag order differs in the target', async () => {
    const memory = held['fixture-notes']!.memories.find((candidate) => candidate.metadata.tags.length > 1)!;
    memory.metadata.tags.reverse();
    expect((await run()).code).toBe(0);
  });

  it('fails when a memory is missing in the target', async () => {
    held['fixture-notes']!.memories.splice(5, 1);
    expectRefused(await run(), 'count_mismatch');
  });

  it('fails when a relation is missing in the target', async () => {
    held['fixture-archive']!.relations.pop();
    expectRefused(await run(), 'count_mismatch');
  });

  it('fails when a superseded memory is current in the target', async () => {
    const memory = held['fixture-projects']!.memories.find((candidate) => candidate.invalidated)!;
    delete memory.invalidated;
    expectRefused(await run(), 'count_mismatch');
  });

  it('the hint names the kind of difference', async () => {
    const again = (): void => {
      held = JSON.parse(JSON.stringify(fixture)) as Record<string, Pmf>;
      target.held = held;
      target.requests.length = 0;
    };
    const relationRule = /both of its memories/i;

    const memory = held['fixture-archive']!.memories[0]!;
    memory.memoryType = otherType(memory.memoryType);
    let result = await run();
    expectRefused(result, 'count_mismatch');
    expect(hintOf(result)).toMatch(/another type/i);
    expect(hintOf(result)).not.toMatch(relationRule);
    expect(hintOf(result)).not.toMatch(/supersed/i);

    again();
    const relation = held['fixture-archive']!.relations[0]!;
    relation.type = relation.type === 'supports' ? 'causes' : 'supports';
    result = await run();
    expectRefused(result, 'count_mismatch');
    expect(hintOf(result)).toMatch(/another type/i);
    expect(hintOf(result)).not.toMatch(relationRule);

    again();
    delete held['fixture-projects']!.memories.find((candidate) => candidate.invalidated)!.invalidated;
    result = await run();
    expectRefused(result, 'count_mismatch');
    expect(hintOf(result)).toMatch(/supersed/i);
    expect(hintOf(result)).not.toMatch(relationRule);
    expect(hintOf(result)).not.toMatch(/another type/i);

    again();
    held['fixture-archive']!.relations.pop();
    result = await run();
    expectRefused(result, 'count_mismatch');
    expect(hintOf(result)).toMatch(relationRule);
    expect(hintOf(result)).not.toMatch(/another type/i);

    again();
    held['fixture-notes']!.memories.splice(5, 1);
    result = await run();
    expectRefused(result, 'count_mismatch');
    expect(hintOf(result)).toMatch(/not stored in the target/i);
    expect(hintOf(result)).not.toMatch(/another type/i);
    expect(hintOf(result)).not.toMatch(/supersed/i);
  });

  it('fails when a memory sits in another namespace of the target', async () => {
    // The totals are equal: one namespace holds one memory less, another one more.
    const [moved] = held['fixture-archive']!.memories.splice(0, 1);
    held['fixture-notes']!.memories.push({ ...moved!, namespace: 'fixture-notes' });
    expectRefused(await run(), 'count_mismatch');
  });
});

/**
 * The export of v2 is read page by page, in the order of the effective
 * salience. While the decay run of the target recalculates it, a memory can
 * come twice and another not at all. The command must not take that for a
 * loss: it reads what the export misses by id.
 */
describe('K.14 migrate-v2 check against a target that reorders while it is exported', () => {
  let target: TargetStub;
  let home: string;
  let records: Record<string, Pmf>;
  const lost = [1, 2, 9];
  const lostIds = (namespace: string): string[] => lost.map((index) => fixture[namespace]!.memories[index]!.id);
  const readsById = (): string[] => target.requests.filter((request) => /^GET \/memories\/fixture-[a-z]+\/[^/]+$/.test(request));

  const run = (): Promise<CliResult> => runCli(['migrate-v2', '--from', FIXTURE_DIR, '--json'], {
    NOVACORTEX_URL: target.url,
    NOVACORTEX_TOKEN: target.token,
    NOVACORTEX_LEGACY_TOKEN: '',
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
  });

  function expectRefused(result: CliResult, error: string): void {
    expect(result.code).toBe(8);
    expect(result.stderr).toContain(error);
    expect(result.stdout).not.toContain('"ok":true');
    expect(target.requests).not.toContain('POST /memories/embeddings/generate');
    // The hint says why the export was not trusted and that the record was looked up on its own.
    expect(hintOf(result)).toMatch(/decay/i);
    expect(hintOf(result)).toMatch(/read again by (its|their) id/i);
  }

  beforeAll(async () => {
    home = mkdtempSync(path.join(tmpdir(), 'nc-migrate-v2-reorder-'));
    target = await startTargetStub();
  });

  beforeEach(() => {
    records = JSON.parse(JSON.stringify(fixture)) as Record<string, Pmf>;
    target.records = records;
    target.held = { ...fixture, 'fixture-notes': reorderedExport(fixture['fixture-notes']!, lost) };
    target.requests.length = 0;
  });

  afterAll(async () => {
    await target?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it('the reordered export holds memories twice and misses others with their relation', () => {
    const exported = reorderedExport(fixture['fixture-notes']!, lost);
    const ids = exported.memories.map((memory) => memory.id);
    expect(ids.length).toBe(fixture['fixture-notes']!.memories.length);
    expect(new Set(ids).size).toBe(ids.length - lost.length);
    expect(exported.relations.length).toBe(fixture['fixture-notes']!.relations.length - 1);
  });

  it('passes when every memory and relation that the export misses is stored', async () => {
    const result = await run();
    expect(result.code).toBe(0);
    const report = reportOf(result);
    expect(report.countCheck?.ok).toBe(true);
    expect(report.countCheck?.namespaces?.['fixture-notes']?.memories)
      .toEqual({ source: fixture['fixture-notes']!.memories.length, target: fixture['fixture-notes']!.memories.length });
    expect(report.reread).toEqual({ doubled: lost.length, memories: lost.length, relations: 1 });
    expect(readsById().sort()).toEqual(lostIds('fixture-notes').map((id) => `GET /memories/fixture-notes/${id}`).sort());
    expect(target.requests).toContain('POST /memories/embeddings/generate');
  });

  it('reads nothing by id when the export is complete', async () => {
    target.held = fixture;
    const result = await run();
    expect(result.code).toBe(0);
    expect(reportOf(result).reread).toEqual({ doubled: 0, memories: 0, relations: 0 });
    expect(readsById()).toEqual([]);
  });

  it('fails when a memory that the export misses is not stored either', async () => {
    const id = lostIds('fixture-notes')[2]!;
    records['fixture-notes']!.memories = records['fixture-notes']!.memories.filter((memory) => memory.id !== id);
    const result = await run();
    expectRefused(result, 'count_mismatch');
    expect(result.stderr).toContain(id);
    expect(result.stderr).not.toContain(lostIds('fixture-notes')[0]!);
  });

  it('fails when a memory that the export misses is stored with another type', async () => {
    const memory = records['fixture-notes']!.memories[lost[2]!]!;
    memory.memoryType = memory.memoryType === 'semantic' ? 'episodic' : 'semantic';
    const result = await run();
    expectRefused(result, 'count_mismatch');
    expect(result.stderr).toContain(memory.id);
  });

  it('fails when a memory that the export misses is stored with other tags', async () => {
    const memory = records['fixture-notes']!.memories[lost[2]!]!;
    memory.metadata.tags.push('target-only');
    const result = await run();
    expectRefused(result, 'record_mismatch');
    expect(result.stderr).toContain(memory.id);
  });

  it('fails when a relation that the export misses is not stored either', async () => {
    const [older, newer] = lostIds('fixture-notes');
    const relation = fixture['fixture-notes']!.relations.find((candidate) => candidate.from === newer && candidate.to === older)!;
    records['fixture-notes']!.relations = records['fixture-notes']!.relations.filter((candidate) => candidate.id !== relation.id);
    const result = await run();
    expectRefused(result, 'count_mismatch');
    expect(result.stderr).toContain(relation.id);
  });

  it('fails when a relation that the export misses is stored with another type', async () => {
    const [older, newer] = lostIds('fixture-notes');
    const relation = records['fixture-notes']!.relations.find((candidate) => candidate.from === newer && candidate.to === older)!;
    relation.type = 'references';
    const result = await run();
    expectRefused(result, 'count_mismatch');
    expect(result.stderr).toContain(relation.id);
  });
});

/**
 * What the command does when the legacy instance cannot tell it everything:
 * v1.3.2 lists its namespaces from its first 1,000 memories and counts its
 * first 10,000. The target accepts every import, so a run that goes on is seen.
 */
describe('K.14 migrate-v2 source checks', () => {
  let legacy: LegacyStub;
  let target: TargetStub;
  let home: string;

  const run = (args: string[]): Promise<CliResult> => runCli(['migrate-v2', ...args, '--json'], {
    NOVACORTEX_URL: target.url,
    NOVACORTEX_TOKEN: target.token,
    NOVACORTEX_LEGACY_TOKEN: legacy.token,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
  });

  /** The run ended before anything was sent to the target. */
  function expectStopped(result: CliResult, error: string): void {
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(error);
    expect(result.stdout).not.toContain('"ok":true');
    expect(target.requests).toEqual([]);
  }

  beforeAll(async () => {
    home = mkdtempSync(path.join(tmpdir(), 'nc-migrate-v2-source-'));
    legacy = await startLegacyStub(fixture);
    target = await startTargetStub();
  });

  beforeEach(() => {
    legacy.answer = undefined;
    legacy.requests.length = 0;
    target.held = JSON.parse(JSON.stringify(fixture)) as Record<string, Pmf>;
    target.requests.length = 0;
  });

  afterAll(async () => {
    await legacy?.close();
    await target?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it('stops when the legacy instance counts 10,000 memories and no namespace is named', async () => {
    legacy.answer = (pathname, _nth, body) => (pathname === '/stats' ? { body: { ...body, total: 10000 } } : undefined);
    const result = await run(['--from', legacy.url]);
    expectStopped(result, 'namespaces_truncated');
    expect(result.stderr).toContain('--namespace');
    expect(legacy.requests.filter((request) => request.includes('/memories/export/'))).toEqual([]);
  });

  it('migrates the named namespaces of an instance that counts 10,000 memories', async () => {
    legacy.answer = (pathname, _nth, body) => (pathname === '/stats' ? { body: { ...body, total: 10000 } } : undefined);
    const result = await run(['--from', legacy.url, '--namespace', ...NAMESPACES]);
    expect(result.code).toBe(0);
    expect(reportOf(result).source?.memories).toBe(allMemories.length);
    expect(target.requests).toContain('POST /memories/import/legacy');
  });

  it('stops when the legacy instance cannot count its memories and no namespace is named', async () => {
    legacy.answer = (pathname) => (pathname === '/stats' ? { status: 500, body: { error: 'internal_error' } } : undefined);
    const result = await run(['--from', legacy.url]);
    expectStopped(result, 'namespaces_unknown');
    expect(result.stderr).toContain('--namespace');
  });

  it('stops when a namespace exports fewer memories than the legacy instance counts in it', async () => {
    const counted = fixture['fixture-notes']!.memories.length + 4;
    legacy.answer = (pathname, _nth, body) => (
      pathname === '/stats' ? { body: { ...body, byNamespace: { ...body.byNamespace, 'fixture-notes': counted } } } : undefined
    );
    const result = await run(['--from', legacy.url]);
    expectStopped(result, 'source_incomplete');
    expect(result.stderr).toContain('fixture-notes');
  });

  it('stops when the legacy instance counts memories in a namespace that exports nothing', async () => {
    legacy.answer = (pathname, _nth, body) => (
      pathname === '/stats' ? { body: { ...body, byNamespace: { ...body.byNamespace, 'fixture-lost': 7 } } } : undefined
    );
    const result = await run(['--from', legacy.url]);
    expectStopped(result, 'source_incomplete');
    expect(result.stderr).toContain('fixture-lost');
  });

  it('goes on when a namespace exports more memories than the cached count says', async () => {
    const counted = fixture['fixture-notes']!.memories.length - 3;
    legacy.answer = (pathname, _nth, body) => (
      pathname === '/stats' ? { body: { ...body, byNamespace: { ...body.byNamespace, 'fixture-notes': counted } } } : undefined
    );
    const result = await run(['--from', legacy.url]);
    expect(result.code).toBe(0);
    expect(reportOf(result).source?.memories).toBe(allMemories.length);
  });

  it('refuses a named namespace that the legacy instance does not hold', async () => {
    expectStopped(await run(['--from', legacy.url, '--namespace', 'fixture-archiv']), 'namespace_not_found');

    const mixed = await run(['--from', legacy.url, '--namespace', 'fixture-archive', 'fixture-archiv']);
    expectStopped(mixed, 'namespace_not_found');
    expect(mixed.stderr).toContain('fixture-archiv');
  });

  /** What v1.3.2 exports when its decay run reorders the memories between two pages: one twice, one not at all. */
  function reordered(namespace: string): unknown {
    const { memories, relations } = fixture[namespace]!;
    return sealPmf(namespace, [...memories.slice(0, -1), memories[0]!], relations);
  }

  it('exports a namespace again when the first export holds a memory twice', async () => {
    const route = '/memories/export/fixture-notes/pmf';
    legacy.answer = (pathname, nth) => (pathname === route && nth === 1 ? { body: reordered('fixture-notes') } : undefined);
    const result = await run(['--from', legacy.url]);
    expect(result.code).toBe(0);
    expect(reportOf(result).source?.memories).toBe(allMemories.length);
    expect(legacy.requests.filter((request) => request === `GET ${route}`).length).toBe(2);
  });

  it('stops with a hint to export again when a namespace keeps exporting a memory twice', async () => {
    const route = '/memories/export/fixture-notes/pmf';
    legacy.answer = (pathname) => (pathname === route ? { body: reordered('fixture-notes') } : undefined);
    const result = await run(['--from', legacy.url]);
    expectStopped(result, 'source_duplicates');
    expect(result.stderr).toContain('fixture-notes');
    expect(result.stderr).toMatch(/run the command again/i);
    expect(legacy.requests.filter((request) => request === `GET ${route}`).length).toBe(2);
  });

  it('stops with a hint to export again when an exported file holds a memory twice', async () => {
    const file = path.join(home, 'reordered.pmf.json');
    writeFileSync(file, JSON.stringify(reordered('fixture-archive')));
    const result = await run(['--from', file]);
    expectStopped(result, 'source_duplicates');
    expect(result.stderr).toMatch(/export the namespace again/i);
  });

  it('names the way out when the legacy instance ends an export after its time limit', async () => {
    const route = '/memories/export/fixture-notes/pmf';
    const timedOut = { error: 'Request timeout', code: 'TIMEOUT', message: 'Request timed out after 60000ms', retryable: true };
    legacy.answer = (pathname) => (pathname === route ? { status: 504, body: timedOut } : undefined);
    const result = await run(['--from', legacy.url]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('legacy_export_timeout');
    expect(result.stderr).toContain('fixture-notes');
    expect(hintOf(result)).toMatch(/60 seconds/);
    expect(hintOf(result)).toContain('exportNamespacePMF');
    expect(hintOf(result)).toContain('--from');
    expect(result.stdout).not.toContain('"ok":true');
    expect(target.requests).toEqual([]);
  });

  it('refuses a named namespace that no exported file holds', async () => {
    expectStopped(await run(['--from', FIXTURE_DIR, '--namespace', 'fixture-archiv']), 'namespace_not_found');

    const mixed = await run(['--from', FIXTURE_DIR, '--namespace', 'fixture-notes', 'fixture-note']);
    expectStopped(mixed, 'namespace_not_found');
    expect(mixed.stderr).toContain('fixture-note');
  });
});
