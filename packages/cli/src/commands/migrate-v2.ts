/**
 * `novacortex migrate-v2 --from <url | file | directory>` moves the memories
 * of a v1.3.2 instance into the v2 instance of the active profile.
 *
 * The source is read through its PMF exports, either over its REST API or
 * from files exported earlier. The target stores every record under its
 * legacy id, so a run can be repeated. After the import the command compares
 * source and target record by record type and fails when they differ.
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
}

interface PmfRelation {
  id: string;
  from: string;
  fromNs: string;
  to: string;
  toNs: string;
  type: string;
}

interface PmfDocument {
  header: { magic: string };
  memories: PmfMemory[];
  relations: PmfRelation[];
}

interface ImportResult {
  memories: { total: number; created: number; unchanged: number; diverged: number };
  relations: { total: number; created: number; unchanged: number; deferred: number };
}

interface Pair { source: number; target: number }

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

  async namespaces(): Promise<string[]> {
    const names = new Set<string>();
    const listed = await this.get('/namespaces');
    const stats = await this.get('/stats');
    const data = isRecord(listed.body) ? listed.body['data'] : undefined;
    if (listed.status === 200 && Array.isArray(data)) for (const name of data) if (typeof name === 'string') names.add(name);
    const byNamespace = isRecord(stats.body) ? stats.body['byNamespace'] : undefined;
    if (stats.status === 200 && isRecord(byNamespace)) for (const name of Object.keys(byNamespace)) names.add(name);
    if (names.size === 0) {
      throw new MigrateError('invalid_source', 2, 'The legacy instance did not list its namespaces',
        'Check that --from is the base address of its REST API, or name the namespaces with --namespace.');
    }
    return [...names];
  }

  async export(namespace: string): Promise<PmfDocument> {
    const reply = await this.get(`/memories/export/${encodeURIComponent(namespace)}/pmf`);
    if (reply.status !== 200) {
      throw new MigrateError('legacy_export_failed', 1, `Export of namespace '${namespace}' failed: ${messageOf(reply)}`);
    }
    return asDocument(reply.body, `The export of namespace '${namespace}'`);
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
  const pending = named.length > 0 ? [...named] : await source.namespaces();
  const seen = new Set<string>();
  const documents: PmfDocument[] = [];
  while (pending.length > 0) {
    const namespace = pending.shift()!;
    if (seen.has(namespace)) continue;
    seen.add(namespace);
    const document = await source.export(namespace);
    if (document.memories.length === 0 && document.relations.length === 0) continue;
    note(`read ${namespace}: ${document.memories.length} memories, ${document.relations.length} relations`);
    documents.push(document);
    // A relation needs both ends. Without a selection, the namespace of the other end is migrated too.
    if (named.length === 0) for (const relation of document.relations) pending.push(relation.fromNs, relation.toNs);
  }
  return documents;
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
    return asDocument(parsed, file);
  });
  const wanted = opts.namespace ?? [];
  if (wanted.length === 0) return documents;
  return documents.filter((document) => document.memories.some((memory) => wanted.includes(memory.namespace)));
}

/** The records of the source, each once. A cross-namespace relation is part of two exports. */
function collect(documents: PmfDocument[]): { memories: Map<string, PmfMemory>; relations: Map<string, PmfRelation> } {
  const memories = new Map<string, PmfMemory>();
  const relations = new Map<string, PmfRelation>();
  for (const document of documents) {
    for (const memory of document.memories) {
      const known = memories.get(memoryKey(memory));
      if (known && known.contentHash !== memory.contentHash) {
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

  async backfill(): Promise<'started' | 'unavailable'> {
    const reply = await this.call('POST', '/memories/embeddings/generate');
    return reply.status === 200 ? 'started' : 'unavailable';
  }
}

function listed(ids: string[]): string {
  return ids.length <= MAX_LISTED ? ids.join(', ') : `${ids.slice(0, MAX_LISTED).join(', ')} and ${ids.length - MAX_LISTED} more`;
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
  const importOne = async (document: PmfDocument): Promise<ImportResult> => {
    const name = document.memories[0]?.namespace ?? document.relations[0]?.fromNs ?? '';
    const result = await target.import(document, name);
    created.memories += result.memories.created;
    created.relations += result.relations.created;
    note(`imported ${name}: ${result.memories.created} memories and ${result.relations.created} relations created`);
    return result;
  };
  const waiting: PmfDocument[] = [];
  for (const document of documents) if ((await importOne(document)).relations.deferred > 0) waiting.push(document);
  // A relation waits for its other end until the namespace of that end is stored.
  for (const document of waiting) await importOne(document);

  const exported: PmfDocument[] = [];
  for (const namespace of namespaces) exported.push(await target.export(namespace));
  const stored = collect(exported);
  const present = [...source.memories.values()].filter((memory) => stored.memories.has(memoryKey(memory)));
  const linked = [...source.relations.values()].filter((relation) => stored.relations.has(relation.id));
  const superseded = (memory: PmfMemory): boolean => memory.invalidated != null;
  const inTarget = (memory: PmfMemory): PmfMemory => stored.memories.get(memoryKey(memory))!;
  const pairs = <T>(all: T[], found: T[], key: (item: T) => string): Record<string, Pair> => {
    const before = tally(all, key);
    const after = tally(found, key);
    return Object.fromEntries(Object.keys(before).sort().map((name) => [name, { source: before[name]!, target: after[name] ?? 0 }]));
  };
  const all = [...source.memories.values()];
  const memoryCounts = pairs(all, present, (memory) => memory.namespace);
  const supersededCounts = pairs(all.filter(superseded), present.filter((memory) => superseded(inTarget(memory))), (memory) => memory.namespace);
  const memoryTypes = pairs(all, present, (memory) => memory.memoryType);
  const relationTypes = pairs([...source.relations.values()], linked, (relation) => relation.type);
  const equal = (counts: Record<string, Pair>): boolean => Object.values(counts).every((pair) => pair.source === pair.target);
  const differing = present.filter((memory) => inTarget(memory).contentHash !== memory.contentHash);
  const countCheck = {
    ok: equal(memoryCounts) && equal(supersededCounts) && equal(memoryTypes) && equal(relationTypes),
    namespaces: Object.fromEntries(namespaces.map((namespace) => [namespace, {
      memories: memoryCounts[namespace]!,
      superseded: supersededCounts[namespace] ?? { source: 0, target: 0 },
    }])),
    memoryTypes,
    relationTypes,
    // Records of the target that do not come from the source. They are left alone.
    targetOnly: { memories: stored.memories.size - present.length, relations: stored.relations.size - linked.length },
  };
  const report = {
    source: sourceReport,
    imported: {
      memories: { created: created.memories, unchanged: present.length - created.memories - differing.length, diverged: differing.length },
      relations: { created: created.relations, unchanged: linked.length - created.relations },
    },
    countCheck,
    contentCheck: { ok: differing.length === 0, differing: differing.length },
    backfill: 'skipped' as 'skipped' | 'started' | 'unavailable',
  };

  if (!countCheck.ok) {
    const lines: string[] = [];
    const lost = all.filter((memory) => !stored.memories.has(memoryKey(memory))).map((memory) => memory.id);
    const open = [...source.relations.values()].filter((relation) => !stored.relations.has(relation.id));
    const unlinked = open.map((relation) => relation.id);
    const outside = [...new Set(open.flatMap((relation) => [relation.fromNs, relation.toNs]))].filter((name) => !namespaces.includes(name)).sort();
    const current = present.filter((memory) => superseded(memory) !== superseded(inTarget(memory))).map((memory) => memory.id);
    if (lost.length > 0) lines.push(`${lost.length} memories are missing in the target (${listed(lost)})`);
    if (unlinked.length > 0) lines.push(`${unlinked.length} relations are missing in the target (${listed(unlinked)})`);
    if (current.length > 0) lines.push(`${current.length} memories differ in their superseded state (${listed(current)})`);
    const hint = outside.length > 0
      ? `Relations lead into namespaces that were not migrated (${listed(outside)}). Migrate them as well and run the command again.`
      : 'A relation is only stored when both of its memories are. Nothing was removed; the command can be run again.';
    throw new MigrateError('count_mismatch', CHECK_FAILED, `Source and target differ: ${lines.join('; ')}`, hint, report);
  }
  if (differing.length > 0) {
    throw new MigrateError('content_mismatch', CHECK_FAILED,
      `${differing.length} memories are stored in the target with other content than in the source (${listed(differing.map((memory) => memory.id))})`,
      'The target was not overwritten. The source changed after an earlier run, or the target memory was edited.', report);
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
  for (const [type, pair] of Object.entries(relationTypes)) console.log(`  relations ${safe(type)}: ${pair.target}/${pair.source}`);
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
    .addHelpText('after', `\nThe target token needs the scope admin:* and must not be bound to a namespace.\nA run can be repeated: records that are already stored are left unchanged.\nExit code ${CHECK_FAILED}: source and target differ after the import.`)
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
