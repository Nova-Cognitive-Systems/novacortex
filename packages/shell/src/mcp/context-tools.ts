/**
 * The two tools an agent calls at the start of a session: `memory_status`
 * and `memory_wakeup`. Both read one namespace, which the tool handler has
 * already checked against the caller.
 */
import { AGENT_ANSWERING_RULES, type Memory, type MemoryService } from '@novacortex/core';
import { sanitizeSearchQuery } from './query-sanitizer.js';

/** Memories below this salience are not loaded as standing context. */
const MIN_CONTEXT_SALIENCE = 3;
const WAKEUP_TOP = 15;
const WAKEUP_TOPIC_HITS = 10;
/** About 150 tokens for the index, about 900 for full contents. */
const INDEX_BUDGET_CHARS = 640;
const FULL_BUDGET_CHARS = 3600;
const PER_MEMORY_OVERHEAD_CHARS = 50;

const PROTOCOL = `
=== NOVACORTEX MEMORY PROTOCOL ===
1. ON WAKE-UP: You have called memory_status. Review the L1 context below before responding.
2. BEFORE ANSWERING about any past event, project, decision, or stored knowledge: call memory_search FIRST. Never guess from training data.
3. WHEN STORING: Use memory_store for facts, decisions, and important context. Tag with relevant keywords.
4. AFTER SESSIONS: Consider calling memory_store to preserve key decisions and outcomes.
5. WHEN FACTS CHANGE: Store the new fact with memory_store, then link it to the old one with memory_relate and relationType "supersedes". The old version stays as history.
6. ${AGENT_ANSWERING_RULES[0]}
7. ${AGENT_ANSWERING_RULES[1]}
=== END PROTOCOL ===`.trim();

/** A second guard behind the namespace filter of the service: nothing of another namespace is counted or shown. */
function only(namespace: string, memories: Memory[]): Memory[] {
  return memories.filter((memory) => memory.id.namespace === namespace);
}

async function topMemories(service: MemoryService, namespace: string, limit: number): Promise<Memory[]> {
  return only(namespace, await service.searchMemories({ namespace, limit, minSalience: MIN_CONTEXT_SALIENCE }));
}

async function status(service: MemoryService, namespace: string, topN: number) {
  const memories = await topMemories(service, namespace, topN);
  const summary = memories
    .map((memory) => `[${memory.memoryType}|sal:${memory.metadata.effectiveSalience.toFixed(1)}] ${memory.content.slice(0, 200)}`)
    .join('\n');
  return {
    protocol: PROTOCOL,
    namespace,
    l1Context: {
      description: 'Top-salience memories loaded into context (L1 layer)',
      memoriesLoaded: memories.length,
      memories: memories.map((memory) => ({
        id: memory.id.id,
        type: memory.memoryType,
        salience: memory.metadata.effectiveSalience,
        tags: memory.metadata.tags,
        content: memory.content.slice(0, 300),
        createdAt: memory.createdAt,
      })),
    },
    summary: summary || 'No memories found in this namespace yet.',
    instructions: 'Review the protocol above and L1 context. Use memory_search for deeper queries.',
  };
}

async function wakeup(
  service: MemoryService,
  namespace: string,
  input: { query?: string | undefined; depth: 'index' | 'full' },
) {
  const top = await topMemories(service, namespace, WAKEUP_TOP);
  // Topic hits come from the same search as memory_search: by meaning when the query can be embedded.
  const topic = input.query
    ? only(namespace, (await service.searchByText(sanitizeSearchQuery(input.query), { namespace, limit: WAKEUP_TOPIC_HITS }))
      .results.map((result) => result.memory))
    : [];
  const seen = new Set<string>();
  const combined = [...top, ...topic].filter((memory) => {
    if (seen.has(memory.id.id)) return false;
    seen.add(memory.id.id);
    return true;
  });

  if (input.depth === 'index') {
    let used = 0;
    const lines: string[] = [];
    for (const memory of combined) {
      const gist = memory.content.length > 80 ? `${memory.content.slice(0, 77)}...` : memory.content;
      const line = `${memory.id.id.slice(-8)} [${memory.memoryType[0]}${Math.round(memory.metadata.effectiveSalience)}] ${gist}`;
      if (used + line.length > INDEX_BUDGET_CHARS) break;
      used += line.length;
      lines.push(line);
    }
    return {
      namespace,
        depth: 'index',
      totalAvailable: combined.length,
      indexed: lines.length,
      index: lines,
      hint: 'One line per memory: <id-suffix> [<type><salience>] <gist>. Drill down with memory_recall (it takes the id suffix) or memory_search (topic).',
    };
  }

  let used = 0;
  const loaded = combined.filter((memory) => {
    used += memory.content.length + PER_MEMORY_OVERHEAD_CHARS;
    return used <= FULL_BUDGET_CHARS;
  });
  return {
    namespace,
    depth: 'full',
    totalLoaded: loaded.length,
    l1Count: top.length,
    l2Count: topic.length,
    memories: loaded.map((memory) => ({
      id: memory.id.id,
      type: memory.memoryType,
      salience: memory.metadata.effectiveSalience,
      tags: memory.metadata.tags,
      content: memory.content,
      createdAt: memory.createdAt,
    })),
  };
}

export const contextTools = { status, wakeup };
