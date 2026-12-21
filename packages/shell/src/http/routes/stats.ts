import type { IRouter, Request, Response } from 'express';
import { rateLimit, requireScopes } from '../middleware/auth.js';

export interface StatsMemory {
  id: { namespace: string };
  memoryType?: string;
  createdAt?: Date | string;
  accessedAt?: Date | string;
}

export interface StatsReader {
  searchMemories(options: {
    limit: number;
    includeInvalidated: boolean;
    namespace?: string;
  }): Promise<StatsMemory[]>;
}

export interface StatsBody {
  total: number;
  byNamespace: Record<string, number>;
  byType: Record<string, number>;
  recentActivity: { created: number; updated: number };
}

const EMPTY: StatsBody = {
  total: 0,
  byNamespace: {},
  byType: {},
  recentActivity: { created: 0, updated: 0 },
};

function asDate(value: Date | string | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Counters for the token namespace when the token has one. The query string is ignored. */
export async function collectStats(reader: StatsReader, namespaceClaim?: string): Promise<StatsBody> {
  const memories = await reader.searchMemories({
    limit: 10000,
    includeInvalidated: true,
    ...(namespaceClaim ? { namespace: namespaceClaim } : {}),
  });
  const byNamespace: Record<string, number> = {};
  const byType: Record<string, number> = {};
  let recentCreated = 0;
  let recentUpdated = 0;
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  for (const memory of memories) {
    const namespace = memory.id.namespace || 'default';
    if (namespaceClaim && namespace !== namespaceClaim) continue;
    byNamespace[namespace] = (byNamespace[namespace] ?? 0) + 1;
    const type = memory.memoryType || 'unknown';
    byType[type] = (byType[type] ?? 0) + 1;
    const created = asDate(memory.createdAt);
    const accessed = asDate(memory.accessedAt);
    if (created && created > oneDayAgo) recentCreated += 1;
    if (accessed && accessed > oneDayAgo) recentUpdated += 1;
  }
  return {
    total: Object.values(byNamespace).reduce((sum, count) => sum + count, 0),
    byNamespace,
    byType,
    recentActivity: { created: recentCreated, updated: recentUpdated },
  };
}

export function installStatsRoute(app: IRouter, reader?: StatsReader): void {
  app.get('/stats', rateLimit({ perMinute: 60 }), requireScopes('memories:read'), async (req: Request, res: Response) => {
    try {
      if (!reader) {
        res.json(EMPTY);
        return;
      }
      res.json(await collectStats(reader, req.auth?.namespaceClaim));
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });
}
