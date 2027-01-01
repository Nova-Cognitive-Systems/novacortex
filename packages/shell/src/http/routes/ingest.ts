/**
 * POST /memories/ingest — conversation distillation entry point.
 * Install before the memories router so /memories/ingest/:jobId is not captured.
 */
import type { IRouter } from 'express';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import type { IntelligenceService, IngestResult, Memory } from '@novacortex/core';
import { bodyString, denyNamespace, guarded, scopedNamespace, within } from '../middleware/access.js';
import { importChat } from '../../services/chat-importer.js';
import { getProcessor } from '../../services/processor.js';
import type { MemoryRuntime } from '../../services/memory-runtime.js';

const WRITE = 'memories:write';

const IngestMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'system', 'tool']),
  content: z.string().min(1).max(100_000),
  name: z.string().max(200).optional(),
  timestamp: z.string().max(64).optional(),
});

const IngestSchema = z.object({
  messages: z.array(IngestMessageSchema).min(1).max(1000),
  namespace: z.string().min(1).max(200).optional(),
  sessionId: z.string().max(200).optional(),
  agentId: z.string().max(200).optional(),
  dryRun: z.boolean().optional(),
  wait: z.boolean().optional(),
  resolve: z.boolean().optional(),
  // What to extract. Without the field: facts alone.
  extract: z.array(z.enum(['facts', 'profile'])).min(1).max(2).optional(),
});

interface IngestJob {
  id: string;
  status: 'pending' | 'processing' | 'done' | 'error';
  namespace: string;
  createdAt: Date;
  finishedAt?: Date;
  result?: IngestResult;
  error?: string;
}

const jobs = new Map<string, IngestJob>();
const JOB_TTL_MS = 60 * 60 * 1000;

setInterval(() => {
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const [id, job] of jobs.entries()) {
    if (job.createdAt.getTime() < cutoff) jobs.delete(id);
  }
}, 60_000).unref?.();

export function clearIngestJobs(): void {
  jobs.clear();
}

/** @internal tests only */
export function seedIngestJobForTest(namespace: string): string {
  const job: IngestJob = {
    id: randomUUID(),
    status: 'done',
    namespace,
    createdAt: new Date(),
    finishedAt: new Date(),
  };
  jobs.set(job.id, job);
  return job.id;
}

export function installIngestRoutes(router: IRouter, intelligence: IntelligenceService): void {
  router.post(
    '/memories/ingest',
    guarded({ scope: WRITE, namespace: (req) => bodyString(req, 'namespace') }, async (req, res, caller) => {
      const parsed = IngestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation error', details: parsed.error.issues });
        return;
      }
      if (!intelligence.isEnabled()) {
        res.status(503).json({
          error: 'intelligence_disabled',
          message:
            'Conversation ingestion needs a configured LLM. Set LLM_MODEL (plus LLM_API_KEY / LLM_BASE_URL for a local or hosted OpenAI-compatible endpoint).',
        });
        return;
      }

      const { messages, sessionId, agentId, dryRun, wait, resolve, extract } = parsed.data;
      const namespace = scopedNamespace(caller, parsed.data.namespace)
        ?? parsed.data.namespace
        ?? 'default';
      const opts = {
        namespace,
        ...(sessionId ? { sessionId } : {}),
        ...(agentId ? { agentId } : {}),
        ...(resolve !== undefined ? { resolve } : {}),
        ...(extract ? { extract } : {}),
      };

      try {
        if (dryRun) {
          const kinds = extract ?? ['facts'];
          const facts = kinds.includes('facts') ? await intelligence.extractFacts(messages) : [];
          if (!kinds.includes('profile')) {
            res.json({ dryRun: true, facts, count: facts.length });
            return;
          }
          // The profile items that an ingest would store, before the duplicate check.
          const profile = await intelligence.extractProfile(messages);
          res.json({
            dryRun: true,
            facts,
            count: facts.length,
            profile: { items: profile.items, count: profile.items.length, dropped: profile.dropped },
          });
          return;
        }

        if (wait) {
          const result = await intelligence.ingest(messages, opts);
          res.json(summarize(result));
          return;
        }

        const job: IngestJob = {
          id: randomUUID(),
          status: 'pending',
          namespace,
          createdAt: new Date(),
        };
        jobs.set(job.id, job);

        void (async () => {
          job.status = 'processing';
          try {
            job.result = await intelligence.ingest(messages, opts);
            job.status = 'done';
          } catch (e) {
            job.status = 'error';
            job.error = e instanceof Error ? e.message : String(e);
          } finally {
            job.finishedAt = new Date();
          }
        })();

        res.status(202).json({
          jobId: job.id,
          status: job.status,
          statusUrl: `/memories/ingest/${job.id}`,
          note: 'Jobs are processed in-process and not persisted across restarts.',
        });
      } catch {
        res.status(500).json({ error: 'ingest_failed' });
      }
    }),
  );

  router.get(
    '/memories/ingest/:jobId',
    guarded({ scope: 'memories:read' }, async (req, res, caller) => {
      const job = jobs.get(req.params['jobId']!);
      if (!job) {
        res.status(404).json({ error: 'Job not found (jobs expire after 1 hour and do not survive restarts)' });
        return;
      }
      if (!within(caller, [job.namespace])) {
        denyNamespace(res);
        return;
      }
      res.json({
        jobId: job.id,
        status: job.status,
        namespace: job.namespace,
        createdAt: job.createdAt.toISOString(),
        ...(job.finishedAt ? { finishedAt: job.finishedAt.toISOString() } : {}),
        ...(job.result ? { result: summarize(job.result) } : {}),
        ...(job.error ? { error: job.error } : {}),
      });
    }),
  );
}

function summarizeMemory(m: Memory) {
  return {
    id: m.id,
    content: m.content,
    memoryType: m.memoryType,
    salience: m.metadata.salience,
    tags: m.metadata.tags,
  };
}

/** The profile part is in the reply only when the profile extraction was run. */
function summarize(result: IngestResult) {
  const profile = result.profile;
  return {
    facts: result.facts,
    created: result.created.map(summarizeMemory),
    duplicates: result.duplicates,
    resolutions: result.resolutions,
    ...(profile
      ? {
          profile: {
            items: profile.items,
            created: profile.created.map(summarizeMemory),
            duplicates: profile.duplicates,
            dropped: profile.dropped,
          },
        }
      : {}),
    counts: {
      facts: result.facts.length,
      created: result.created.length,
      duplicates: result.duplicates,
      resolutions: result.resolutions.length,
      ...(profile
        ? {
            profile: {
              items: profile.items.length,
              created: profile.created.length,
              duplicates: profile.duplicates,
              dropped: profile.dropped,
            },
          }
        : {}),
    },
  };
}

/** Registered from the memories installer so the path stays under `/memories`. */
export function installChatImportRoutes(router: IRouter, runtime: MemoryRuntime): void {
  const { service } = runtime;

  router.post(
    '/memories/import/chat',
    guarded({ scope: WRITE, namespace: (req) => bodyString(req, 'namespace') }, async (req, res, caller) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const data = typeof body['data'] === 'string' ? body['data'] : '';
      if (!data) {
        res.status(400).json({ error: 'data field (string) is required' });
        return;
      }
      const format = typeof body['format'] === 'string' ? body['format'] : 'auto';
      const namespace = scopedNamespace(caller, typeof body['namespace'] === 'string' ? body['namespace'] : 'imported') ?? 'imported';
      const dryRun = body['dryRun'] === true;

      const result = importChat(data, format as 'auto', namespace);
      if (dryRun) {
        res.json({
          dryRun: true,
          wouldImport: result.imported,
          skipped: result.skipped,
          errors: result.errors,
          preview: result.memories.slice(0, 3),
        });
        return;
      }

      const stored: string[] = [];
      const storeErrors: string[] = [];
      const batchSize = 50;
      for (let i = 0; i < result.memories.length; i += batchSize) {
        const batch = result.memories.slice(i, i + batchSize);
        await Promise.allSettled(
          batch.map(async (input) => {
            try {
              const memory = await service.createMemory({
                ...input,
                namespace,
                source: input.source
                  ? { ...input.source, timestamp: input.source.timestamp ?? new Date() }
                  : undefined,
              });
              stored.push(memory.id.id);
              runtime.events.emit('memory.created', memory);
            } catch (err) {
              storeErrors.push(err instanceof Error ? err.message : String(err));
            }
          }),
        );
      }

      res.json({
        imported: stored.length,
        skipped: result.skipped,
        parseErrors: result.errors,
        storeErrors: storeErrors.slice(0, 10),
        memoryIds: stored,
      });

      const processor = getProcessor();
      if (processor && stored.length > 0) {
        runtime.background(processor.embedByIds(stored.map((id) => ({ id, namespace }))));
      }
    }),
  );
}