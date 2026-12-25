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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEmbeddingStub, type EmbeddingStub } from '../helpers/mcp.js';
import { mintToken, restClient, type RestCall, type RestClient, type RestReply } from '../helpers/rest.js';
import { startShellServer, type ShellServer } from '../helpers/shell-server.js';
import { EXPORTED_AT, FIXTURE_DIR, buildLegacyFixture, sealPmf, serialize } from './fixtures/build-legacy-fixture.mjs';
import { startLegacyStub, type LegacyStub } from './fixtures/legacy-stub.js';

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
});
