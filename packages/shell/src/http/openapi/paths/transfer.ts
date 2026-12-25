import { z } from 'zod';
import { registry } from '../registry.js';
import { bearer, err400, err401, err403, json } from '../common.js';
import { ErrorResponse } from '../schemas.js';

// ─── Export / Import ───────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/memories/export/{namespace}',
  tags: ['Import / Export'],
  summary: 'Export namespace as JSON',
  security: bearer,
  request: { params: z.object({ namespace: z.string() }) },
  responses: {
    200: { description: 'Namespace export (JSON file download)', content: { 'application/json': { schema: z.unknown() } } },
    401: err401,
  },
});

registry.registerPath({
  method: 'get',
  path: '/memories/export/{namespace}/pmf',
  tags: ['Import / Export'],
  summary: 'Export namespace in Portable Memory Format (PMF)',
  security: bearer,
  request: {
    params: z.object({ namespace: z.string() }),
    query: z.object({
      embeddings: z.string().optional().describe('"true" to include embedding vectors'),
      nodeId: z.string().optional(),
      exportedBy: z.string().optional(),
      format: z.string().optional().describe('"binary" for MessagePack instead of JSON'),
      encrypt: z.string().optional().describe('"true" to encrypt with the password in the X-PMF-Password header'),
    }),
  },
  responses: {
    200: { description: 'PMF file download', content: { 'application/vnd.novacortex.pmf+json': { schema: z.unknown() } } },
    400: err400,
    401: err401,
  },
});

registry.registerPath({
  method: 'post',
  path: '/memories/import',
  tags: ['Import / Export'],
  summary: 'Import memories from JSON export',
  description: 'An import whose namespaces do not fit under the namespace limit is refused as a whole with 403.',
  security: bearer,
  request: { body: { content: { 'application/json': { schema: z.unknown() } } } },
  responses: {
    200: { description: 'Import result', content: json(z.unknown()) },
    400: err400,
    401: err401,
    403: err403,
  },
});

registry.registerPath({
  method: 'post',
  path: '/memories/import/pmf',
  tags: ['Import / Export'],
  summary: 'Import from Portable Memory Format (PMF)',
  description:
    'Body: a PMF document, `{ pmf | data, targetNamespace }`, or a binary body (MessagePack, optionally encrypted, '
    + 'password in the X-PMF-Password header). The target namespace is taken from `?namespace=`, then from the body field '
    + '`targetNamespace`, then from the header X-PMF-Target-Namespace. Without any of them the memories land in the '
    + 'namespaces named in the document. An import whose namespaces do not fit under the namespace limit is refused as a whole with 403.',
  security: bearer,
  request: {
    query: z.object({
      namespace: z.string().optional().describe('Target namespace for every imported memory. Given once, not empty.'),
    }),
    body: { content: { 'application/json': { schema: z.unknown() } } },
  },
  responses: {
    200: { description: 'Import result', content: json(z.unknown()) },
    400: err400,
    401: err401,
    403: err403,
  },
});

registry.registerPath({
  method: 'post',
  path: '/memories/import/legacy',
  tags: ['Import / Export'],
  summary: 'Import a PMF export of a v1 instance and keep its records',
  description:
    'For the migration from v1. Body: the PMF document of one namespace as `GET /memories/export/{namespace}/pmf` of the '
    + 'v1 instance returns it. Unlike `POST /memories/import/pmf`, every memory and relation keeps its id, timestamps, '
    + 'version, supersession time and salience. A record that is already stored under its id is left unchanged and counted '
    + 'as `unchanged`, so the call can be repeated. A relation whose other end is not stored yet is counted as `deferred`: '
    + 'import the other namespace and repeat. A memory whose id is stored with other content, or a relation whose id is '
    + 'stored with other ends, another type, strength or direction, is counted as `diverged` and not overwritten. Vectors are not imported; `POST /memories/embeddings/generate` creates them. The document is checked '
    + 'as a whole (counts, Merkle root, checksum, content hashes) and refused with 400 before anything is stored. 409: the '
    + 'content is already stored under other ids. Needs the scope `admin:*` and a token that is not bound to a namespace.',
  security: bearer,
  request: { body: { content: { 'application/json': { schema: z.unknown() } } } },
  responses: {
    200: {
      description: 'Import result',
      content: json(z.object({
        namespaces: z.array(z.string()),
        memories: z.object({ total: z.number(), created: z.number(), unchanged: z.number(), diverged: z.number() }),
        relations: z.object({ total: z.number(), created: z.number(), unchanged: z.number(), deferred: z.number(), diverged: z.number() }),
      })),
    },
    400: err400,
    401: err401,
    403: err403,
    409: { description: 'The content is already stored under other ids', content: { 'application/json': { schema: ErrorResponse } } },
  },
});

registry.registerPath({
  method: 'post',
  path: '/memories/embeddings/generate',
  tags: ['Import / Export'],
  summary: 'Generate embeddings for memories that lack vectors (backfill)',
  security: bearer,
  responses: {
    200: { description: 'Generation started', content: json(z.object({
      status: z.string(),
      startedAt: z.string(),
      message: z.string(),
    })) },
    400: err400,
    401: err401,
    503: { description: 'Service unavailable', content: { 'application/json': { schema: ErrorResponse } } },
  },
});

registry.registerPath({
  method: 'post',
  path: '/memories/deduplicate',
  tags: ['Import / Export'],
  summary: 'Find and remove near-duplicate memories in a namespace',
  security: bearer,
  request: {
    body: {
      content: json(
        z.object({
          namespace: z.string().optional().default('default'),
          threshold: z.number().min(0).max(1).optional().default(0.92),
          dryRun: z.boolean().optional().default(false),
          limit: z.number().int().optional().default(1000),
        }),
      ),
    },
  },
  responses: {
    200: { description: 'Dedup result', content: json(z.unknown()) },
    401: err401,
  },
});
