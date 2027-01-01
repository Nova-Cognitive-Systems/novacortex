/**
 * POST /answer: an answer to a question from the memories of one namespace.
 *
 * The question and the content of the returned memories are sent to the
 * configured model endpoint (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL). Without a
 * model the route answers 503. It needs memories:read and searches exactly one
 * namespace: the one of a bound token, else the named one, else `default`.
 *
 * With `decompose` the model is first asked for sub-queries, from the
 * question alone, and the search runs over the question and the sub-queries
 * in that one namespace. The route logs no question text, no sub-query and no
 * memory content.
 */
import type { IRouter } from 'express';
import { z } from 'zod';
import { AnswerError, DECOMPOSE_MODES, MemoryType, type AnswerService, type SearchResult } from '@novacortex/core';
import { guarded, within, type Caller } from '../middleware/access.js';
import { visibleMemory } from './memories.js';

const READ = 'memories:read';
const DEFAULT_NAMESPACE = 'default';
const ISO_8601 = /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})?)?$/;

const isoTime = z.string().max(64).refine((value) => ISO_8601.test(value) && !Number.isNaN(Date.parse(value)));

const AnswerSearchSchema = z.strictObject({
  limit: z.number().int().min(1).max(50).optional(),
  expandTurns: z.number().int().min(0).max(3).optional(),
  expandRelations: z.number().int().min(0).max(3).optional(),
  rerank: z.boolean().optional(),
  rerankPool: z.number().int().positive().max(100).optional(),
  memoryTypes: z.array(z.nativeEnum(MemoryType)).max(20).optional(),
  tags: z.array(z.string().max(200)).max(50).optional(),
  minSalience: z.number().min(0).max(10).optional(),
  asOf: isoTime.optional(),
  includeInvalidated: z.boolean().optional(),
  resolveToCurrent: z.boolean().optional(),
  recencyWeight: z.number().min(0).max(1).optional(),
  graphBoost: z.boolean().optional(),
  parseTemporal: z.boolean().optional(),
});

export const AnswerSchema = z.strictObject({
  question: z.string().min(1).max(2000),
  namespace: z.string().min(1).max(200).optional(),
  search: AnswerSearchSchema.optional(),
  decompose: z.enum(DECOMPOSE_MODES).optional(),
  maxContextChars: z.number().int().positive().optional(),
  includeResults: z.boolean().optional(),
  now: isoTime.optional(),
});

/** The visibility filter of the search route: a bound token gets only its own namespace back. */
function visible(caller: Caller, results: SearchResult[]): SearchResult[] {
  return results
    .filter((result) => within(caller, [result.memory.id.namespace]))
    .map((result) => ({ ...result, memory: visibleMemory(caller, result.memory) }));
}

export function installAnswerRoutes(router: IRouter, answers: AnswerService): void {
  router.post(
    '/answer',
    // No namespace is read for the guard: a bound token answers from its own
    // namespace whatever the body names, and the route never searches another.
    guarded({ scope: READ }, async (req, res, caller) => {
      const parsed = AnswerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation error', details: parsed.error.issues });
        return;
      }
      if (!answers.isEnabled()) {
        res.status(503).json({
          error: 'intelligence_disabled',
          message:
            'Answers need a configured LLM. Set LLM_MODEL (plus LLM_API_KEY / LLM_BASE_URL for a local or hosted OpenAI-compatible endpoint).',
        });
        return;
      }

      const { question, search, decompose, maxContextChars, includeResults, now } = parsed.data;
      const namespace = caller.namespaceClaim ?? parsed.data.namespace ?? DEFAULT_NAMESPACE;
      const { asOf, ...searchRest } = search ?? {};
      try {
        const result = await answers.answer(question, {
          namespace,
          search: { ...searchRest, ...(asOf !== undefined ? { asOf: new Date(asOf) } : {}) },
          ...(decompose !== undefined ? { decompose } : {}),
          ...(maxContextChars !== undefined ? { maxContextChars } : {}),
          ...(includeResults !== undefined ? { includeResults } : {}),
          ...(now !== undefined ? { now } : {}),
        });
        res.json({
          ...result,
          ...(result.results ? { results: visible(caller, result.results) } : {}),
        });
      } catch (error) {
        if (error instanceof AnswerError) {
          if (error.code === 'model_not_configured') {
            res.status(503).json({ error: 'intelligence_disabled', message: 'Answers need a configured LLM.' });
            return;
          }
          res.status(502).json({
            error: 'answer_failed',
            message:
              error.code === 'incomplete_reply'
                ? 'The reply of the model endpoint was cut off before its answer.'
                : 'The model endpoint gave no reply.',
          });
          return;
        }
        throw error;
      }
    }),
  );
}
