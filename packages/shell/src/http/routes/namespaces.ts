/**
 * Namespaces. A namespace exists once a memory is stored in it; registering
 * one stores a marker memory. The limit is the quota of the active license.
 */
import type { IRouter, Request } from 'express';
import { MemoryType } from '@memory-stack/core';
import { bodyString, guarded } from '../middleware/access.js';
import type { MemoryRuntime } from '../../services/memory-runtime.js';

const NAME = /^[a-zA-Z0-9_-]+$/;

function upgradeHint(tier: string): string | null {
  if (tier === 'unregistered') return 'Activate a license key to raise the namespace limit.';
  if (tier === 'free') return 'A higher license tier allows more namespaces.';
  return null;
}

export function installNamespacesRoutes(router: IRouter, runtime: MemoryRuntime): void {
  const { service } = runtime;

  router.get(
    '/namespaces',
    guarded({ scope: 'namespaces:read' }, async (_req, res, caller) => {
      const quota = runtime.quota();
      if (caller.namespaceClaim) {
        // A bound token has one namespace and cannot add another.
        res.json({
          data: [caller.namespaceClaim],
          count: 1,
          limit: quota.limit,
          remaining: 0,
          tier: quota.tier,
          upgrade: null,
        });
        return;
      }
      const stored = (await service.getStats()).namespaces;
      const namespaces = [...new Set(['default', ...stored])].sort();
      res.json({
        data: namespaces,
        count: namespaces.length,
        limit: quota.limit,
        // Counted like the quota: `default` takes a slot only when it holds a memory.
        remaining: Math.max(0, quota.limit - stored.length),
        tier: quota.tier,
        upgrade: upgradeHint(quota.tier),
      });
    }),
  );

  router.post(
    '/namespaces',
    guarded({ scope: 'namespaces:write', namespace: (req) => bodyString(req, 'name') }, async (req, res) => {
      const { name, description, agentId } = (req.body ?? {}) as Record<string, unknown>;
      if (!name || typeof name !== 'string') {
        res.status(400).json({ error: 'Namespace name is required' });
        return;
      }
      if (!NAME.test(name)) {
        res.status(400).json({ error: 'Namespace name must be alphanumeric with hyphens/underscores only' });
        return;
      }
      const stored = (await service.getStats()).namespaces;
      if (name === 'default' || stored.includes(name)) {
        res.status(409).json({ error: `Namespace '${name}' already exists` });
        return;
      }
      const about = typeof description === 'string' && description ? description : null;
      const agent = typeof agentId === 'string' && agentId ? agentId : null;
      // The marker memory establishes the namespace. The quota is checked by
      // the service, which answers a full quota with the namespace-limit error.
      const marker = await service.createMemory({
        content: `Namespace: ${name}${about ? ` - ${about}` : ''}${agent ? ` (Agent: ${agent})` : ''}`,
        memoryType: MemoryType.SEMANTIC,
        namespace: name,
        tags: ['_namespace_meta'],
        source: { type: 'api', agentId: agent ?? undefined },
        salience: 10,
      });
      res.status(201).json({
        namespace: name,
        description: about,
        agentId: agent,
        created: true,
        metaMemoryId: marker.id,
      });
    }),
  );

  // Removes every memory of the namespace, superseded versions included.
  router.delete(
    '/namespaces/:name',
    guarded({ scope: 'namespaces:write', namespace: (req: Request) => req.params['name']! }, async (req, res) => {
      const name = req.params['name']!;
      if (name === 'default') {
        res.status(400).json({ error: 'Cannot delete default namespace' });
        return;
      }
      await runtime.sessions.purgeNamespace(name);
      let deleted = 0;
      for (;;) {
        const memories = await service.searchMemories({ namespace: name, limit: 1000, includeInvalidated: true });
        if (memories.length === 0) break;
        let removed = 0;
        for (const memory of memories) {
          if (await service.deleteMemory(memory.id)) removed += 1;
        }
        deleted += removed;
        if (removed === 0) break;
      }
      res.json({ namespace: name, deleted: true, memoriesDeleted: deleted });
    }),
  );
}
