import { z } from 'zod';
import { registry } from '../registry.js';
import { bearer, err400, err401, err403, err404, json } from '../common.js';

// ─── Federation ────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/federation/status',
  tags: ['Federation'],
  summary: 'Check federation status',
  description: 'Federation is a Pro+ feature that enables cross-namespace reads.',
  security: bearer,
  responses: { 200: { description: 'Federation status', content: json(z.unknown()) }, 401: err401 },
});

registry.registerPath({
  method: 'get',
  path: '/federation',
  tags: ['Federation'],
  summary: 'List all federation configs',
  security: bearer,
  responses: {
    200: { description: 'Federation configs', content: json(z.unknown()) },
    401: err401,
    403: err403,
  },
});

registry.registerPath({
  method: 'post',
  path: '/federation',
  tags: ['Federation'],
  summary: 'Set federation config for an agent',
  security: bearer,
  request: {
    body: {
      content: json(
        z.object({
          agentId: z.string(),
          primaryNamespace: z.string(),
          readableNamespaces: z.array(z.string()).optional(),
        }),
      ),
    },
  },
  responses: {
    200: { description: 'Config saved', content: json(z.unknown()) },
    400: err400,
    401: err401,
    403: err403,
  },
});

registry.registerPath({
  method: 'get',
  path: '/federation/{agentId}',
  tags: ['Federation'],
  summary: 'Get federation config for a specific agent',
  security: bearer,
  request: { params: z.object({ agentId: z.string() }) },
  responses: {
    200: { description: 'Config', content: json(z.unknown()) },
    401: err401,
    404: err404,
  },
});

registry.registerPath({
  method: 'put',
  path: '/federation/{agentId}',
  tags: ['Federation'],
  summary: 'Update federation config for an agent',
  security: bearer,
  request: {
    params: z.object({ agentId: z.string() }),
    body: {
      content: json(
        z.object({
          primaryNamespace: z.string().optional(),
          readableNamespaces: z.array(z.string()).optional(),
        }),
      ),
    },
  },
  responses: {
    200: { description: 'Updated', content: json(z.unknown()) },
    400: err400,
    401: err401,
    403: err403,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/federation/{agentId}',
  tags: ['Federation'],
  summary: 'Delete federation config for an agent',
  security: bearer,
  request: { params: z.object({ agentId: z.string() }) },
  responses: {
    200: { description: 'Removed', content: json(z.unknown()) },
    401: err401,
    404: err404,
  },
});

registry.registerPath({
  method: 'get',
  path: '/federation/{agentId}/namespaces',
  tags: ['Federation'],
  summary: 'Get readable namespaces for an agent',
  security: bearer,
  request: {
    params: z.object({ agentId: z.string() }),
    query: z.object({ fallback: z.string().optional() }),
  },
  responses: {
    200: { description: 'Readable namespaces', content: json(z.unknown()) },
    401: err401,
  },
});
