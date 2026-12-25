/**
 * `novacortex migrate-v2 --from <url | file | directory>` moves the memories
 * of a v1.3.2 instance into the v2 instance of the active profile.
 *
 * The source is read through its PMF exports, either over its REST API or
 * from files exported earlier. The target stores every record under its
 * legacy id, so a run can be repeated. After the import the command reads the
 * target back, compares it with the source by count and record by record, and
 * fails when they differ.
 */
import { Command } from 'commander';
import kleur from 'kleur';
import prompts from 'prompts';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { resolveActiveProfile } from '../config/resolve.js';
import { CliError, InsufficientScopeError, InvalidTokenError, ServerUnreachableError } from '../lib/errors.js';
import { failure, info, success, warn } from '../lib/output.js';
import { CLI_USER_AGENT } from '../lib/version.js';

/** Exit code when source and target differ after the import. */
const CHECK_FAILED = 8;
/** v1.3.2 reads at most this many memories for its statistics. */
const LEGACY_COUNT_LIMIT = 10000;
const LEGACY_TOKEN_ENV = 'NOVACORTEX_LEGACY_TOKEN';
const EXPORT_TIMEOUT_MS = 300_000;
const MAX_LISTED = 5;

class MigrateError extends CliError {
  constructor(readonly code: string, readonly exitCode: number, message: string, readonly hint?: string, readonly data?: unknown) {
    super(message);
  }
}

interface PmfMemory {
  id: string;
  namespace: string;
  contentHash: string;
  memoryType: string;
  invalidated?: string | null;
  metadata?: { confidence?: number; salience?: number; decayRate?: number; tags?: string[] };
}

interface PmfRelation {
  id: string;
  from: string;
  fromNs: string;
  to: string;
  toNs: string;
  type: string;
  strength?: number;
  bidirectional?: boolean;
}

interface Records {
  memories: Map<string, PmfMemory>;
  relations: Map<string, PmfRelation>;
}

interface PmfDocument {
  header: { magic: string };
  memories: PmfMemory[];
  relations: PmfRelation[];
}

interface ImportResult {
  memories: { total: number; created: number; unchanged: number; diverged: number };
  relations: { total: number; created: number; unchanged: number; deferred: number; diverged?: number };
}

interface Pair { source: number; target: number }

/** A record that both sides hold under the same id, with the attributes in which they differ. */
interface Difference { id: string; fields: string[] }

interface Options {
  from: string;
  token?: string;
  namespace?: string[];
  profile?: string;
  json?: boolean;
  dryRun?: boolean;
  skipBackfill?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Tokens in use. A server may repeat a token in its answer; it is removed from everything that is printed. */
const secrets = new Set<string>();

function safe(text: string): string {
  let clean = text;
  for (const secret of secrets) clean = clean.split(secret).join('[redacted]');
  // Names and messages come from a server. Control characters would reach the terminal.
  return clean.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '?');
}
const memoryKey = (memory: { namespace: string; id: string }): string => `${memory.namespace}\u0000${memory.id}`;

function asDocument(value: unknown, origin: string): PmfDocument {
  const valid = isRecord(value)
    && isRecord(value['header'])
    && value['header']['magic'] === 'NCPMF'
    && Array.isArray(value['memories'])
    && Array.isArray(value['relations'])
    && value['memories'].every((memory) => isRecord(memory) && typeof memory['id'] === 'string' && typeof memory['namespace'] === 'string')
    && value['relations'].every((relation) => isRecord(relation) && typeof relation['id'] === 'string');
  if (!valid) throw new MigrateError('invalid_source', 2, `${origin} is not a PMF export`, 'Expected the JSON that GET /memories/export/<namespace>/pmf returns.');
  return value as unknown as PmfDocument;
}

interface Reply { status: number; body: unknown; retryAfter: number }

/** One JSON request. The token is sent as a header and never becomes part of a message. */
async function request(method: string, url: string, token: string, body?: unknown): Promise<Reply> {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'User-Agent': CLI_USER_AGENT,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    // A redirect could carry the token to another host.
    redirect: 'manual',
    signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS),
  });
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  return { status: response.status, body: parsed, retryAfter: Number(response.headers.get('retry-after')) || 0 };
}

const messageOf = (reply: Reply): string => {
  const body = isRecord(reply.body) ? reply.body : {};
  const text = body['message'] ?? body['error'];
  return typeof text === 'string' ? text : `HTTP ${reply.status}`;
};

/** Reads the source instance. Only GET requests are sent to it. */
class LegacySource {
  constructor(private readonly base: string, private readonly token: string) {}

  private async get(route: string): Promise<Reply> {
    let reply: Reply;
    try {
      reply = await request('GET', `${this.base}${route}`, this.token);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new MigrateError('legacy_unreachable', 4, `Cannot reach the legacy instance: ${reason}`);
    }
    if (reply.status === 401 || reply.status === 403) {
      throw new MigrateError('legacy_unauthorized', 3, `The legacy instance refused the token (HTTP ${reply.status})`,
        'The token needs the scopes memories:read and namespaces:read on the legacy instance.');
    }
    if (reply.status >= 300 && reply.status < 400) {
      throw new MigrateError('legacy_redirect', 2, 'The legacy instance answered with a redirect', 'Pass the final address of its REST API to --from.');
    }
    return reply;
  }

  /**
   * The memories per namespace as the instance counts them, or `null` when it
   * does not answer or when the count is cut off: v1.3.2 counts its first
   * 10,000 memories and caches the answer for 30 seconds.
   */
  async counts(): Promise<{ total: number; byNamespace: Record<string, number> } | 'truncated' | null> {
    const stats = await this.get('/stats');
    const body = isRecord(stats.body) ? stats.body : {};
    const byNamespace = body['byNamespace'];
    if (stats.status !== 200 || typeof body['total'] !== 'number' || !isRecord(byNamespace)) return null;
    if (body['total'] >= LEGACY_COUNT_LIMIT) return 'truncated';
    const counted: Record<string, number> = {};
    for (const [name, count] of Object.entries(byNamespace)) if (typeof count === 'number') counted[name] = count;
    return { total: body['total'], byNamespace: counted };
  }

  /** Further names from the namespace list. It is a sample of 1,000 memories, so it only adds to the counts. */
  async listed(): Promise<string[]> {
    const reply = await this.get('/namespaces');
    const data = isRecord(reply.body) ? reply.body['data'] : undefined;
    return reply.status === 200 && Array.isArray(data) ? data.filter((name): name is string => typeof name === 'string') : [];
  }

  /**
   * v1.3.2 reads an export page by page while its decay run can reorder the
   * memories; then one memory is exported twice and another not at all. Such
   * an export is asked for once more.
   */
  async export(namespace: string): Promise<PmfDocument> {
    for (let attempt = 1; ; attempt += 1) {
      const reply = await this.get(`/memories/export/${encodeURIComponent(namespace)}/pmf`);
      if (reply.status === 504) {
        throw new MigrateError('legacy_export_timeout', 1, `The legacy instance ended the export of namespace '${namespace}' after its time limit (HTTP 504)`,
          'v1.3.2 ends every request after 60 seconds, and the export of this namespace takes longer. Nothing was written to the target. '
          + 'Export the namespace to a file on the host of the legacy instance with exportNamespacePMF of its memory service '
          + '(the migration guide has the script), then pass the file or its directory to --from.');
      }
      if (reply.status !== 200) {
        throw new MigrateError('legacy_export_failed', 1, `Export of namespace '${namespace}' failed: ${messageOf(reply)}`);
      }
      const document = asDocument(reply.body, `The export of namespace '${namespace}'`);
      const doubled = doubledIds(document);
      if (doubled.length === 0) return document;
      if (attempt === 2) {
        throw new MigrateError('source_duplicates', 2,
          `The export of namespace '${namespace}' holds ${doubled.length} memory ids more than once, also on a second attempt (${listed(doubled)})`,
          'The legacy instance reorders its memories while it recalculates their decay, and an export that runs at that time is not complete. '
          + 'Nothing was written to the target. Wait a minute and run the command again.');
      }
    }
  }
}

async function legacyToken(opts: Options): Promise<string> {
  let token = opts.token || process.env[LEGACY_TOKEN_ENV] || '';
  if (!token && process.stdin.isTTY) {
    // The prompt goes to stderr so that stdout stays the report.
    const answer = await prompts({ type: 'password', name: 'token', message: 'API token of the legacy instance', stdout: process.stderr });
    if (typeof answer.token === 'string') token = answer.token;
  }
  if (token) {
    secrets.add(token);
    return token;
  }
  throw new MigrateError('legacy_token_missing', 2, 'No token for the legacy instance',
    `Set ${LEGACY_TOKEN_ENV}, or run the command in a terminal to be asked for it.`);
}

async function readRest(opts: Options, note: (line: string) => void): Promise<PmfDocument[]> {
  let url: URL;
  try {
    url = new URL(opts.from);
  } catch {
    throw new MigrateError('invalid_source', 2, '--from is not a valid address');
  }
  if (url.username || url.password) {
    throw new MigrateError('invalid_source', 2, '--from must not contain credentials', `Pass the token through ${LEGACY_TOKEN_ENV}.`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'http:' && !local && !opts.json) {
    warn('The legacy address is not https. The token and the memories cross the network unencrypted.');
  }
  // Nothing is sent to the legacy instance before a token is known.
  const source = new LegacySource(`${url.origin}${url.pathname.replace(/\/+$/, '')}`, await legacyToken(opts));
  const named = opts.namespace ?? [];
  // With named namespaces the counts are an extra check: a token without access to them is no reason to stop.
  const counts = named.length > 0 ? await source.counts().catch(() => null) : await source.counts();
  if (named.length === 0 && counts === 'truncated') {
    throw new MigrateError('namespaces_truncated', 2,
      `The legacy instance holds ${LEGACY_COUNT_LIMIT} memories or more. Above that it can neither list all of its namespaces nor count them`,
      'Name every namespace to migrate with --namespace.');
  }
  if (named.length === 0 && counts === null) {
    throw new MigrateError('namespaces_unknown', 2, 'The legacy instance did not answer with its memory counts, so its namespaces cannot be listed reliably',
      'Check that --from is the base address of its REST API, or name every namespace to migrate with --namespace.');
  }
  const counted = counts !== null && counts !== 'truncated' ? counts.byNamespace : {};
  const pending = named.length > 0 ? [...named] : [...new Set([...Object.keys(counted), ...await source.listed()])];
  const seen = new Set<string>();
  const documents: PmfDocument[] = [];
  const short: string[] = [];
  while (pending.length > 0) {
    const namespace = pending.shift()!;
    if (seen.has(namespace)) continue;
    seen.add(namespace);
    const document = await source.export(namespace);
    const held = new Set(document.memories.map((memory) => memory.id)).size;
    if (held < (counted[namespace] ?? 0)) short.push(`${namespace} (${held} of ${counted[namespace]})`);
    if (document.memories.length === 0 && document.relations.length === 0) {
      // v1.3.2 answers an unknown namespace with an empty export, and always lists `default`.
      if (named.includes(namespace)) missingNamespaces([namespace]);
      continue;
    }
    note(`read ${namespace}: ${document.memories.length} memories, ${document.relations.length} relations`);
    documents.push(document);
    // A relation needs both ends. Without a selection, the namespace of the other end is migrated too.
    if (named.length === 0) for (const relation of document.relations) pending.push(relation.fromNs, relation.toNs);
  }
  if (short.length > 0) {
    throw new MigrateError('source_incomplete', 2,
      `The legacy instance exported fewer memories than it counts: ${listed(short)}`,
      'Nothing was written to the target. The legacy instance caches its counts for 30 seconds; if memories were deleted just now, wait and run the command again.');
  }
  return documents;
}

/** Memory ids that a document holds more than once. */
function doubledIds(document: PmfDocument): string[] {
  const seen = new Set<string>();
  const doubled = new Set<string>();
  for (const memory of document.memories) {
    const id = memoryKey(memory);
    if (seen.has(id)) doubled.add(memory.id);
    seen.add(id);
  }
  return [...doubled];
}

function missingNamespaces(names: string[]): never {
  throw new MigrateError('namespace_not_found', 2, `The source holds no memories in ${names.length === 1 ? 'namespace' : 'namespaces'} ${listed(names)}`,
    'Check the spelling. Nothing was written to the target.');
}

function readFiles(opts: Options): PmfDocument[] {
  let files: string[];
  try {
    files = statSync(opts.from).isDirectory()
      ? readdirSync(opts.from).filter((name) => name.endsWith('.json')).sort().map((name) => path.join(opts.from, name))
      : [opts.from];
  } catch {
    throw new MigrateError('invalid_source', 2, `Cannot read ${opts.from}`, '--from takes the address of a legacy instance, a PMF file or a directory of PMF files.');
  }
  if (files.length === 0) throw new MigrateError('invalid_source', 2, `No .json file in ${opts.from}`);
  const documents = files.map((file) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new MigrateError('invalid_source', 2, `${file} is not a JSON file`);
    }
    const document = asDocument(parsed, file);
    const doubled = doubledIds(document);
    if (doubled.length > 0) {
      throw new MigrateError('source_duplicates', 2, `${file} holds ${doubled.length} memory ids more than once (${listed(doubled)})`,
        'The legacy instance reorders its memories while it recalculates their decay, and an export made at that time is not complete. '
        + 'Nothing was written to the target. Export the namespace again and run the command again.');
    }
    return document;
  });
  const wanted = opts.namespace ?? [];
  if (wanted.length === 0) return documents;
  const held = new Set(documents.flatMap((document) => document.memories.map((memory) => memory.namespace)));
  const absent = wanted.filter((namespace) => !held.has(namespace));
  if (absent.length > 0) missingNamespaces(absent);
  return documents.filter((document) => document.memories.some((memory) => wanted.includes(memory.namespace)));
}

/**
 * The records of a set of exports, each once. A cross-namespace relation is
 * part of two exports. The source must not hold a memory twice with different
 * content; an export of the target may show a memory twice, see `readMissing`.
 */
function collect(documents: PmfDocument[], side: 'source' | 'target' = 'source'): Records {
  const memories = new Map<string, PmfMemory>();
  const relations = new Map<string, PmfRelation>();
  for (const document of documents) {
    for (const memory of document.memories) {
      const known = memories.get(memoryKey(memory));
      if (side === 'source' && known && known.contentHash !== memory.contentHash) {
        throw new MigrateError('invalid_source', 2, `Memory ${memory.id} of namespace '${memory.namespace}' occurs twice in the source with different content`);
      }
      memories.set(memoryKey(memory), memory);
    }
    for (const relation of document.relations) relations.set(relation.id, relation);
  }
  return { memories, relations };
}

function tally<T>(items: Iterable<T>, key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
}

/** The target instance: the v2 server of the active profile. */
class Target {
  constructor(private readonly base: string, private readonly token: string, private readonly note: (line: string) => void) {}

  private async call(method: string, route: string, body?: unknown): Promise<Reply> {
    for (let attempt = 0; ; attempt += 1) {
      let reply: Reply;
      try {
        reply = await request(method, `${this.base}${route}`, this.token, body);
      } catch (error) {
        throw new ServerUnreachableError(`Cannot reach ${this.base}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (reply.status === 401) throw new InvalidTokenError(messageOf(reply));
      if (reply.status === 403) {
        const detail = isRecord(reply.body) ? reply.body : {};
        if (detail['error'] === 'namespace_limit') {
          throw new MigrateError('namespace_limit', 1, messageOf(reply), 'The target cannot hold all namespaces of the source. Nothing of this namespace was imported.');
        }
        throw new InsufficientScopeError(messageOf(reply), ['admin:*'], []);
      }
      if (reply.status !== 429 || attempt >= 3) return reply;
      const seconds = Math.min(Math.max(reply.retryAfter, 1), 65);
      this.note(`the target limits the request rate, waiting ${seconds} s`);
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    }
  }

  async import(document: PmfDocument, namespace: string): Promise<ImportResult> {
    const reply = await this.call('POST', '/memories/import/legacy', document);
    if (reply.status === 200) return reply.body as ImportResult;
    const hints: Record<number, string> = {
      404: 'The target does not offer the legacy import. It needs a v2 server.',
      409: 'The target already holds this content under other ids, for example from `memory import`. Migrate into an instance without it.',
      413: 'The export is larger than the target accepts in one request.',
    };
    throw new MigrateError('import_refused', 1, `The target refused the import of '${namespace}': ${messageOf(reply)}`, hints[reply.status]);
  }

  async export(namespace: string): Promise<PmfDocument> {
    const reply = await this.call('GET', `/memories/export/${encodeURIComponent(namespace)}/pmf`);
    if (reply.status !== 200) throw new MigrateError('verify_failed', 1, `Cannot read namespace '${namespace}' of the target: ${messageOf(reply)}`);
    return asDocument(reply.body, `The target export of namespace '${namespace}'`);
  }

  /**
   * One memory by its id, with the relations it is an end of, in the form of
   * a PMF export. `null` when the target does not store it.
   */
  async memory(namespace: string, id: string): Promise<{ memory: PmfMemory; relations: PmfRelation[] } | null> {
    const reply = await this.call('GET', `/memories/${encodeURIComponent(namespace)}/${encodeURIComponent(id)}?includeRelations=true`);
    if (reply.status === 404) return null;
    const body = isRecord(reply.body) ? reply.body : {};
    const key = isRecord(body['id']) ? body['id'] : {};
    if (reply.status !== 200 || key['id'] !== id || key['namespace'] !== namespace || typeof body['contentHash'] !== 'string') {
      throw new MigrateError('verify_failed', 1, `Cannot read memory ${id} of namespace '${namespace}' of the target: ${messageOf(reply)}`);
    }
    const metadata = isRecord(body['metadata']) ? body['metadata'] : {};
    const end = (value: unknown): { id: string; namespace: string } => {
      const at = isRecord(value) ? value : {};
      return { id: String(at['id']), namespace: String(at['namespace']) };
    };
    const relations = (Array.isArray(body['relations']) ? body['relations'] : []).filter(isRecord).map((relation): PmfRelation => {
      const from = end(relation['fromMemory']);
      const to = end(relation['toMemory']);
      return {
        id: String(relation['id']),
        from: from.id,
        fromNs: from.namespace,
        to: to.id,
        toNs: to.namespace,
        type: String(relation['relationType']),
        strength: relation['strength'] as number,
        bidirectional: relation['bidirectional'] as boolean,
      };
    });
    return {
      memory: {
        id,
        namespace,
        contentHash: body['contentHash'],
        memoryType: String(body['memoryType']),
        invalidated: typeof body['invalidatedAt'] === 'string' ? body['invalidatedAt'] : null,
        metadata: metadata as PmfMemory['metadata'],
      },
      relations,
    };
  }

  async backfill(): Promise<'started' | 'unavailable'> {
    const reply = await this.call('POST', '/memories/embeddings/generate');
    return reply.status === 200 ? 'started' : 'unavailable';
  }
}

function listed(ids: string[]): string {
  return ids.length <= MAX_LISTED ? ids.join(', ') : `${ids.slice(0, MAX_LISTED).join(', ')} and ${ids.length - MAX_LISTED} more`;
}

const superseded = (memory: PmfMemory): boolean => memory.invalidated != null;
const instant = (value: string | null | undefined): number | null => (value == null ? null : Date.parse(value));

function memoryDifference(source: PmfMemory, held: PmfMemory): string[] {
  const fields: string[] = [];
  if (source.contentHash !== held.contentHash) fields.push('content');
  if (source.memoryType !== held.memoryType) fields.push('type');
  if (instant(source.invalidated) !== instant(held.invalidated)) fields.push('supersession');
  const tags = (memory: PmfMemory): string => JSON.stringify([...(memory.metadata?.tags ?? [])].sort());
  if (tags(source) !== tags(held)) fields.push('tags');
  for (const field of ['salience', 'confidence', 'decayRate'] as const) {
    if (source.metadata?.[field] !== held.metadata?.[field]) fields.push(field === 'decayRate' ? 'decay rate' : field);
  }
  return fields;
}

function relationDifference(source: PmfRelation, held: PmfRelation): string[] {
  const fields: string[] = [];
  const sameEnds = source.from === held.from && source.fromNs === held.fromNs && source.to === held.to && source.toNs === held.toNs;
  if (!sameEnds) fields.push('ends');
  if (source.type !== held.type) fields.push('type');
  if (source.strength !== held.strength) fields.push('strength');
  if (source.bidirectional !== held.bidirectional) fields.push('direction flag');
  return fields;
}

/** Counts per key on both sides. A key that only one side has counts as 0 on the other. */
function pairs<S, T>(source: S[], target: T[], sourceKey: (item: S) => string, targetKey: (item: T) => string): Record<string, Pair> {
  const before = tally(source, sourceKey);
  const after = tally(target, targetKey);
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return Object.fromEntries(names.map((name) => [name, { source: before[name] ?? 0, target: after[name] ?? 0 }]));
}

/**
 * Compares what the source holds with what the target answers for the same
 * ids. Every number of the target side is counted from the target's records.
 */
function compare(source: Records, stored: Records, namespaces: string[]) {
  const memories = [...source.memories.values()];
  const relations = [...source.relations.values()];
  const heldMemories = memories.flatMap((memory) => stored.memories.get(memoryKey(memory)) ?? []);
  const heldRelations = relations.flatMap((relation) => stored.relations.get(relation.id) ?? []);
  const memoryCounts = pairs(memories, heldMemories, (memory) => memory.namespace, (memory) => memory.namespace);
  const supersededCounts = pairs(memories.filter(superseded), heldMemories.filter(superseded), (memory) => memory.namespace, (memory) => memory.namespace);
  const memoryTypes = pairs(memories, heldMemories, (memory) => memory.memoryType, (memory) => memory.memoryType);
  const relationTypes = pairs(relations, heldRelations, (relation) => relation.type, (relation) => relation.type);
  const equal = (counts: Record<string, Pair>): boolean => Object.values(counts).every((pair) => pair.source === pair.target);

  const differing = <T extends { id: string }>(items: T[], held: (item: T) => T | undefined, fields: (a: T, b: T) => string[]): Difference[] => (
    items.flatMap((item) => {
      const other = held(item);
      const found = other ? fields(item, other) : [];
      return found.length > 0 ? [{ id: item.id, fields: found }] : [];
    })
  );
  return {
    countCheck: {
      ok: equal(memoryCounts) && equal(supersededCounts) && equal(memoryTypes) && equal(relationTypes),
      namespaces: Object.fromEntries(namespaces.map((namespace) => [namespace, {
        memories: memoryCounts[namespace] ?? { source: 0, target: 0 },
        superseded: supersededCounts[namespace] ?? { source: 0, target: 0 },
      }])),
      memoryTypes,
      relationTypes,
      // Records of the target that do not come from the source. They are left alone.
      targetOnly: { memories: stored.memories.size - heldMemories.length, relations: stored.relations.size - heldRelations.length },
    },
    held: { memories: heldMemories.length, relations: heldRelations.length },
    missing: {
      memories: memories.filter((memory) => !stored.memories.has(memoryKey(memory))),
      relations: relations.filter((relation) => !stored.relations.has(relation.id)),
    },
    differing: {
      memories: differing(memories, (memory) => stored.memories.get(memoryKey(memory)), memoryDifference),
      relations: differing(relations, (relation) => stored.relations.get(relation.id), relationDifference),
    },
  };
}

/** One line per kind of difference, each with the first ids. */
function describe(found: ReturnType<typeof compare>): string[] {
  const lines: string[] = [];
  const ids = (items: Array<{ id: string }>): string => listed(items.map((item) => item.id));
  if (found.missing.memories.length > 0) lines.push(`${found.missing.memories.length} memories are missing in the target (${ids(found.missing.memories)})`);
  if (found.missing.relations.length > 0) lines.push(`${found.missing.relations.length} relations are missing in the target (${ids(found.missing.relations)})`);
  for (const [kind, list] of [['memories', found.differing.memories], ['relations', found.differing.relations]] as const) {
    for (const field of [...new Set(list.flatMap((item) => item.fields))]) {
      const affected = list.filter((item) => item.fields.includes(field));
      lines.push(`${affected.length} ${kind} differ in their ${field} (${ids(affected)})`);
    }
  }
  return lines;
}

/**
 * The export of v2 is read page by page in the order of the effective
 * salience. While the decay run of the target recalculates it (the run starts
 * a few seconds after the server starts), a memory can be exported twice and
 * another one not at all, with the relations that only it would have shown.
 * So what an export misses is not taken for lost: each such memory is read by
 * its id, and each such relation through a memory it belongs to. What the
 * target does store is added to `stored`.
 */
async function readMissing(target: Target, missing: { memories: PmfMemory[]; relations: PmfRelation[] }, stored: Records, namespaces: string[]): Promise<void> {
  const asked = new Set<string>();
  const read = async (namespace: string, id: string): Promise<void> => {
    const at = memoryKey({ namespace, id });
    if (asked.has(at)) return;
    asked.add(at);
    const found = await target.memory(namespace, id);
    if (!found) return;
    if (!stored.memories.has(at)) stored.memories.set(at, found.memory);
    for (const relation of found.relations) if (!stored.relations.has(relation.id)) stored.relations.set(relation.id, relation);
  };
  for (const memory of missing.memories) await read(memory.namespace, memory.id);
  for (const relation of missing.relations) {
    if (stored.relations.has(relation.id)) continue;
    // A stored relation shows with each of its memories. The one in a migrated namespace is asked.
    if (namespaces.includes(relation.fromNs)) await read(relation.fromNs, relation.from);
    else await read(relation.toNs, relation.to);
  }
}

interface Reread { doubled: number; memories: number; relations: number }

/** What the hint says about the export of the target, when records had to be read by id. */
function rereadNote(reread: Reread): string[] {
  if (reread.memories + reread.relations === 0) return [];
  const cause = reread.doubled > 0
    ? `The export of the target held ${reread.doubled} memory ids twice: the target reorders its memories while its decay run recalculates them `
      + '(the run starts a few seconds after the server starts), and an export read at that time is not complete. '
    : '';
  return [`${cause}Every record that the export of the target did not show was read again by its id; what is reported here is really missing or different.`];
}

/** The hint of a count mismatch, by the kinds of difference that were found. */
function countHint(found: ReturnType<typeof compare>, namespaces: string[], reread: Reread): string {
  const parts: string[] = [];
  const kept = 'The target was not overwritten. The source changed after an earlier run, or the record was changed in the target.';
  if (found.missing.memories.length > 0) {
    parts.push('Memories of the source are not stored in the target. Run the command again: a run stores every record that the target does not hold yet.');
  }
  if (found.missing.relations.length > 0) {
    const outside = [...new Set(found.missing.relations.flatMap((relation) => [relation.fromNs, relation.toNs]))]
      .filter((name) => !namespaces.includes(name)).sort();
    parts.push(outside.length > 0
      ? `Relations lead into namespaces that were not migrated (${listed(outside)}). Migrate them as well and run the command again.`
      : 'A relation is only stored when both of its memories are. Run the command again once every memory is stored.');
  }
  const fields = new Set([...found.differing.memories, ...found.differing.relations].flatMap((item) => item.fields));
  if (fields.has('type')) parts.push(`A memory or relation is stored in the target with another type than in the source. ${kept}`);
  if (fields.has('supersession')) {
    parts.push('A memory is superseded on one side and current on the other: it was superseded or restored in the source after an earlier run, or in the target. '
      + 'The target was not overwritten.');
  }
  if (parts.length === 0) parts.push('The target was not overwritten and nothing was removed.');
  return [...parts, ...rereadNote(reread)].join(' ');
}

async function run(opts: Options): Promise<void> {
  const note = (line: string): void => { if (!opts.json) info(safe(line)); };
  const fromRest = /^https?:\/\//i.test(opts.from);
  const documents = fromRest ? await readRest(opts, note) : readFiles(opts);
  const source = collect(documents);
  const namespaces = [...new Set([...source.memories.values()].map((memory) => memory.namespace))].sort();
  const sourceReport = {
    kind: fromRest ? 'rest' : 'files',
    namespaces,
    memories: source.memories.size,
    relations: source.relations.size,
  };
  if (source.memories.size === 0) throw new MigrateError('invalid_source', 2, 'The source holds no memories');

  if (opts.dryRun) {
    const data = {
      dryRun: true,
      source: {
        ...sourceReport,
        byNamespace: tally(source.memories.values(), (memory) => memory.namespace),
        memoryTypes: tally(source.memories.values(), (memory) => memory.memoryType),
        relationTypes: tally(source.relations.values(), (relation) => relation.type),
      },
    };
    success(`Dry run: ${source.memories.size} memories and ${source.relations.size} relations in ${namespaces.length} namespaces would be migrated`, data, opts);
    return;
  }

  const profile = await resolveActiveProfile(opts.profile);
  secrets.add(profile.token);
  const target = new Target(profile.url.replace(/\/+$/, ''), profile.token, note);
  const created = { memories: 0, relations: 0 };
  // What the target itself reported as stored differently, per export, from its last import.
  const reported = new Map<PmfDocument, number>();
  const importOne = async (document: PmfDocument): Promise<ImportResult> => {
    const name = document.memories[0]?.namespace ?? document.relations[0]?.fromNs ?? '';
    const result = await target.import(document, name);
    created.memories += result.memories.created;
    created.relations += result.relations.created;
    reported.set(document, result.memories.diverged + (result.relations.diverged ?? 0));
    note(`imported ${name}: ${result.memories.created} memories and ${result.relations.created} relations created`);
    return result;
  };
  const waiting: PmfDocument[] = [];
  for (const document of documents) if ((await importOne(document)).relations.deferred > 0) waiting.push(document);
  // A relation waits for its other end until the namespace of that end is stored.
  for (const document of waiting) await importOne(document);

  const exported: PmfDocument[] = [];
  for (const namespace of namespaces) exported.push(await target.export(namespace));
  const stored = collect(exported, 'target');
  let found = compare(source, stored, namespaces);
  const reread: Reread = {
    doubled: exported.reduce((sum, document) => sum + doubledIds(document).length, 0),
    memories: found.missing.memories.length,
    relations: found.missing.relations.length,
  };
  if (reread.memories + reread.relations > 0) {
    const cause = reread.doubled > 0 ? ` and held ${reread.doubled} memory ids twice (the target reorders its memories while its decay run recalculates them)` : '';
    note(`the export of the target did not show ${reread.memories} memories and ${reread.relations} relations${cause}; reading them by id`);
    await readMissing(target, found.missing, stored, namespaces);
    found = compare(source, stored, namespaces);
  }
  const { countCheck } = found;
  const differing = found.differing.memories.length + found.differing.relations.length;
  const otherContent = found.differing.memories.filter((memory) => memory.fields.includes('content')).length;
  const refused = [...reported.values()].reduce((sum, count) => sum + count, 0);
  const report = {
    source: sourceReport,
    imported: {
      memories: {
        created: created.memories,
        unchanged: Math.max(0, found.held.memories - created.memories - found.differing.memories.length),
        diverged: found.differing.memories.length,
      },
      relations: {
        created: created.relations,
        unchanged: Math.max(0, found.held.relations - created.relations - found.differing.relations.length),
        diverged: found.differing.relations.length,
      },
    },
    countCheck,
    contentCheck: { ok: otherContent === 0, differing: otherContent },
    recordCheck: { ok: differing === 0 && refused === 0, memories: found.differing.memories.length, relations: found.differing.relations.length },
    // What the export of the target did not show and was read by id instead.
    reread,
    backfill: 'skipped' as 'skipped' | 'started' | 'unavailable',
  };

  const lines = describe(found);
  if (!countCheck.ok) {
    throw new MigrateError('count_mismatch', CHECK_FAILED, `Source and target differ: ${lines.join('; ')}`, countHint(found, namespaces, reread), report);
  }
  if (differing > 0 || refused > 0) {
    if (differing === 0) lines.push(`the target reported ${refused} records as stored differently`);
    const hint = ['The target was not overwritten. The source changed after an earlier run, or the record was changed in the target, '
      + 'by an edit or by the consolidation of the target, which lowers the salience of near duplicates.', ...rereadNote(reread)].join(' ');
    throw new MigrateError(otherContent > 0 ? 'content_mismatch' : 'record_mismatch', CHECK_FAILED, `Source and target differ: ${lines.join('; ')}`, hint, report);
  }

  if (!opts.skipBackfill) {
    report.backfill = await target.backfill();
    if (report.backfill === 'unavailable' && !opts.json) {
      warn('The target has no embedding provider. Semantic search finds the migrated memories after one is configured and the backfill has run.');
    }
  }
  success(`Migrated ${source.memories.size} memories and ${source.relations.size} relations in ${namespaces.length} namespaces; source and target counts match`, report, opts);
  if (opts.json) return;
  for (const namespace of namespaces) {
    const row = countCheck.namespaces[namespace]!;
    console.log(`  ${kleur.cyan(safe(namespace))}: ${row.memories.target}/${row.memories.source} memories, ${row.superseded.target}/${row.superseded.source} superseded`);
  }
  for (const [type, pair] of Object.entries(countCheck.relationTypes)) console.log(`  relations ${safe(type)}: ${pair.target}/${pair.source}`);
  console.log(`  created ${created.memories} memories and ${created.relations} relations; embedding backfill: ${report.backfill}`);
}

export function registerMigrateV2Command(parent: Command): void {
  parent
    .command('migrate-v2')
    .description('Migrate the memories of a v1.3.2 instance into this v2 instance (PMF export, import, count check)')
    .requiredOption('--from <source>', 'Base address of the legacy REST API, a PMF file, or a directory of PMF files')
    .option('--token <token>', `Token of the legacy instance (prefer the environment variable ${LEGACY_TOKEN_ENV} or the prompt)`)
    .option('--namespace <name...>', 'Migrate only these namespaces (default: all)')
    .option('--dry-run', 'Read the source and report what would be migrated, without writing')
    .option('--skip-backfill', 'Do not start the embedding backfill after the import')
    .option('--profile <name>', 'CLI profile of the target instance')
    .option('--json', 'JSON output')
    .addHelpText('after', `\nThe target token needs the scope admin:* and must not be bound to a namespace.\nA run can be repeated: records that are already stored are left unchanged.\nExit code ${CHECK_FAILED}: source and target differ after the import (count_mismatch, content_mismatch, record_mismatch).`)
    .action(async (opts: Options) => {
      try {
        await run(opts);
      } catch (error) {
        const message = safe(error instanceof Error ? error.message : String(error));
        if (error instanceof MigrateError && opts.json) {
          const payload = { ok: false, error: error.code, message, hint: error.hint, data: error.data };
          console.error(safe(JSON.stringify(payload)));
        } else if (error instanceof CliError) {
          failure(error.code, message, error instanceof MigrateError && error.hint ? safe(error.hint) : undefined, opts);
        } else {
          failure('error', message, undefined, opts);
        }
        process.exitCode = error instanceof CliError ? error.exitCode : 1;
      }
    });
}
