import { z } from 'zod';
import { registry } from '../registry.js';
import { bearer, err400, err401, err404, err500, json } from '../common.js';
import { SuccessResponse, BucketRecord } from '../schemas.js';

// ─── Buckets ───────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/buckets',
  tags: ['Buckets'],
  summary: 'List all knowledge buckets',
  security: bearer,
  responses: {
    200: {
      description: 'Buckets',
      content: json(z.object({ buckets: z.array(BucketRecord), count: z.number() })),
    },
    401: err401,
  },
});

registry.registerPath({
  method: 'post',
  path: '/buckets',
  tags: ['Buckets'],
  summary: 'Create a bucket',
  security: bearer,
  request: {
    body: {
      content: json(
        z.object({
          name: z.string(),
          description: z.string().optional(),
          namespace: z.string().optional(),
          agents: z.array(z.string()).optional(),
        }),
      ),
    },
  },
  responses: {
    201: { description: 'Bucket created', content: json(z.object({ success: z.boolean(), bucket: BucketRecord })) },
    400: err400,
    401: err401,
  },
});

registry.registerPath({
  method: 'get',
  path: '/buckets/{id}',
  tags: ['Buckets'],
  summary: 'Get a single bucket',
  security: bearer,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: { description: 'Bucket', content: json(z.object({ bucket: BucketRecord })) },
    401: err401,
    404: err404,
  },
});

registry.registerPath({
  method: 'patch',
  path: '/buckets/{id}',
  tags: ['Buckets'],
  summary: 'Update a bucket',
  security: bearer,
  request: {
    params: z.object({ id: z.string() }),
    body: {
      content: json(
        z.object({
          name: z.string().optional(),
          description: z.string().optional(),
          namespace: z.string().optional(),
          agents: z.array(z.string()).optional(),
        }),
      ),
    },
  },
  responses: {
    200: { description: 'Updated bucket', content: json(z.unknown()) },
    400: err400,
    401: err401,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/buckets/{id}',
  tags: ['Buckets'],
  summary: 'Delete a bucket',
  security: bearer,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: { description: 'Deleted', content: json(SuccessResponse) },
    401: err401,
    404: err404,
  },
});

registry.registerPath({
  method: 'post',
  path: '/buckets/{id}/agents',
  tags: ['Buckets'],
  summary: 'Add an agent to a bucket',
  security: bearer,
  request: {
    params: z.object({ id: z.string() }),
    body: { content: json(z.object({ agentId: z.string() })) },
  },
  responses: {
    200: { description: 'Updated bucket', content: json(z.unknown()) },
    400: err400,
    401: err401,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/buckets/{id}/agents/{agentId}',
  tags: ['Buckets'],
  summary: 'Remove an agent from a bucket',
  security: bearer,
  request: { params: z.object({ id: z.string(), agentId: z.string() }) },
  responses: {
    200: { description: 'Updated bucket', content: json(z.unknown()) },
    400: err400,
    401: err401,
  },
});

registry.registerPath({
  method: 'post',
  path: '/buckets/{id}/upload',
  tags: ['Buckets'],
  summary: 'Upload a document to a bucket',
  description: 'Multipart/form-data. Fields: file, createMemories.',
  security: bearer,
  request: {
    params: z.object({ id: z.string() }),
    body: {
      content: {
        'multipart/form-data': {
          schema: z.object({
            file: z.string(),
            createMemories: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: { description: 'Upload result', content: json(z.unknown()) },
    400: err400,
    401: err401,
    404: err404,
    500: err500,
  },
});

registry.registerPath({
  method: 'get',
  path: '/buckets/{id}/history',
  tags: ['Buckets'],
  summary: 'Get bucket upload history',
  security: bearer,
  request: {
    params: z.object({ id: z.string() }),
    query: z.object({ limit: z.coerce.number().int().optional() }),
  },
  responses: {
    200: { description: 'Upload history', content: json(z.unknown()) },
    401: err401,
    404: err404,
  },
});

registry.registerPath({
  method: 'get',
  path: '/buckets/{id}/documents',
  tags: ['Buckets'],
  summary: 'Get documents in a bucket',
  security: bearer,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: { description: 'Documents', content: json(z.unknown()) },
    401: err401,
    404: err404,
  },
});
