import {
  MemoryType,
  RelationType,
  type Memory,
  type MemoryId,
  type MemoryService,
  type SearchResult,
} from '@memory-stack/core';
import { sha256, type AuditSink, type AuditedTool } from '../mcp/audit.js';
import { sanitizeSearchQuery } from '../mcp/query-sanitizer.js';
import type { ToolCaller } from '../mcp/server.js';
import { ToolError } from '../mcp/server.js';
import type { MemoryEvents } from '../services/memory-runtime.js';
import { SessionStore, type SessionTurn, type StoredSession } from './session-store.js';

export interface SessionToolHooks { audit?: AuditSink; events?: MemoryEvents; }

const START_MIN_SALIENCE = 3;
const CONTEXT_MIN_SALIENCE = 2;
const LEXICAL_HINT = 'Embeddings are off or failed: hits use word overlap, not vectors.';

export interface StartSessionInput {
  sessionId?: string; agentId?: string; namespace: string; contextQuery?: string; contextLimit: number;
}

export interface GetContextInput {
  sessionId: string; namespace?: string; query: string; limit: number;
  includeSessionHistory: boolean; historyLimit: number;
}

export interface EndSessionInput {
  sessionId: string; namespace?: string; summary?: string; extractMemories: boolean; archiveNamespace?: string;
}

type ContextSearch = {
  results: SearchResult[];
  mode: 'semantic' | 'lexical' | 'hybrid';
  hint?: string;
};

export class SessionService {
  constructor(
    private readonly memory: MemoryService,
    private readonly store: SessionStore,
  ) {}

  async purgeNamespace(namespace: string): Promise<void> {
    await this.store.deleteNamespace(namespace);
  }

  async onSessionExpired(session: StoredSession): Promise<void> {
    await this.purgeWorkingMemories(session.namespace, session.sessionId);
  }

  async start(
    caller: ToolCaller,
    hooks: SessionToolHooks,
    options: StartSessionInput,
  ): Promise<{
    sessionId: string;
    initialContext: SearchResult[];
    mode?: ContextSearch['mode'];
    hint?: string;
  }> {
    const sessionId = this.store.newSessionId(options.sessionId);
    let initialContext: SearchResult[] = [];
    let mode: ContextSearch['mode'] | undefined;
    let hint: string | undefined;
    if (options.contextQuery) {
      const search = await this.searchContext(
        options.namespace,
        options.contextQuery,
        options.contextLimit,
        START_MIN_SALIENCE,
      );
      initialContext = search.results;
      mode = search.mode;
      hint = search.hint;
    }
    const session = await this.store.start({
      sessionId,
      namespace: options.namespace,
      agentId: options.agentId,
    });
    try {
      const markerText = `Session started: ${sessionId}`;
      const duplicate = (await this.memory.findByContent(markerText, options.namespace)) !== null;
      const marker = await this.memory.createMemory({
        content: markerText,
        memoryType: MemoryType.WORKING,
        namespace: options.namespace,
        tags: ['session', 'start'],
        source: {
          type: 'conversation',
          sessionId,
          agentId: options.agentId,
        },
        salience: 3,
        decayRate: 0.5,
      });
      if (!duplicate) {
        this.recordWrite(hooks, caller, 'session_start', marker.id, marker.content);
        hooks.events?.emit('memory.created', marker);
      }
    } catch (error) {
      await this.store.rollbackStart(session.namespace, session.sessionId);
      throw error;
    }
    return { sessionId: session.sessionId, initialContext, mode, hint };
  }

  async addTurn(
    caller: ToolCaller,
    hooks: SessionToolHooks,
    sessionId: string,
    namespace: string | undefined,
    role: SessionTurn['role'],
    content: string,
    metadata?: Record<string, unknown>,
  ): Promise<Memory> {
    const session = await this.store.requireActive(sessionId, namespace);
    let memory!: Memory;
    await this.store.addTurn(session, { role, content, metadata }, async () => {
      const turnText = `[${role}]: ${content}`;
      const duplicate = (await this.memory.findByContent(turnText, session.namespace)) !== null;
      memory = await this.memory.createMemory({
        content: turnText,
        memoryType: MemoryType.WORKING,
        namespace: session.namespace,
        tags: ['session', 'turn', role],
        source: { type: 'conversation', sessionId, agentId: session.agentId },
        salience: role === 'user' ? 5 : 4,
        decayRate: 0.3,
      });
      if (!duplicate) {
        this.recordWrite(hooks, caller, 'session_add_turn', memory.id, memory.content);
        hooks.events?.emit('memory.created', memory);
      }
    });
    return memory;
  }

  async getContext(input: GetContextInput): Promise<{
    relevantMemories: SearchResult[];
    sessionHistory: SessionTurn[];
    mode: ContextSearch['mode'];
    hint?: string;
  }> {
    const session = await this.store.requireActive(input.sessionId, input.namespace);
    await this.store.touch(session);
    const search = await this.searchContext(
      session.namespace,
      input.query,
      input.limit,
      CONTEXT_MIN_SALIENCE,
      [MemoryType.SEMANTIC, MemoryType.EPISODIC],
    );
    const sessionHistory = input.includeSessionHistory
      ? await this.store.listTurns(session, input.historyLimit)
      : [];
    return {
      relevantMemories: search.results,
      sessionHistory,
      mode: search.mode,
      hint: search.hint,
    };
  }

  async end(
    caller: ToolCaller,
    hooks: SessionToolHooks,
    input: EndSessionInput,
  ): Promise<{ archived: boolean; extractedMemoryIds: string[]; archiveNamespace: string }> {
    const session = await this.store.requireActive(input.sessionId, input.namespace);
    const locked = await this.store.beginEnd(session);
    if (!locked) {
      throw new ToolError(
        'not_found',
        'No active session has the id given in `sessionId`.',
        'The session may already be ending or ended.',
      );
    }
    const archiveNamespace = input.archiveNamespace ?? locked.namespace;
    try {
      const turns = await this.store.listTurns(locked, 200);
      const sessionSummary = input.summary
        ?? `Session ${input.sessionId} with ${turns.length} turns`;
      const archiveDuplicate = (await this.memory.findByContent(sessionSummary, archiveNamespace)) !== null;
      const archiveMemory = await this.memory.createMemory({
        content: sessionSummary,
        memoryType: MemoryType.EPISODIC,
        namespace: archiveNamespace,
        tags: ['session', 'archive'],
        source: {
          type: 'conversation',
          sessionId: input.sessionId,
          agentId: locked.agentId,
        },
        salience: 6,
        decayRate: 0.05,
      });
      if (!archiveDuplicate) {
        this.recordWrite(hooks, caller, 'session_end', archiveMemory.id, archiveMemory.content);
        hooks.events?.emit('memory.created', archiveMemory);
      }
      const extractedMemoryIds: string[] = [archiveMemory.id.id];
      if (input.extractMemories) {
        const important = turns.filter((turn) => turn.role === 'user' && turn.content.length > 50);
        for (const turn of important.slice(0, 5)) {
          const extractedDuplicate = (await this.memory.findByContent(turn.content, archiveNamespace)) !== null;
          const extracted = await this.memory.createMemory({
            content: turn.content,
            memoryType: MemoryType.SEMANTIC,
            namespace: archiveNamespace,
            tags: ['extracted', 'from_session'],
            source: {
              type: 'extraction',
              sessionId: input.sessionId,
              agentId: locked.agentId,
            },
            salience: 5,
            decayRate: 0.1,
          });
          extractedMemoryIds.push(extracted.id.id);
          if (!extractedDuplicate) {
            this.recordWrite(hooks, caller, 'session_end', extracted.id, extracted.content);
            hooks.events?.emit('memory.created', extracted);
          }
          await this.memory.createRelation(
            extracted.id,
            archiveMemory.id,
            RelationType.PART_OF,
            0.8,
          );
        }
      }
      await this.purgeWorkingMemories(locked.namespace, input.sessionId, hooks);
      await this.store.deleteByInternalId(locked.internalId, false);
      return { archived: true, extractedMemoryIds, archiveNamespace };
    } catch (error) {
      await this.store.rollbackEnd(locked);
      throw error;
    }
  }

  private recordWrite(
    hooks: SessionToolHooks,
    caller: ToolCaller,
    tool: AuditedTool,
    memoryId: MemoryId,
    content: string,
  ): void {
    hooks.audit?.({
      tool,
      tokenId: caller.tokenId,
      memoryId: memoryId.id,
      namespace: memoryId.namespace,
      contentHash: sha256(content),
    });
  }

  private async purgeWorkingMemories(
    namespace: string,
    sessionId: string,
    hooks: SessionToolHooks = {},
  ): Promise<void> {
    const page = 100;
    for (;;) {
      const ids = await this.store.listMemoryIdsBySession(namespace, sessionId, page, 0);
      if (ids.length === 0) break;
      for (const id of ids) {
        const memoryId = { id, namespace };
        if (await this.memory.deleteMemory(memoryId)) {
          hooks.events?.emit('memory.deleted', memoryId);
        }
      }
    }
  }

  private async searchContext(
    namespace: string,
    query: string,
    limit: number,
    minSalience: number,
    memoryTypes?: MemoryType[],
  ): Promise<ContextSearch> {
    const text = sanitizeSearchQuery(query);
    const embedder = this.memory.getEmbeddingService();
    if (embedder.isEnabled() && text.trim().length > 0) {
      const vector = await embedder.embed(text);
      if (vector) {
        const results = await this.memory.vectorSearch({
          namespace,
          vector,
          limit,
          minSalience,
          ...(memoryTypes ? { memoryTypes } : {}),
        });
        return {
          results: results.filter((hit) => hit.memory.id.namespace === namespace),
          mode: 'semantic',
        };
      }
    }
    const { results, mode } = await this.memory.searchByText(text, {
      namespace,
      limit,
      minSalience,
      ...(memoryTypes ? { memoryTypes } : {}),
    });
    const lexical = mode === 'text';
    return {
      results: results.filter((hit) => hit.memory.id.namespace === namespace),
      mode: lexical ? 'lexical' : mode === 'hybrid' ? 'hybrid' : 'semantic',
      ...(lexical ? { hint: LEXICAL_HINT } : {}),
    };
  }
}