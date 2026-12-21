import { z } from 'zod';
import { registry } from '../registry.js';
import { bearer, err401, err403, err500, json } from '../common.js';

// ─── Admin ─────────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'post',
  path: '/admin/migrate',
  tags: ['Admin'],
  summary: 'Migrate legacy API keys to tokens',
  description: 'One-time migration from the old /api-keys system to /tokens. Rate limited to 3/min.',
  security: bearer,
  responses: {
    200: { description: 'Migration result', content: json(z.unknown()) },
    401: err401,
    403: err403,
    500: err500,
  },
});
