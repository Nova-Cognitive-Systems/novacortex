import type { JobSink, MemoryService } from '@memory-stack/core';
import { runMemoryDecay, type DecayClock } from './decay.js';
import { runEmbeddingBackfill } from './embedding-backfill.js';
import { runConsolidation } from './processor-consolidation.js';
import {
  DEFAULT_PROCESSOR_CONFIG,
  DEFAULT_SCHEDULER,
  type ProcessorConfig,
  type ProcessingStats,
  type SchedulerConfig,
} from './processor-config.js';
import { runRelationDiscovery } from './processor-relations.js';
import { getWebhookService } from './webhooks.js';

export type { ProcessorConfig, ProcessingStats, SchedulerConfig } from './processor-config.js';
export { DEFAULT_PROCESSOR_CONFIG, DEFAULT_SCHEDULER } from './processor-config.js';

export class MemoryProcessor {
  private config: ProcessorConfig;
  private stats: ProcessingStats;
  private intervals: NodeJS.Timeout[] = [];
  private running = false;
  private embeddingRunning = false;
  private scheduler: SchedulerConfig = { ...DEFAULT_SCHEDULER };
  private scheduledTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly memoryService: MemoryService,
    private readonly jobs: JobSink,
    config: Partial<ProcessorConfig> = {},
  ) {
    this.config = { ...DEFAULT_PROCESSOR_CONFIG, ...config };
    this.stats = {
      lastRun: null,
      relationsCreated: 0,
      memoriesDecayed: 0,
      memoriesConsolidated: 0,
      errors: [],
    };
  }

  getSchedule(): SchedulerConfig {
    return { ...this.scheduler };
  }

  setSchedule(config: Partial<SchedulerConfig>): SchedulerConfig {
    this.scheduler = { ...this.scheduler, ...config };
    this.stop();
    if (this.scheduler.mode !== 'disabled') this.start();
    return this.getSchedule();
  }

  async embedByIds(ids: ReadonlyArray<{ id: string; namespace: string }>): Promise<number> {
    const embedder = this.memoryService.getEmbeddingService();
    if (!embedder.isEnabled() || ids.length === 0) return 0;
    let done = 0;
    const CONC = 5;
    for (let i = 0; i < ids.length; i += CONC) {
      const batch = ids.slice(i, i + CONC);
      const results = await Promise.all(batch.map((id) => this.embedSingleMemory(id).catch(() => false)));
      done += results.filter(Boolean).length;
    }
    return done;
  }

  async embedSingleMemory(memoryId: { id: string; namespace: string }): Promise<boolean> {
    const embedder = this.memoryService.getEmbeddingService();
    if (!embedder.isEnabled()) return false;
    try {
      await this.memoryService.connect();
      const memory = await this.memoryService.getMemory(memoryId);
      if (!memory) return false;
      const vector = await embedder.embed(memory.content);
      if (vector) {
        await this.memoryService.storeEmbedding(memoryId, vector);
        return true;
      }
    } catch (e) {
      console.error('[Processor] Single embed error:', e);
    }
    return false;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    console.log('[Processor] Starting memory processor...');

    if (this.config.relationDiscovery.enabled) {
      const interval = setInterval(
        () => void this.runRelationDiscovery(),
        this.config.relationDiscovery.runIntervalMinutes * 60_000,
      );
      this.intervals.push(interval);
    }
    if (this.config.decayProcessing.enabled) {
      const interval = setInterval(
        () => void this.runDecayProcessing(),
        this.config.decayProcessing.runIntervalMinutes * 60_000,
      );
      this.intervals.push(interval);
    }
    if (this.config.consolidation.enabled) {
      const interval = setInterval(
        () => void this.runConsolidation(),
        this.config.consolidation.runIntervalMinutes * 60_000,
      );
      this.intervals.push(interval);
    }
    if (this.scheduler.scheduledTime) this.scheduleAtTime(this.scheduler.scheduledTime);
    setTimeout(() => void this.runAll(), 5000);
  }

  private scheduleAtTime(timeStr: string): void {
    const parts = timeStr.split(':').map(Number);
    const hours = parts[0] ?? 0;
    const mins = parts[1] ?? 0;
    const now = new Date();
    const next = new Date();
    next.setHours(hours, mins, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    const delay = next.getTime() - now.getTime();
    this.scheduledTimer = setTimeout(() => {
      void this.runAll();
      this.scheduleAtTime(timeStr);
    }, delay);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    for (const interval of this.intervals) clearInterval(interval);
    this.intervals = [];
    if (this.scheduledTimer) {
      clearTimeout(this.scheduledTimer);
      this.scheduledTimer = null;
    }
    console.log('[Processor] Stopped memory processor');
  }

  async runAll(): Promise<void> {
    console.log('[Processor] Running all processing tasks...');
    if (this.config.relationDiscovery.enabled) await this.runRelationDiscovery();
    if (this.config.decayProcessing.enabled) await this.runDecayProcessing();
    if (this.config.consolidation.enabled) await this.runConsolidation();
    this.stats.lastRun = new Date();
    void getWebhookService()?.emit('processor.completed', this.getStats());
  }

  async runEmbeddingGeneration(): Promise<number> {
    if (this.embeddingRunning) return 0;
    this.embeddingRunning = true;
    try {
      const result = await runEmbeddingBackfill(this.memoryService, this.jobs);
      console.log(`[Processor] Embedding generation complete: ${result.filled} new embeddings`);
      return result.filled;
    } catch (error) {
      const msg = `Embedding generation error: ${error}`;
      console.error('[Processor]', msg);
      this.stats.errors.push(msg);
      return 0;
    } finally {
      this.embeddingRunning = false;
    }
  }

  async runRelationDiscovery(opts: { namespace?: string; limit?: number } = {}): Promise<number> {
    try {
      return await runRelationDiscovery(
        this.memoryService,
        this.config.relationDiscovery,
        this.stats,
        () => this.runEmbeddingGeneration(),
        opts,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.stats.errors.push(msg);
      return 0;
    }
  }

  async runDecayProcessing(options: { clock?: DecayClock; namespace?: string } = {}): Promise<number> {
    console.log('[Processor] Running decay processing...');
    try {
      const clock = options.clock ?? { now: () => new Date() };
      const result = await runMemoryDecay(this.memoryService, clock, { namespace: options.namespace });
      this.stats.memoriesDecayed += result.updated;
      console.log(`[Processor] Decay processing complete: ${result.updated} memories processed`);
      return result.updated;
    } catch (error) {
      const msg = `Decay processing error: ${error}`;
      console.error('[Processor]', msg);
      this.stats.errors.push(msg);
      return 0;
    }
  }

  async runConsolidation(): Promise<number> {
    try {
      return await runConsolidation(this.memoryService, this.config.consolidation, this.stats);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.stats.errors.push(msg);
      return 0;
    }
  }

  getStats(): ProcessingStats & { config: ProcessorConfig } {
    return { ...this.stats, config: this.config };
  }

  updateConfig(config: Partial<ProcessorConfig>): void {
    this.config = {
      ...this.config,
      ...config,
      relationDiscovery: { ...this.config.relationDiscovery, ...config.relationDiscovery },
      decayProcessing: { ...this.config.decayProcessing, ...config.decayProcessing },
      consolidation: { ...this.config.consolidation, ...config.consolidation },
    };
    if (this.running) {
      this.stop();
      this.start();
    }
  }
}

let processorInstance: MemoryProcessor | null = null;
export function setProcessorInstance(processor: MemoryProcessor): void {
  processorInstance = processor;
}
export function getProcessor(): MemoryProcessor | null {
  return processorInstance;
}