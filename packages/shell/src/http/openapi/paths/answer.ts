import { z } from 'zod';
import { registry } from '../registry.js';
import { bearer, err400, err401, err403, json } from '../common.js';
import { ErrorResponse } from '../schemas.js';

// ─── Answer ────────────────────────────────────────────────────────────────────

const AnswerRequest = registry.register(
  'AnswerRequest',
  z
    .object({
      question: z.string().min(1).max(2000),
      namespace: z.string().optional().describe('Ignored for a token that is bound to a namespace. Default: `default`.'),
      search: z
        .object({
          limit: z.number().int().min(1).max(50).optional(),
          expandTurns: z.number().int().min(0).max(3).optional(),
          expandRelations: z.number().int().min(0).max(3).optional(),
          rerank: z.boolean().optional(),
          rerankPool: z.number().int().positive().max(100).optional(),
          memoryTypes: z.array(z.string()).optional(),
          tags: z.array(z.string()).optional(),
          minSalience: z.number().min(0).max(10).optional(),
          asOf: z.string().optional().describe('ISO 8601'),
          includeInvalidated: z.boolean().optional(),
          resolveToCurrent: z.boolean().optional(),
          recencyWeight: z.number().min(0).max(1).optional(),
          graphBoost: z.boolean().optional(),
          parseTemporal: z.boolean().optional(),
        })
        .optional()
        .describe('Options of the text search. Default: `limit` 10, `expandTurns` 2.'),
      decompose: z
        .enum(['off', 'auto', 'always'])
        .optional()
        .describe(
          'Search with sub-queries beside the question. `off` (default): never. `auto`: the model is asked for a plan when the question holds a counting cue. `always`: the model is asked for a plan for every question.',
        ),
      maxContextChars: z.number().int().positive().optional().describe('Cap of the context, clamped to 2,000 to 200,000. Default 60,000.'),
      includeResults: z.boolean().optional().describe('Return the search results that the context was built from.'),
      now: z.string().optional().describe('The current date that the model is told, ISO 8601. Default: the time of the call.'),
    })
    .openapi('AnswerRequest'),
);

const AnswerResponse = registry.register(
  'AnswerResponse',
  z
    .object({
      answer: z.string(),
      abstained: z.boolean().describe('The answer is the refusal sentence.'),
      notes: z
        .array(
          z.object({
            label: z.string(),
            memoryId: z.string().optional(),
            date: z.string().optional(),
            quote: z.string(),
            furtherLabels: z.array(z.string()).optional(),
            value: z.string().optional().describe('The item or the value of an occurrence, for a line of an enumeration.'),
          }),
        )
        .describe('The notes that passed the check. For a question that counts or computes: one note per occurrence.'),
      notesDropped: z.number().int(),
      computation: z.string().optional().describe('The text of the `COMPUTE:` line of the reply, as the model wrote it. The server computes nothing.'),
      mode: z.enum(['hybrid', 'semantic', 'text']),
      context: z.object({ entries: z.number().int(), characters: z.number().int(), entriesLeftOut: z.number().int() }),
      decomposition: z
        .object({ planCalled: z.boolean(), needed: z.boolean(), queries: z.array(z.string()) })
        .describe('Whether the plan call was made, whether it asked for sub-queries, and the sub-queries of the search.'),
      usage: z.object({ calls: z.number().int(), inputTokens: z.number().int(), outputTokens: z.number().int() }),
      protocol: z.object({ version: z.string(), hash: z.string() }),
      results: z.array(z.unknown()).optional().describe('With `includeResults`, the search results of the context.'),
    })
    .openapi('AnswerResponse'),
);

registry.registerPath({
  method: 'post',
  path: '/answer',
  tags: ['Answer'],
  summary: 'Answer a question from the memories of one namespace',
  description:
    'The question and the content of the returned memories are sent to the configured model endpoint ' +
    '(`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`); without a model the route answers 503. ' +
    'The server searches one namespace (the one of a bound token, else the named one, else `default`), asks the model for quoted notes and an answer, ' +
    'and checks every note against its memory. For a question that counts or computes the notes are an enumeration, one note per occurrence with its value, ' +
    'and `computation` holds the calculation the model wrote. With `decompose` the model is first asked for up to four sub-queries, from the question alone, ' +
    'and the search runs over the question and the sub-queries. At most two model calls are made per answer. Needs `memories:read`.',
  security: bearer,
  request: { body: { content: json(AnswerRequest) } },
  responses: {
    200: { description: 'The answer with its notes', content: json(AnswerResponse) },
    400: err400,
    401: err401,
    403: err403,
    502: {
      description: 'The model endpoint gave no reply, or a reply that was cut off before its answer (`answer_failed`)',
      content: json(ErrorResponse),
    },
    503: { description: 'No model is configured (`intelligence_disabled`)', content: json(ErrorResponse) },
  },
});
