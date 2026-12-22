export interface ProcessorConfig {
  relationDiscovery: {
    enabled: boolean;
    similarityThreshold: number;
    maxRelationsPerMemory: number;
    runIntervalMinutes: number;
  };
  decayProcessing: {
    enabled: boolean;
    runIntervalMinutes: number;
  };
  consolidation: {
    enabled: boolean;
    similarityThreshold: number;
    minMemoriesForConsolidation: number;
    runIntervalMinutes: number;
  };
}

export const DEFAULT_PROCESSOR_CONFIG: ProcessorConfig = {
  relationDiscovery: {
    enabled: false,
    similarityThreshold: 0.6,
    maxRelationsPerMemory: 5,
    runIntervalMinutes: 60,
  },
  decayProcessing: {
    enabled: true,
    runIntervalMinutes: 360,
  },
  consolidation: {
    enabled: false,
    similarityThreshold: 0.95,
    minMemoriesForConsolidation: 3,
    runIntervalMinutes: 1440,
  },
};

export interface ProcessingStats {
  lastRun: Date | null;
  relationsCreated: number;
  memoriesDecayed: number;
  memoriesConsolidated: number;
  errors: string[];
}

export interface SchedulerConfig {
  mode: 'interval' | 'scheduled' | 'disabled';
  intervalMinutes: number;
  scheduledTime: string | null;
  onNewMemory: boolean;
}

export const DEFAULT_SCHEDULER: SchedulerConfig = {
  mode: 'interval',
  intervalMinutes: 60,
  scheduledTime: null,
  onNewMemory: false,
};