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
      notes: z.boolean().optional().describe('`false` asks for the answer only: one model call, no note check, no second look.'),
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
      grounded: z
        .boolean()
        .describe('At least one note is valid. True also for a refusal that stands after the second look and has a valid note; read it together with abstained.'),
      notes: z.array(
        z.object({
          label: z.string(),
          memoryId: z.string().optional(),
          date: z.string().optional(),
          quote: z.string(),
          furtherLabels: z.array(z.string()).optional(),
          value: z.string().optional(),
        }),
      ),
      notesDropped: z.number().int(),
      computation: z.string().optional(),
      secondLook: z.boolean().describe('The first call refused and a second call checked the refusal.'),
      missing: z.string().optional(),
      mode: z.enum(['hybrid', 'semantic', 'text']),
      context: z.object({ entries: z.number().int(), characters: z.number().int(), entriesLeftOut: z.number().int() }),
      secondLookContext: z
        .object({ entries: z.number().int(), characters: z.number().int(), entriesLeftOut: z.number().int() })
        .optional()
        .describe('The context of the second look: the entries of the first call and the entries of a wider search. Set when a second look ran.'),
      secondLookIncomplete: z
        .boolean()
        .optional()
        .describe(
          '`true` when the second look gave no complete reply: no reply, a reply without an `ANSWER:` line, or a reply that was cut off at its output limit. The refusal of the first call is then the result.',
        ),
      usage: z.object({ calls: z.number().int(), inputTokens: z.number().int(), outputTokens: z.number().int() }),
      protocol: z.object({ version: z.string(), hash: z.string() }),
      results: z.array(z.unknown()).optional(),
      secondLookResults: z.array(z.unknown()).optional().describe('With `includeResults`, the search results of the context of the second look.'),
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
    'checks every note against its memory, and lets a refusal stand only when a second call refuses as well: ' +
    'the second call reads the whole context of the first and the entries of a wider search of the same namespace. ' +
    'At most two model calls are made per answer. Needs `memories:read`.',
  security: bearer,
  request: { body: { content: json(AnswerRequest) } },
  responses: {
    200: { description: 'The answer with its notes', content: json(AnswerResponse) },
    400: err400,
    401: err401,
    403: err403,
    502: { description: 'The model endpoint gave no reply (`answer_failed`)', content: json(ErrorResponse) },
    503: { description: 'No model is configured (`intelligence_disabled`)', content: json(ErrorResponse) },
  },
});
