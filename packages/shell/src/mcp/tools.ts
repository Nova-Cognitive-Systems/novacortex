/**
 * The 15 MCP tools on the memory service of the shell.
 *
 * Every call goes through `handleToolFor`: scope of the token, strict
 * validation, then the namespace rule. A caller that is confined to one
 * namespace (by its token or by the URL) cannot name another one in any
 * field, and every answer is filtered to that namespace: hits, ids,
 * relations and versions.
 */
import { profileGroupSize } from '@novacortex/core';
import type { Memory, MemoryId, MemoryRelation, MemoryService, SearchResult } from '@novacortex/core';
import { acrossNamespaces } from '../http/routes/search.js';
import type { MemoryEvents } from '../services/memory-runtime.js';
import { dispatchSessionTool, isSessionTool } from '../sessions/session-dispatch.js';
import type { SessionService } from '../sessions/session-context.js';
import { sha256, type AuditSink, type AuditedTool } from './audit.js';
import { contextTools } from './context-tools.js';
import { sanitizeSearchQuery } from './query-sanitizer.js';
import {
  READ_SCOPE,
  TOOL_DEFINITIONS,
  WRITE_SCOPE,
  toolSpec,
  type ToolDefinition,
  type ToolInput,
  type ToolName,
} from './schemas.js';
import { ToolError, assertArgumentSize, errorResult, hasScope, ok, type ToolCaller, type ToolResult, type ToolRunner } from './server.js';

export interface ToolHandlerOptions {
  /** Receives one entry per successful write. Without it nothing is recorded. */
  audit?: AuditSink;
  /** The same events the REST routes emit. */
  events?: MemoryEvents;
  /** Persisted working-memory sessions. Without it the session tools are not served. */
  sessions?: SessionService;
}

const FALLBACK_NAMESPACE = 'default';
const MIN_SUFFIX_LENGTH = 8;
const IN_PROCESS: ToolCaller = { tokenId: 'in-process', scopes: [READ_SCOPE, WRITE_SCOPE] };
const MODES = { semantic: 'dense', hybrid: 'hybrid', text: 'lexical' } as const;

function forbiddenNamespace(): ToolError {
  return new ToolError(
    'forbidden_namespace',
    'The token or the URL confines this call to one namespace, and the call reaches into another.',
    'Leave the namespace fields out, or use a token and a URL that are not bound to a namespace.',
  );
}

function notFound(field: string): ToolError {
  return new ToolError(
    'not_found',
    `No memory in this namespace has the id given in \`${field}\`.`,
    'Look the id up with memory_search. An id suffix needs its last 8 or more characters.',
  );
}

function notAvailable(what: string, hint: string): ToolError {
  return new ToolError('not_available', `${what} not available on this server yet.`, hint);
}

/** True when the caller may see every one of these namespaces. */
function inside(caller: ToolCaller, namespaces: Iterable<string>): boolean {
  if (caller.namespace === undefined) return true;
  for (const namespace of namespaces) {
    if (namespace !== caller.namespace) return false;
  }
  return true;
}

function visibleRelations(caller: ToolCaller, relations: ReadonlyArray<MemoryRelation>): MemoryRelation[] {
  return relations.filter((relation) => inside(caller, [relation.fromMemory.namespace, relation.toMemory.namespace]));
}

const key = (id: MemoryId): string => `${id.namespace}:${id.id}`;

export class ToolHandler implements ToolRunner {
  constructor(
    private readonly memoryService: MemoryService,
    private readonly options: ToolHandlerOptions = {},
  ) {}

  getToolDefinitions(): ToolDefinition[] {
    return [...TOOL_DEFINITIONS];
  }

  /** For code in this process. A transport calls `handleToolFor` with the caller of the request. */
  handleTool(name: string, args: unknown): Promise<ToolResult> {
    return this.handleToolFor(IN_PROCESS, name, args);
  }

  async handleToolFor(caller: ToolCaller, name: string, args: unknown): Promise<ToolResult> {
    const tool = toolSpec(name);
    try {
      if (!tool) throw new ToolError('unknown_tool', 'This server has no tool with that name.', 'tools/list names the tools.');
      if (!hasScope(caller, tool.scope)) {
        throw new ToolError(
          'insufficient_scope',
          `The token does not grant the scope ${tool.scope}, which ${tool.name} needs.`,
          'Use a token that has this scope. An admin creates tokens on the token routes.',
        );
      }
      // Before the schema: it would visit, and report on, every item of an array of any size.
      assertArgumentSize(args);
      const input = tool.schema.parse(args ?? {}, { reportInput: true }) as Record<string, unknown>; // tells missing from wrong
      // Every field that names a namespace, in every tool, before anything is read.
      for (const [field, value] of Object.entries(input)) {
        if (/namespace$/i.test(field) && value !== undefined && !inside(caller, [value as string])) {
          throw forbiddenNamespace();
        }
      }
      return ok(await this.run(caller, tool.name, input));
    } catch (error) {
      // The name of a known tool only: an unknown name is text of the caller.
      return errorResult(tool?.name ?? 'unknown', error);
    }
  }

  private run(caller: ToolCaller, name: ToolName, input: unknown): Promise<unknown> {
    switch (name) {
      case 'memory_store': return this.store(caller, input as ToolInput<'memory_store'>);
      case 'memory_search': return this.search(caller, input as ToolInput<'memory_search'>);
      case 'memory_recall': return this.recall(caller, input as ToolInput<'memory_recall'>);
      case 'memory_relate': return this.relate(caller, input as ToolInput<'memory_relate'>);
      case 'memory_forget': return this.forget(caller, input as ToolInput<'memory_forget'>);
      case 'memory_export': return this.exportNamespace(caller, input as ToolInput<'memory_export'>);
      case 'memory_update': return this.update(caller, input as ToolInput<'memory_update'>);
      case 'memory_current': return this.current(caller, input as ToolInput<'memory_current'>);
      case 'memory_status': {
        const status = input as ToolInput<'memory_status'>;
        return contextTools.status(this.memoryService, this.namespace(caller, status.namespace), status.topN);
      }
      case 'memory_wakeup': {
        const wakeup = input as ToolInput<'memory_wakeup'>;
        return contextTools.wakeup(this.memoryService, this.namespace(caller, wakeup.namespace), wakeup);
      }
      case 'memory_ingest':
        return Promise.reject(notAvailable(
          'Fact extraction from conversations is',
          'Store curated facts with memory_store.',
        ));
      default:
        if (isSessionTool(name) && this.options.sessions) {
          return dispatchSessionTool(
            this.options.sessions,
            caller,
            (c, named) => this.namespace(c, named),
            name,
            input,
            { audit: this.options.audit, events: this.options.events },
          );
        }
        return Promise.reject(notAvailable(
          'The session tools are',
          'Load context with memory_wakeup or memory_search and keep what matters with memory_store.',
        ));
    }
  }

  /** The namespace a call works in: the one the caller is confined to, else the named one. */
  private namespace(caller: ToolCaller, named: string | undefined): string {
    return caller.namespace ?? named ?? FALLBACK_NAMESPACE;
  }

  /** Finds a memory by its full id, else by an id suffix that matches exactly one memory. */
  private async find(namespace: string, given: string, field: string, withRelations = false): Promise<Memory> {
    const exact = await this.memoryService.getMemory({ id: given, namespace }, withRelations);
    if (exact) return exact;
    if (given.length < MIN_SUFFIX_LENGTH) throw notFound(field);
    const ids = await this.memoryService.findMemoryIdsBySuffix(namespace, given, 2);
    if (ids.length > 1) {
      throw new ToolError(
        'ambiguous_id',
        `More than one memory in this namespace has an id that ends with the value of \`${field}\`.`,
        'Use more characters of the id, or the full id.',
      );
    }
    const found = ids[0] ? await this.memoryService.getMemory({ id: ids[0], namespace }, withRelations) : null;
    if (!found) throw notFound(field);
    return found;
  }

  private record(tool: AuditedTool, caller: ToolCaller, memory: MemoryId, rest: { contentHash?: string; relationId?: string; toMemoryId?: string }): void {
    this.options.audit?.({ tool, tokenId: caller.tokenId, memoryId: memory.id, namespace: memory.namespace, ...rest });
  }

  private async store(caller: ToolCaller, input: ToolInput<'memory_store'>) {
    const namespace = this.namespace(caller, input.namespace);
    // The service answers a second store of the same content with the first memory.
    const duplicate = (await this.memoryService.findByContent(input.content, namespace)) !== null;
    const now = new Date();
    const memory = await this.memoryService.createMemory({
      ...input,
      namespace,
      signals: input.signals?.map((signal) => ({ ...signal, extractedAt: now })),
    });
    if (!duplicate) {
      this.record('memory_store', caller, memory.id, { contentHash: sha256(memory.content) });
      this.options.events?.emit('memory.created', memory);
    }
    const embedded = !!memory.embedding && memory.embedding.length > 0;
    return {
      stored: true,
      id: memory.id.id,
      namespace: memory.id.namespace,
      contentHash: memory.contentHash,
      embedded,
      ...(duplicate ? { duplicate: true } : {}),
      ...(embedded ? {} : {
        hint: 'Stored without a vector: the content could not be embedded. Until the server embeds it, only a search for its words finds it.',
      }),
    };
  }

  private async search(caller: ToolCaller, input: ToolInput<'memory_search'>) {
    const { query, embedding, namespace: named, ...filters } = input;
    // One namespace: the one the caller is confined to, else the named one. A caller that is
    // not confined and names none searches every namespace, as on the REST route and in v1.3.2.
    const namespace = caller.namespace ?? named;
    // A profile is the profile of one namespace, and its group has no score
    // by which the pages of several namespaces could be merged.
    if (namespace === undefined && profileGroupSize(input.profile) > 0) {
      throw new ToolError(
        'invalid_params',
        'Invalid parameters: `profile` needs one namespace, and this call names no `namespace`.',
        'Name the namespace to search in `namespace`, or set `profile` to 0.',
      );
    }
    const service = this.memoryService;
    const options = { ...filters, ...(namespace !== undefined ? { namespace } : {}) };
    const text = sanitizeSearchQuery(query);
    let results: SearchResult[];
    let mode: (typeof MODES)[keyof typeof MODES] = 'dense';
    if (embedding && embedding.length > 0) {
      results = namespace !== undefined
        ? await service.vectorSearch({ ...options, vector: embedding })
        : await acrossNamespaces(service, options, (name, page) => (
          service.vectorSearch({ ...options, ...page, vector: embedding, namespace: name })
        ));
    } else {
      const found = await service.searchByText(text, options);
      results = found.results;
      mode = MODES[found.mode];
      // The lexical search reads every namespace on its own. The ranked modes read one at a time.
      if (namespace === undefined && found.mode !== 'text') {
        results = await acrossNamespaces(service, options, async (name, page) => (
          (await service.searchByText(text, { ...options, ...page, namespace: name })).results
        ));
      }
    }
    // Ranking steps may add neighbours of a hit. Nothing outside the searched namespace is answered.
    const hits = results.filter((result) => (
      namespace === undefined ? inside(caller, [result.memory.id.namespace]) : result.memory.id.namespace === namespace
    ));
    return {
      count: hits.length,
      mode,
      ...(mode === 'lexical' ? {
        hint: 'Only the lexical search ran: the query could not be embedded, so hits contain the words of the query. Check the embedding settings of the server.',
      } : {}),
      memories: hits.map((hit) => ({
        id: hit.memory.id.id,
        namespace: hit.memory.id.namespace,
        content: hit.memory.content,
        type: hit.memory.memoryType,
        salience: hit.memory.metadata.salience,
        score: hit.score,
        tags: hit.memory.metadata.tags,
        createdAt: hit.memory.createdAt,
        ...(hit.memory.invalidatedAt
          ? { invalidatedAt: hit.memory.invalidatedAt, note: 'superseded: memory_current resolves the current version' }
          : {}),
        ...(hit.layer ? { layer: hit.layer } : {}),
        ...(hit.trace ? { trace: hit.trace } : {}),
      })),
    };
  }

  private async recall(caller: ToolCaller, input: ToolInput<'memory_recall'>) {
    const namespace = this.namespace(caller, input.namespace);
    const memory = await this.find(namespace, input.id, 'id', input.includeRelations);
    return {
      id: memory.id.id,
      namespace: memory.id.namespace,
      content: memory.content,
      type: memory.memoryType,
      metadata: memory.metadata,
      relations: input.includeRelations
        ? visibleRelations(caller, memory.relations).map((relation) => ({
          id: relation.id,
          type: relation.relationType,
          from: key(relation.fromMemory),
          to: key(relation.toMemory),
          strength: relation.strength,
        }))
        : undefined,
      createdAt: memory.createdAt,
      accessedAt: memory.accessedAt,
      version: memory.version,
      ...(memory.invalidatedAt ? { invalidatedAt: memory.invalidatedAt } : {}),
    };
  }

  private async relate(caller: ToolCaller, input: ToolInput<'memory_relate'>) {
    // Both ends must exist, so that no relation points at nothing.
    const from = await this.find(this.namespace(caller, input.fromNamespace), input.fromId, 'fromId');
    const to = await this.find(this.namespace(caller, input.toNamespace), input.toId, 'toId');
    if (key(from.id) === key(to.id)) {
      throw new ToolError(
        'invalid_params',
        'Invalid parameters: `toId` must name another memory than `fromId`',
        'A relation connects two different memories.',
      );
    }
    const relation = await this.memoryService.createRelation(
      from.id, to.id, input.relationType, input.strength, input.bidirectional, input.metadata ?? {},
    );
    // The memory a newer one supersedes is no longer current. The first invalidation keeps its time.
    const supersedes = input.relationType === 'supersedes';
    if (supersedes && !to.invalidatedAt) {
      const previous = await this.memoryService.updateMemory(to.id, { invalidatedAt: new Date() });
      if (previous) this.options.events?.emit('memory.updated', previous);
    }
    this.record('memory_relate', caller, from.id, { relationId: relation.id, toMemoryId: to.id.id });
    return {
      created: true,
      relationId: relation.id,
      from: key(from.id),
      to: key(to.id),
      type: input.relationType,
      bidirectional: input.bidirectional,
      ...(supersedes ? { invalidated: key(to.id) } : {}),
    };
  }

  private async forget(caller: ToolCaller, input: ToolInput<'memory_forget'>) {
    // Read first: the log keeps the id and the hash of what is deleted.
    const memory = await this.find(this.namespace(caller, input.namespace), input.id, 'id');
    const deleted = await this.memoryService.deleteMemory(memory.id);
    if (!deleted) throw notFound('id');
    this.record('memory_forget', caller, memory.id, { contentHash: sha256(memory.content) });
    this.options.events?.emit('memory.deleted', memory.id);
    return { deleted: true, id: memory.id.id, namespace: memory.id.namespace };
  }

  private async exportNamespace(caller: ToolCaller, input: ToolInput<'memory_export'>) {
    const namespace = this.namespace(caller, input.namespace);
    const exported = await this.memoryService.exportNamespace(namespace);
    // An export with a relation into another namespace is not shown in part.
    const ends = exported.relations.flatMap((relation) => [relation.fromMemory.namespace, relation.toMemory.namespace]);
    if (!inside(caller, ends)) throw forbiddenNamespace();
    return {
      formatVersion: exported.formatVersion,
      namespace,
      memoriesCount: exported.memories.length,
      relationsCount: exported.relations.length,
      exportedAt: exported.exportedAt,
      checksum: exported.checksum,
      data: exported,
    };
  }

  private async update(caller: ToolCaller, input: ToolInput<'memory_update'>) {
    const { id, namespace: named, ...changes } = input;
    if (Object.values(changes).every((value) => value === undefined)) {
      throw new ToolError(
        'invalid_params',
        'Invalid parameters: one of `content`, `tags`, `entities`, `salience` is required',
        'Name the field to change and its new value.',
      );
    }
    const memory = await this.find(this.namespace(caller, named), id, 'id');
    // The service embeds new content again and says whether the vector was stored.
    const updated = await this.memoryService.updateMemory(memory.id, changes);
    if (!updated) throw notFound('id');
    this.record('memory_update', caller, updated.id, { contentHash: sha256(updated.content) });
    this.options.events?.emit('memory.updated', updated);
    return {
      updated: true,
      id: updated.id.id,
      namespace: updated.id.namespace,
      version: updated.version,
      reEmbedded: updated.reEmbedded,
    };
  }

  private async current(caller: ToolCaller, input: ToolInput<'memory_current'>) {
    const memory = await this.find(this.namespace(caller, input.namespace), input.id, 'id');
    const result = await this.memoryService.getCurrentFact(memory.id);
    if (!result) throw notFound('id');
    // A chain that leaves the namespace of the caller is not shown in part.
    if (!inside(caller, result.chain.map((version) => version.id.namespace))) throw forbiddenNamespace();
    return {
      superseded: result.superseded,
      hops: result.chain.length - 1,
      current: {
        id: result.current.id.id,
        namespace: result.current.id.namespace,
        content: result.current.content,
        createdAt: result.current.createdAt,
      },
      chain: result.chain.map((version) => ({
        id: version.id.id,
        content: version.content,
        invalidatedAt: version.invalidatedAt ?? null,
      })),
    };
  }
}
