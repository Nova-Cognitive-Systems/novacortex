import type { ToolInput, ToolName } from '../mcp/schemas.js';
import type { SearchResult } from '@memory-stack/core';
import type { ToolCaller } from '../mcp/server.js';
import type { SessionService, SessionToolHooks } from './session-context.js';

const SESSION_TOOLS = new Set<string>([
  'session_start',
  'session_add_turn',
  'session_get_context',
  'session_end',
]);

function mapSessionHit(hit: SearchResult) {
  return { id: hit.memory.id.id, content: hit.memory.content, score: hit.score };
}

export function isSessionTool(name: string): boolean {
  return SESSION_TOOLS.has(name);
}

export async function dispatchSessionTool(
  sessions: SessionService,
  caller: ToolCaller,
  resolveNamespace: (caller: ToolCaller, named: string | undefined) => string,
  name: ToolName,
  input: unknown,
  hooks: SessionToolHooks = {},
): Promise<unknown> {
  switch (name) {
    case 'session_start': {
      const start = input as ToolInput<'session_start'>;
      const { sessionId, initialContext, mode, hint } = await sessions.start(caller, hooks, {
        sessionId: start.sessionId,
        agentId: start.agentId,
        namespace: resolveNamespace(caller, start.namespace),
        contextQuery: start.contextQuery,
        contextLimit: start.contextLimit,
      });
      return {
        sessionId,
        started: true,
        ...(mode ? { searchMode: mode, ...(hint ? { hint } : {}) } : {}),
        initialContext: initialContext.map(mapSessionHit),
      };
    }
    case 'session_add_turn': {
      const turn = input as ToolInput<'session_add_turn'>;
      const memory = await sessions.addTurn(
        caller, hooks, turn.sessionId, caller.namespace, turn.role, turn.content, turn.metadata,
      );
      return { added: true, sessionId: turn.sessionId, memoryId: memory.id.id, role: turn.role };
    }
    case 'session_get_context': {
      const ctx = input as ToolInput<'session_get_context'>;
      const { relevantMemories, sessionHistory, mode, hint } = await sessions.getContext({
        sessionId: ctx.sessionId,
        namespace: caller.namespace,
        query: ctx.query,
        limit: ctx.limit,
        includeSessionHistory: ctx.includeSessionHistory,
        historyLimit: ctx.historyLimit,
      });
      return {
        sessionId: ctx.sessionId,
        searchMode: mode,
        ...(hint ? { hint } : {}),
        relevantMemories: relevantMemories.map((hit) => ({
          ...mapSessionHit(hit),
          type: hit.memory.memoryType,
        })),
        sessionHistory: sessionHistory.map(({ role, content, timestamp }) => ({ role, content, timestamp })),
      };
    }
    case 'session_end': {
      const end = input as ToolInput<'session_end'>;
      const ended = await sessions.end(caller, hooks, {
        sessionId: end.sessionId,
        namespace: caller.namespace,
        summary: end.summary,
        extractMemories: end.extractMemories,
        archiveNamespace: end.archiveNamespace === undefined
          ? undefined
          : resolveNamespace(caller, end.archiveNamespace),
      });
      return {
        sessionId: end.sessionId,
        archived: ended.archived,
        extractedMemoryIds: ended.extractedMemoryIds,
        archiveNamespace: ended.archiveNamespace,
      };
    }
    default:
      throw new Error(`not a session tool: ${name}`);
  }
}