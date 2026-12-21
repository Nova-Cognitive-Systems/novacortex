import { registry } from '../registry.js';
import { bearer, noAuth, err401, err500, json } from '../common.js';
import { HealthResponse, StatsResponse } from '../schemas.js';

// ─── Health ────────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/health',
  tags: ['Health'],
  summary: 'API health check',
  description:
    'Without a token the answer is only the status. A token with `memories:read` adds the memory count: '
    + 'of its namespace when the token is bound to one, of the whole store otherwise. Also served at the root as `/health`.',
  security: noAuth,
  responses: {
    200: { description: 'Healthy', content: json(HealthResponse) },
    503: { description: 'Unavailable', content: json(HealthResponse) },
  },
});

// ─── Stats ─────────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/stats',
  tags: ['Stats'],
  summary: 'Memory stats',
  description: 'Returns aggregate counts by namespace and type. A token bound to a namespace gets the counts of that namespace.',
  security: bearer,
  responses: {
    200: { description: 'Stats', content: json(StatsResponse) },
    401: err401,
    500: err500,
  },
});
