import { registry } from '../registry.js';
import { bearer, err401, json } from '../common.js';
import { PaginatedMemories, VectorSearchRequest } from '../schemas.js';

// ─── Search ────────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'post',
  path: '/search',
  tags: ['Search'],
  summary: 'Search memories (text query or pre-computed vector)',
  description:
    'Provide `query` (text — embedded server-side, semantic when embeddings are configured) or `vector` (number[]). ' +
    'Temporal controls: by default only CURRENT facts are returned (superseded/invalidated memories are filtered); ' +
    'set `includeInvalidated: true` to include them, or `asOf` (ISO 8601) for a point-in-time view of what was believed at that instant. ' +
    '`recencyWeight` (0..1) blends recency into ranking; `includeRelations` hydrates typed edges (conflict signals).',
  security: bearer,
  request: { body: { content: json(VectorSearchRequest) } },
  responses: {
    200: { description: 'Search results', content: json(PaginatedMemories) },
    401: err401,
  },
});

registry.registerPath({
  method: 'post',
  path: '/memories/search',
  tags: ['Search'],
  summary: 'Vector search on memories',
  security: bearer,
  request: { body: { content: json(VectorSearchRequest) } },
  responses: {
    200: { description: 'Search results', content: json(PaginatedMemories) },
    401: err401,
  },
});
