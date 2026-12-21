import { z } from 'zod';
import { registry } from '../registry.js';
import { bearer, err400, err401, err403, err500, json } from '../common.js';
import { ErrorResponse, NamespacesResponse } from '../schemas.js';

// ─── Namespaces ────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/namespaces',
  tags: ['Namespaces'],
  summary: 'List all namespaces',
  security: bearer,
  responses: {
    200: { description: 'Namespaces', content: json(NamespacesResponse) },
    401: err401,
    500: err500,
  },
});

registry.registerPath({
  method: 'post',
  path: '/namespaces',
  tags: ['Namespaces'],
  summary: 'Create a namespace',
  security: bearer,
  request: {
    body: {
      content: json(
        z.object({
          name: z.string().regex(/^[a-zA-Z0-9_-]+$/),
          description: z.string().optional(),
          agentId: z.string().optional(),
        }),
      ),
    },
  },
  responses: {
    201: { description: 'Namespace created', content: json(z.unknown()) },
    400: err400,
    401: err401,
    403: err403,
    409: { description: 'Namespace already exists', content: json(ErrorResponse) },
    500: err500,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/namespaces/{name}',
  tags: ['Namespaces'],
  summary: 'Delete a namespace (deletes all memories in it)',
  security: bearer,
  request: { params: z.object({ name: z.string() }) },
  responses: {
    200: { description: 'Deleted', content: json(z.unknown()) },
    400: err400,
    401: err401,
    500: err500,
  },
});
