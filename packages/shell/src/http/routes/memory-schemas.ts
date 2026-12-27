/** Request schemas of the memory routes. Unchanged from v1.3.2. */
import { z } from 'zod';
import { MemoryType, RelationType } from '@novacortex/core';

const EntitySchema = z.object({
  name: z.string(),
  type: z.enum(['person', 'organization', 'location', 'concept', 'event']),
  confidence: z.number().min(0).max(1),
});

const SignalSchema = z.object({
  keyword: z.string(),
  weight: z.number(),
  extractedAt: z.string().transform((s) => new Date(s)),
});

const SourceSchema = z.object({
  type: z.enum(['conversation', 'document', 'api', 'extraction']).optional(),
  sessionId: z.string().optional(),
  documentId: z.string().optional(),
  agentId: z.string().optional(),
  timestamp: z.string().transform((s) => new Date(s)).optional(),
});

export const CreateMemorySchema = z.object({
  content: z.string().min(1),
  memoryType: z.nativeEnum(MemoryType),
  namespace: z.string().optional(),
  tags: z.array(z.string()).optional(),
  entities: z.array(EntitySchema).optional(),
  signals: z.array(SignalSchema).optional(),
  source: SourceSchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
  salience: z.number().min(0).max(10).optional(),
  decayRate: z.number().positive().optional(),
  embedding: z.array(z.number()).optional(),
});

export const UpdateMemorySchema = z.object({
  content: z.string().min(1).optional(),
  tags: z.array(z.string()).optional(),
  entities: z.array(EntitySchema).optional(),
  signals: z.array(SignalSchema).optional(),
  salience: z.number().min(0).max(10).optional(),
  // Append-only supersession marker (ISO datetime to set, null to clear) —
  // lets importers preserve bi-temporal history from other systems.
  invalidatedAt: z.coerce.date().nullable().optional(),
});

// Coerce single string or array to array (Express sends single query param as string)
const coerceArray = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((val) => (typeof val === 'string' ? [val] : val), z.array(schema).optional());

export const SearchQuerySchema = z.object({
  namespace: z.string().optional(),
  memoryTypes: coerceArray(z.nativeEnum(MemoryType)),
  tags: coerceArray(z.string()),
  // Substring filter on content (applied by the storage adapter).
  query: z.string().optional(),
  // Clamp to a sane maximum instead of rejecting large values.
  limit: z.coerce.number().int().positive().transform((n) => Math.min(n, 1000)).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  minSalience: z.coerce.number().min(0).max(10).optional(),
  // Explicit string check: z.coerce.boolean() treats ANY non-empty string
  // (incl. "false"/"0") as true, so ?includeRelations=false would force it on.
  includeRelations: z.string().optional().transform((v) => v === 'true'),
  // Temporal read-path controls: surface superseded facts / point-in-time view.
  includeInvalidated: z.string().optional().transform((v) => v === 'true'),
  asOf: z.coerce.date().optional(),
});

export const VectorSearchSchema = z.object({
  vector: z.array(z.number()),
  namespace: z.string().optional(),
  memoryTypes: z.array(z.nativeEnum(MemoryType)).optional(),
  tags: z.array(z.string()).optional(),
  limit: z.number().int().positive().max(100).optional(),
  offset: z.number().int().min(0).optional(),
  minSalience: z.number().min(0).max(10).optional(),
  scoreThreshold: z.number().min(0).max(1).optional(),
  includeInvalidated: z.boolean().optional(),
  asOf: z.coerce.date().optional(),
  rerank: z.boolean().optional(),
  graphBoost: z.boolean().optional(),
  explain: z.boolean().optional(),
});

export const CreateRelationSchema = z.object({
  fromMemoryId: z.string().min(1),
  fromNamespace: z.string().min(1),
  toMemoryId: z.string().min(1),
  toNamespace: z.string().min(1),
  relationType: z.nativeEnum(RelationType),
  strength: z.number().min(0).max(1).optional(),
  bidirectional: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
