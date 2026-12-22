import type { IRouter, Request, Response } from 'express';
import type { MemoryService } from '@memory-stack/core';
import type { ProcessorConfig } from '../../services/processor-config.js';
import type { MemoryProcessor } from '../../services/processor.js';
import { requireScopes } from '../middleware/auth.js';

export function installProcessorRoutes(
  router: IRouter,
  processor: MemoryProcessor,
  memoryService: MemoryService,
): void {
  router.get('/processor', requireScopes('processor:read'), (_req: Request, res: Response) => {
    res.json(processor.getStats());
  });

  router.patch('/processor', requireScopes('processor:write'), (req: Request, res: Response) => {
    try {
      const config = req.body as Partial<ProcessorConfig>;
      processor.updateConfig(config);
      res.json({
        message: 'Processor configuration updated',
        config: processor.getStats().config,
      });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  router.post('/processor/run', requireScopes('processor:write'), async (req: Request, res: Response) => {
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
        const processed = await processor.runDecayProcessing();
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
        await processor.runAll();
        res.json({ task: 'all', stats: processor.getStats() });
      } else {
        res.status(400).json({
          error: `Unknown task: ${task}. Valid: relations, decay, consolidation, reconcile, all`,
        });
      }
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  router.post('/processor/start', requireScopes('processor:write'), (_req: Request, res: Response) => {
    processor.start();
    res.json({ message: 'Processor started', config: processor.getStats().config });
  });

  router.post('/processor/stop', requireScopes('processor:write'), (_req: Request, res: Response) => {
    processor.stop();
    res.json({ message: 'Processor stopped' });
  });

  router.get('/processor/schedule', requireScopes('processor:read'), (_req: Request, res: Response) => {
    res.json(processor.getSchedule());
  });

  router.put('/processor/schedule', requireScopes('processor:write'), (req: Request, res: Response) => {
    try {
      const schedule = processor.setSchedule(req.body);
      res.json({ success: true, schedule });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to update schedule' });
    }
  });
}