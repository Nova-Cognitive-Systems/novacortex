import { z } from 'zod';

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'scheduledTime must be HH:MM (24h)');

const taskBlock = z.object({
  enabled: z.boolean().optional(),
  runIntervalMinutes: z.number().finite().min(1).max(35000).optional(),
}).strict();

const relationDiscoveryBlock = taskBlock.extend({
  similarityThreshold: z.number().min(0).max(1).optional(),
  maxRelationsPerMemory: z.number().int().min(1).optional(),
}).strict();

const consolidationBlock = taskBlock.extend({
  similarityThreshold: z.number().min(0).max(1).optional(),
  minMemoriesForConsolidation: z.number().int().min(1).optional(),
}).strict();

export const processorPatchSchema = z.object({
  relationDiscovery: relationDiscoveryBlock.optional(),
  decayProcessing: taskBlock.optional(),
  consolidation: consolidationBlock.optional(),
}).strict();

export const processorScheduleSchema = z.object({
  mode: z.enum(['interval', 'scheduled', 'disabled']).optional(),
  intervalMinutes: z.number().finite().min(1).max(35000).optional(),
  scheduledTime: z.union([clockTime, z.null()]).optional(),
  onNewMemory: z.boolean().optional(),
}).strict();