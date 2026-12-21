import { z } from 'zod';
import { registry } from '../registry.js';
import { bearer, err400, err401, err404, json } from '../common.js';
import {
  CreateMemoryRequest,
  UpdateMemoryRequest,
  MemoryRecord,
  PaginatedMemories,
  CreateRelationRequest,
} from '../schemas.js';

// ─── Memories ──────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'post',
  path: '/memories',
  tags: ['Memories'],
  summary: 'Create a memory',
  security: bearer,
  request: { body: { content: json(CreateMemoryRequest) } },
  responses: {
    201: { description: 'Memory created', content: json(MemoryRecord) },
    400: err400,
    401: err401,
  },
});

registry.registerPath({
  method: 'get',
  path: '/memories',
  tags: ['Memories'],
  summary: 'Search / list memories',
  security: bearer,
  request: {
    query: z.object({
      namespace: z.string().optional(),
      memoryTypes: z.string().optional().describe('Comma-separated or repeated: episodic,semantic,…'),
      tags: z.string().optional().describe('Comma-separated or repeated'),
      limit: z.coerce.number().int().max(100).optional(),
      offset: z.coerce.number().int().optional(),
      minSalience: z.coerce.number().optional(),
      includeRelations: z.coerce.boolean().optional(),
    }),
  },
  responses: {
    200: { description: 'Memory list', content: json(PaginatedMemories) },
    401: err401,
  },
});

registry.registerPath({
  method: 'get',
  path: '/memories/{namespace}/{id}',
  tags: ['Memories'],
  summary: 'Get a single memory',
  security: bearer,
  request: {
    params: z.object({ namespace: z.string(), id: z.string() }),
    query: z.object({ includeRelations: z.coerce.boolean().optional() }),
  },
  responses: {
    200: { description: 'Memory', content: json(MemoryRecord) },
    401: err401,
    404: err404,
  },
});

registry.registerPath({
  method: 'patch',
  path: '/memories/{namespace}/{id}',
  tags: ['Memories'],
  summary: 'Update a memory',
  security: bearer,
  request: {
    params: z.object({ namespace: z.string(), id: z.string() }),
    body: { content: json(UpdateMemoryRequest) },
  },
  responses: {
    200: { description: 'Updated memory', content: json(MemoryRecord) },
    400: err400,
    401: err401,
    404: err404,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/memories/{namespace}/{id}',
  tags: ['Memories'],
  summary: 'Delete a memory',
  security: bearer,
  request: { params: z.object({ namespace: z.string(), id: z.string() }) },
  responses: {
    204: { description: 'Deleted' },
    401: err401,
    404: err404,
  },
});

registry.registerPath({
  method: 'get',
  path: '/memories/{namespace}/{id}/current',
  tags: ['Memories'],
  summary: 'Resolve a memory to its current version (walk the supersedes chain)',
  description:
    'Append-only resolution never deletes: superseded facts stay stored with invalidatedAt. ' +
    'This endpoint follows incoming supersedes edges to the newest version of the fact and returns the chain walked. Deterministic, no LLM.',
  security: bearer,
  request: { params: z.object({ namespace: z.string(), id: z.string() }) },
  responses: {
    200: {
      description: 'Current version + chain',
      content: json(
        z.object({
          current: z.unknown(),
          superseded: z.boolean(),
          hops: z.number(),
          chain: z.array(z.unknown()),
        }),
      ),
    },
    401: err401,
    404: err404,
  },
});

registry.registerPath({
  method: 'get',
  path: '/memories/{namespace}/{id}/similar',
  tags: ['Memories'],
  summary: 'Find similar memories',
  security: bearer,
  request: {
    params: z.object({ namespace: z.string(), id: z.string() }),
    query: z.object({
      limit: z.coerce.number().int().optional(),
      targetNamespace: z.string().optional(),
    }),
  },
  responses: {
    200: { description: 'Similar memories', content: json(PaginatedMemories) },
    401: err401,
  },
});

registry.registerPath({
  method: 'get',
  path: '/memories/{namespace}/{id}/relations',
  tags: ['Memories'],
  summary: 'Get memory relations',
  security: bearer,
  request: { params: z.object({ namespace: z.string(), id: z.string() }) },
  responses: {
    200: {
      description: 'Relations',
      content: json(z.object({ data: z.array(z.unknown()), count: z.number() })),
    },
    401: err401,
  },
});

registry.registerPath({
  method: 'post',
  path: '/memories/relations',
  tags: ['Memories'],
  summary: 'Create a relation between two memories',
  security: bearer,
  request: { body: { content: json(CreateRelationRequest) } },
  responses: {
    201: { description: 'Relation created', content: json(z.unknown()) },
    400: err400,
    401: err401,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/memories/relations/{id}',
  tags: ['Memories'],
  summary: 'Delete a relation',
  security: bearer,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    204: { description: 'Deleted' },
    401: err401,
    404: err404,
  },
});
