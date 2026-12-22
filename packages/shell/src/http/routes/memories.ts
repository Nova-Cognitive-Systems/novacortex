/**
 * Memory CRUD, relations and maintenance. Reads need memories:read, every
 * other call needs memories:write. A bound token works in its own namespace
 * when the request names none and is refused when it names another.
 */
import type { IRouter, Request, Response } from 'express';
import type { Memory, MemoryRelation, MemoryType } from '@memory-stack/core';
import {
  bodyString,
  denyNamespace,
  guarded,
  queryString,
  scopedNamespace,
  within,
  type Caller,
} from '../middleware/access.js';
import { runEmbeddingBackfill } from '../../services/embedding-backfill.js';
import type { MemoryRuntime } from '../../services/memory-runtime.js';
import { installChatImportRoutes } from './ingest.js';
import {
  CreateMemorySchema,
  CreateRelationSchema,
  SearchQuerySchema,
  UpdateMemorySchema,
} from './memory-schemas.js';

const READ = 'memories:read';
const WRITE = 'memories:write';

const pathNamespace = (req: Request): string => req.params['namespace']!;

/** A bound token sees a relation only when both ends are in its namespace. */
function visibleRelations(caller: Caller, relations: readonly MemoryRelation[]): MemoryRelation[] {
  return relations.filter((relation) => within(caller, [relation.fromMemory.namespace, relation.toMemory.namespace]));
}

export function visibleMemory(caller: Caller, memory: Memory): Memory {
  if (!caller.namespaceClaim) return memory;
  return { ...memory, relations: visibleRelations(caller, memory.relations) };
}

function validationError(res: Response, issues: unknown): void {
  res.status(400).json({ error: 'Validation error', details: issues });
}

function queryList<T>(value: unknown): T[] | undefined {
  if (!value) return undefined;
  return (Array.isArray(value) ? value : [value]) as T[];
}

function installCollection(router: IRouter, runtime: MemoryRuntime): void {
  const { service, events } = runtime;

  router.post(
    '/memories',
    guarded({ scope: WRITE, namespace: (req) => bodyString(req, 'namespace') }, async (req, res, caller) => {
      const parsed = CreateMemorySchema.safeParse(req.body);
      if (!parsed.success) {
        validationError(res, parsed.error.issues);
        return;
      }
      const memory = await service.createMemory({
        ...parsed.data,
        namespace: scopedNamespace(caller, parsed.data.namespace),
      });
      res.status(201).json(memory);
      events.emit('memory.created', memory);
    }),
  );

  router.get(
    '/memories',
    guarded({ scope: READ, namespace: (req) => queryString(req, 'namespace') }, async (req, res, caller) => {
      const parsed = SearchQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        validationError(res, parsed.error.issues);
        return;
      }
      const options = {
        ...parsed.data,
        namespace: scopedNamespace(caller, parsed.data.namespace),
        memoryTypes: queryList<MemoryType>(req.query['memoryTypes']),
        tags: queryList<string>(req.query['tags']),
      };
      const [memories, total] = await Promise.all([
        service.searchMemories(options),
        service.countMemories(options),
      ]);
      res.json({
        data: memories.map((memory) => visibleMemory(caller, memory)),
        count: memories.length,
        total,
        limit: options.limit ?? 100,
        offset: options.offset ?? 0,
      });
    }),
  );
}

function installRelations(router: IRouter, runtime: MemoryRuntime): void {
  const { service } = runtime;

  router.post(
    '/memories/relations',
    guarded(
      {
        scope: WRITE,
        namespace: (req) => [bodyString(req, 'fromNamespace'), bodyString(req, 'toNamespace')]
          .filter((name): name is string => name !== undefined),
      },
      async (req, res) => {
        const parsed = CreateRelationSchema.safeParse(req.body);
        if (!parsed.success) {
          validationError(res, parsed.error.issues);
          return;
        }
        // Both ends must exist, so that no edge points at nothing.
        const fromId = { id: parsed.data.fromMemoryId, namespace: parsed.data.fromNamespace };
        const toId = { id: parsed.data.toMemoryId, namespace: parsed.data.toNamespace };
        const [fromMemory, toMemory] = await Promise.all([service.getMemory(fromId), service.getMemory(toId)]);
        if (!fromMemory || !toMemory) {
          const missing = [!fromMemory && 'fromMemoryId', !toMemory && 'toMemoryId'].filter(Boolean);
          res.status(404).json({
            error: 'Relation endpoint not found',
            message: `Memory not found for: ${missing.join(', ')}`,
          });
          return;
        }
        const relation = await service.createRelation(
          fromId,
          toId,
          parsed.data.relationType,
          parsed.data.strength,
          parsed.data.bidirectional,
          parsed.data.metadata,
        );
        res.status(201).json(relation);
      },
    ),
  );

  router.delete(
    '/memories/relations/:id',
    guarded({ scope: WRITE }, async (req, res, caller) => {
      const id = req.params['id']!;
      if (caller.namespaceClaim) {
        // The request names no namespace, so the stored edge decides.
        const ends = await runtime.relationEnds(id);
        if (!ends) {
          res.status(404).json({ error: 'Relation not found' });
          return;
        }
        if (!within(caller, [ends.fromNamespace, ends.toNamespace])) {
          denyNamespace(res);
          return;
        }
      }
      const deleted = await service.deleteRelation(id);
      if (!deleted) {
        res.status(404).json({ error: 'Relation not found' });
        return;
      }
      res.status(204).send();
    }),
  );
}

function installMaintenance(router: IRouter, runtime: MemoryRuntime): void {
  const { service } = runtime;

  router.post(
    '/memories/embeddings/generate',
    guarded({ scope: WRITE }, (_req, res, caller) => {
      if (!service.getEmbeddingService().isEnabled()) {
        res.status(400).json({
          error: 'OPENAI_API_KEY not configured',
          message: 'No embedding provider is configured. Set EMBEDDING_URL and EMBEDDING_API_KEY, or use the built-in local model.',
        });
        return;
      }
      const startedAt = new Date().toISOString();
      runtime.background(runEmbeddingBackfill(
        service,
        runtime.jobs,
        caller.namespaceClaim ? { namespace: caller.namespaceClaim } : {},
      ));
      res.json({ status: 'started', startedAt, message: 'Embedding generation running in background' });
    }),
  );

  router.post(
    '/memories/deduplicate',
    guarded({ scope: WRITE, namespace: (req) => bodyString(req, 'namespace') }, async (req, res, caller) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const named = typeof body['namespace'] === 'string' && body['namespace'] ? body['namespace'] : 'default';
      const namespace = caller.namespaceClaim ?? named;
      const threshold = typeof body['threshold'] === 'number' ? body['threshold'] : 0.92;
      const limit = typeof body['limit'] === 'number' ? body['limit'] : 1000;
      const dryRun = body['dryRun'] === true;

      const memories = await service.searchMemories({ namespace, limit: Math.min(limit, 5000) });
      if (memories.length < 2) {
        res.json({ duplicatesFound: 0, duplicatesRemoved: 0, memoriesChecked: memories.length });
        return;
      }

      const duplicates = findDuplicates(memories, threshold);
      if (dryRun) {
        res.json({
          dryRun: true,
          memoriesChecked: memories.length,
          duplicatesFound: duplicates.length,
          duplicates: duplicates.slice(0, 20),
        });
        return;
      }

      const removed: string[] = [];
      for (const duplicate of duplicates) {
        try {
          await service.deleteMemory({ id: duplicate.removeId, namespace });
          removed.push(duplicate.removeId);
        } catch {
          // Already gone.
        }
      }
      res.json({
        memoriesChecked: memories.length,
        duplicatesFound: duplicates.length,
        duplicatesRemoved: removed.length,
        removedIds: removed,
      });
    }),
  );
}

interface Duplicate {
  keepId: string;
  removeId: string;
  reason: string;
}

/** Exact duplicates by content hash, then near duplicates by Jaccard similarity of the words. */
function findDuplicates(memories: readonly Memory[], threshold: number): Duplicate[] {
  const seen = new Map<string, string>();
  const duplicates: Duplicate[] = [];
  for (const memory of memories) {
    const existing = seen.get(memory.contentHash);
    if (existing) {
      duplicates.push({ keepId: existing, removeId: memory.id.id, reason: 'exact_hash' });
      continue;
    }
    seen.set(memory.contentHash, memory.id.id);
  }

  const tokensOf = (memory: Memory): Set<string> =>
    new Set(memory.content.toLowerCase().split(/\s+/).filter((token) => token.length > 3));
  const processed = memories.filter((memory) => !duplicates.some((entry) => entry.removeId === memory.id.id));
  for (let i = 0; i < processed.length; i += 1) {
    const a = processed[i]!;
    const aTokens = tokensOf(a);
    for (let j = i + 1; j < processed.length; j += 1) {
      const b = processed[j]!;
      const bTokens = tokensOf(b);
      if (aTokens.size === 0 || bTokens.size === 0) continue;
      const intersection = [...aTokens].filter((token) => bTokens.has(token)).length;
      const union = new Set([...aTokens, ...bTokens]).size;
      const similarity = intersection / union;
      if (similarity >= threshold) {
        // The one with the higher salience stays.
        const keepId = a.metadata.effectiveSalience >= b.metadata.effectiveSalience ? a.id.id : b.id.id;
        const removeId = keepId === a.id.id ? b.id.id : a.id.id;
        duplicates.push({ keepId, removeId, reason: `fuzzy_similarity_${similarity.toFixed(2)}` });
        break;
      }
    }
  }
  return duplicates;
}

function installItem(router: IRouter, runtime: MemoryRuntime): void {
  const { service, events } = runtime;
  const memoryId = (req: Request) => ({ id: req.params['id']!, namespace: req.params['namespace']! });

  router.get(
    '/memories/:namespace/:id',
    guarded({ scope: READ, namespace: pathNamespace }, async (req, res, caller) => {
      const memory = await service.getMemory(memoryId(req), req.query['includeRelations'] === 'true');
      if (!memory) {
        res.status(404).json({ error: 'Memory not found' });
        return;
      }
      res.json(visibleMemory(caller, memory));
    }),
  );

  router.patch(
    '/memories/:namespace/:id',
    guarded({ scope: WRITE, namespace: pathNamespace }, async (req, res) => {
      const parsed = UpdateMemorySchema.safeParse(req.body);
      if (!parsed.success) {
        validationError(res, parsed.error.issues);
        return;
      }
      const memory = await service.updateMemory(memoryId(req), parsed.data);
      if (!memory) {
        res.status(404).json({ error: 'Memory not found' });
        return;
      }
      res.json(memory);
      events.emit('memory.updated', memory);
    }),
  );

  router.delete(
    '/memories/:namespace/:id',
    guarded({ scope: WRITE, namespace: pathNamespace }, async (req, res) => {
      const id = memoryId(req);
      const deleted = await service.deleteMemory(id);
      if (!deleted) {
        res.status(404).json({ error: 'Memory not found' });
        return;
      }
      res.status(204).send();
      events.emit('memory.deleted', id);
    }),
  );

  // Walks the supersedes chain to the current version of a fact.
  router.get(
    '/memories/:namespace/:id/current',
    guarded({ scope: READ, namespace: pathNamespace }, async (req, res, caller) => {
      const result = await service.getCurrentFact(memoryId(req));
      if (!result) {
        res.status(404).json({ error: 'Memory not found' });
        return;
      }
      // A chain that leaves the namespace of a bound token is not shown in part.
      if (!within(caller, result.chain.map((memory) => memory.id.namespace))) {
        denyNamespace(res);
        return;
      }
      res.json({
        current: visibleMemory(caller, result.current),
        superseded: result.superseded,
        hops: result.chain.length - 1,
        chain: result.chain.map((memory) => ({
          id: memory.id,
          content: memory.content,
          createdAt: memory.createdAt,
          invalidatedAt: memory.invalidatedAt ?? null,
        })),
      });
    }),
  );

  router.get(
    '/memories/:namespace/:id/similar',
    guarded(
      {
        scope: READ,
        namespace: (req) => {
          const target = queryString(req, 'targetNamespace');
          return target === undefined ? pathNamespace(req) : [pathNamespace(req), target];
        },
      },
      async (req, res, caller) => {
        const limit = parseInt(req.query['limit'] as string, 10) || 10;
        const target = scopedNamespace(caller, queryString(req, 'targetNamespace'));
        const results = await service.findSimilar(memoryId(req), limit, target);
        const visible = results.filter((result) => within(caller, [result.memory.id.namespace]));
        res.json({ data: visible, count: visible.length });
      },
    ),
  );

  router.get(
    '/memories/:namespace/:id/relations',
    guarded({ scope: READ, namespace: pathNamespace }, async (req, res, caller) => {
      const relations = visibleRelations(caller, await service.getRelations(memoryId(req)));
      res.json({ data: relations, count: relations.length });
    }),
  );
}

/** Fixed paths are registered before `/memories/:namespace/:id`, which would match them. */
export function installMemoriesRoutes(router: IRouter, runtime: MemoryRuntime): void {
  installChatImportRoutes(router, runtime);
  installCollection(router, runtime);
  installRelations(router, runtime);
  installMaintenance(router, runtime);
  installItem(router, runtime);
}
