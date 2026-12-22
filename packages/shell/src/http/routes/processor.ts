import type { IRouter } from 'express';
import type { MemoryService } from '@memory-stack/core';
import type { ProcessorConfig } from '../../services/processor-config.js';
import type { MemoryProcessor } from '../../services/processor.js';
import { guarded, requireUnscoped } from '../middleware/access.js';
import { processorPatchSchema, processorScheduleSchema } from './processor-schemas.js';

export function installProcessorRoutes(
  router: IRouter,
  processor: MemoryProcessor,
  memoryService: MemoryService,
): void {
  router.get(
    '/processor',
    guarded({ scope: 'processor:read' }, async (_req, res, caller) => {
      if (!requireUnscoped(caller, res)) return;
      res.json(processor.getStats());
    }),
  );

  router.patch(
    '/processor',
    guarded({ scope: 'processor:write' }, async (req, res, caller) => {
      if (!requireUnscoped(caller, res)) return;
      const parsed = processorPatchSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'validation_error', details: parsed.error.issues });
        return;
      }
      processor.updateConfig(parsed.data as Partial<ProcessorConfig>);
      res.json({
        message: 'Processor configuration updated',
        config: processor.getStats().config,
      });
    }),
  );

  router.post(
    '/processor/run',
    guarded({ scope: 'processor:write' }, async (req, res, caller) => {
      if (!requireUnscoped(caller, res)) return;
      try {
        const { task, threshold, namespace, background } = req.body as Record<string, unknown>;
        if (typeof threshold === 'number' && threshold >= 0 && threshold <= 1) {
          processor.updateConfig({ relationDiscovery: { similarityThreshold: threshold } as never });
        }
        const ns = typeof namespace === 'string' && namespace.length > 0 ? namespace : undefined;

        if (task === 'relations') {
          const effThreshold = processor.getStats().config.relationDiscovery.similarityThreshold;
          if (background === true) {
            processor.runRelationDiscovery({ namespace: ns }).catch((e) => console.error('[Processor] bg relations:', e));
            res.status(202).json({ task: 'relations', status: 'started', namespace: ns ?? null, threshold: effThreshold });
          } else {
            const created = await processor.runRelationDiscovery({ namespace: ns });
            res.json({ task: 'relations', relationsCreated: created, namespace: ns ?? null, threshold: effThreshold });
          }
        } else if (task === 'decay') {
          const processed = await processor.runDecayProcessing({ namespace: ns });
          res.json({ task: 'decay', memoriesProcessed: processed });
        } else if (task === 'consolidation') {
          const consolidated = await processor.runConsolidation();
          res.json({ task: 'consolidation', clustersFound: consolidated });
        } else if (task === 'reconcile') {
          if (background === true) {
            memoryService.reconcileVectors().catch((e) => console.error('[Processor] bg reconcile:', e));
            res.status(202).json({ task: 'reconcile', status: 'started' });
          } else {
            const result = await memoryService.reconcileVectors();
            res.json({ task: 'reconcile', ...result });
          }
        } else if (task === 'all' || !task) {
          await processor.runAll(true);
          res.json({ task: 'all', stats: processor.getStats() });
        } else {
          res.status(400).json({
            error: `Unknown task: ${task}. Valid: relations, decay, consolidation, reconcile, all`,
          });
        }
      } catch {
        res.status(500).json({ error: 'processor_run_failed' });
      }
    }),
  );

  router.post(
    '/processor/start',
    guarded({ scope: 'processor:write' }, async (_req, res, caller) => {
      if (!requireUnscoped(caller, res)) return;
      processor.start();
      res.json({ message: 'Processor started', config: processor.getStats().config });
    }),
  );

  router.post(
    '/processor/stop',
    guarded({ scope: 'processor:write' }, async (_req, res, caller) => {
      if (!requireUnscoped(caller, res)) return;
      await processor.stop();
      res.json({ message: 'Processor stopped' });
    }),
  );

  router.get(
    '/processor/schedule',
    guarded({ scope: 'processor:read' }, async (_req, res, caller) => {
      if (!requireUnscoped(caller, res)) return;
      res.json(processor.getSchedule());
    }),
  );

  router.put(
    '/processor/schedule',
    guarded({ scope: 'processor:write' }, async (req, res, caller) => {
      if (!requireUnscoped(caller, res)) return;
      const parsed = processorScheduleSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'validation_error', details: parsed.error.issues });
        return;
      }
      const schedule = processor.setSchedule(parsed.data);
      res.json({ success: true, schedule });
    }),
  );
}