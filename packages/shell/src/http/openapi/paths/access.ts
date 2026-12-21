import { z } from 'zod';
import { registry } from '../registry.js';
import { bearer, noAuth, err400, err401, err403, err404, json } from '../common.js';
import {
  TokenRecord,
  CreateTokenRequest,
  CreateTokenResponse,
  SetupExchangeRequest,
} from '../schemas.js';

// ─── Setup ─────────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'post',
  path: '/setup/exchange',
  tags: ['Setup'],
  summary: 'Exchange one-time bootstrap code for a bearer token',
  description:
    'On first run the server prints a one-time bootstrap code to stdout. Exchange it here to obtain an admin token.',
  security: noAuth,
  request: { body: { content: json(SetupExchangeRequest) } },
  responses: {
    200: {
      description: 'Token issued',
      content: json(
        z.object({
          token: z.string(),
          whoami: z.object({
            kind: z.string(),
            name: z.string(),
            scopes: z.array(z.string()),
            server: z.object({ version: z.string(), mode: z.string() }),
          }),
        }),
      ),
    },
    400: err400,
    401: err401,
  },
});

// ─── Auth ──────────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/auth/whoami',
  tags: ['Auth'],
  summary: 'Get current token identity',
  security: bearer,
  responses: {
    200: {
      description: 'Token identity',
      content: json(
        z.object({
          kind: z.string(),
          name: z.string(),
          scopes: z.array(z.string()),
          expiresAt: z.string().nullable(),
          server: z.object({ version: z.string(), mode: z.string() }),
        }),
      ),
    },
    401: err401,
  },
});

// ─── Tokens ────────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/tokens',
  tags: ['Tokens'],
  summary: 'List all tokens',
  security: bearer,
  responses: {
    200: { description: 'Token list', content: json(z.array(TokenRecord)) },
    401: err401,
    403: err403,
  },
});

registry.registerPath({
  method: 'post',
  path: '/tokens',
  tags: ['Tokens'],
  summary: 'Create a new token',
  description:
    'Templates: `admin-full` (all scopes), `admin-readonly`, `agent` (requires agentId), `knowledge-ingest`.',
  security: bearer,
  request: { body: { content: json(CreateTokenRequest) } },
  responses: {
    201: { description: 'Token created', content: json(CreateTokenResponse) },
    400: err400,
    401: err401,
    403: err403,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/tokens/{id}',
  tags: ['Tokens'],
  summary: 'Revoke a token',
  security: bearer,
  request: { params: z.object({ id: z.string() }) },
  responses: {
    204: { description: 'Token revoked' },
    401: err401,
    403: err403,
    404: err404,
  },
});
