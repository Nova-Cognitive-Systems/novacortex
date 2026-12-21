import { z } from 'zod';
import { registry } from '../registry.js';
import { bearer, err400, err401, err500, json } from '../common.js';
import { LicenseResponse } from '../schemas.js';

// ─── License ───────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/license',
  tags: ['License'],
  summary: 'Get license status',
  security: bearer,
  responses: {
    200: { description: 'License status', content: json(LicenseResponse) },
    401: err401,
  },
});

registry.registerPath({
  method: 'post',
  path: '/license/activate',
  tags: ['License'],
  summary: 'Activate a license key',
  security: bearer,
  request: { body: { content: json(z.object({ key: z.string() })) } },
  responses: {
    200: { description: 'License activated', content: json(z.unknown()) },
    400: err400,
    401: err401,
    500: err500,
  },
});

registry.registerPath({
  method: 'post',
  path: '/license/validate',
  tags: ['License'],
  summary: 'Validate a license key (without activating)',
  security: bearer,
  request: { body: { content: json(z.object({ key: z.string() })) } },
  responses: {
    200: { description: 'Validation result', content: json(z.unknown()) },
    401: err401,
  },
});
