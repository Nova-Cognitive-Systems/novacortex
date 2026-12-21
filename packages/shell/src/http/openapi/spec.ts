import { OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { registry } from './registry.js';
import './paths.js';

export type OpenApiDocument = ReturnType<OpenApiGeneratorV31['generateDocument']>;

const FORBIDDEN = {
  description: 'Forbidden: the token lacks the scope, or is bound to another namespace',
  content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
};

/** Every protected operation can answer 403. The path files only name it where the route adds a reason of its own. */
function documentForbidden(document: OpenApiDocument): void {
  for (const item of Object.values(document.paths ?? {})) {
    for (const operation of Object.values(item ?? {})) {
      if (!operation || typeof operation !== 'object' || !('responses' in operation)) continue;
      const secured = Array.isArray(operation.security) && operation.security.length > 0;
      const responses = operation.responses as Record<string, unknown> | undefined;
      if (secured && responses && !('403' in responses)) responses['403'] = FORBIDDEN;
    }
  }
}

const cache = new Map<string, OpenApiDocument>();

/** The document of the routes this server serves. Paths are relative to the REST prefix. */
export function generateOpenApiSpec(restPrefix: string): OpenApiDocument {
  const cached = cache.get(restPrefix);
  if (cached) return cached;
  const generator = new OpenApiGeneratorV31(registry.definitions);
  const document = generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'NovaCortex API',
      version: '2.0.0',
      description:
        'NovaCortex memory API. Provides persistent memory storage, vector search, import and export, '
        + 'namespaces and knowledge buckets.\n\n'
        + '**Authentication**: All protected endpoints require a Bearer token in the `Authorization` header.\n'
        + 'Obtain a token via `POST /setup/exchange` (initial setup) or `POST /tokens` (after setup).',
    },
    servers: [{ url: restPrefix, description: 'This server' }],
    tags: [
      { name: 'Health', description: 'Service health' },
      { name: 'Setup', description: 'Initial server setup and bootstrap code exchange' },
      { name: 'Auth', description: 'Token identity' },
      { name: 'Tokens', description: 'Token lifecycle management' },
      { name: 'Memories', description: 'CRUD operations on memory records' },
      { name: 'Search', description: 'Text and vector search' },
      { name: 'Import / Export', description: 'Bulk import and export of memories' },
      { name: 'Namespaces', description: 'Namespace management' },
      { name: 'License', description: 'License activation and tier management' },
      { name: 'Federation', description: 'Cross-namespace read rules for agents' },
      { name: 'Buckets', description: 'Shared knowledge buckets for agent groups' },
      { name: 'Admin', description: 'Administrative operations' },
      { name: 'Stats', description: 'Aggregate statistics' },
    ],
  });
  documentForbidden(document);
  cache.set(restPrefix, document);
  return document;
}
