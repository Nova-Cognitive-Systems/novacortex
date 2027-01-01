/**
 * The 15 MCP tools: name, description, required scope and input schema.
 * There is one strict zod schema per tool. The tool list a client sees and
 * the validation of a call both come from it, so they cannot drift apart.
 *
 * A namespace field has no default here. The handler fills it from the
 * caller: the namespace of the token or of the URL, else the fallback.
 */
import { z } from 'zod';
import { MemoryType, PROFILE_GROUP_MAX, RelationType } from '@novacortex/core';
import { ToolError } from './server.js';

export const READ_SCOPE = 'memories:read';
export const WRITE_SCOPE = 'memories:write';

const namespace = (what: string) => z.string().min(1).optional()
  .describe(`${what}. Default: the namespace of the token or of the URL, else "default"`);

const EntitySchema = z.object({
  name: z.string(),
  type: z.enum(['person', 'organization', 'location', 'concept', 'event']),
  confidence: z.number().min(0).max(1).default(1),
}).strict();

const SignalSchema = z.object({
  keyword: z.string(),
  weight: z.number().min(0).max(1).default(1),
}).strict();

const SourceSchema = z.object({
  type: z.enum(['conversation', 'document', 'api', 'extraction']).optional(),
  sessionId: z.string().optional(),
  documentId: z.string().optional(),
  agentId: z.string().optional(),
}).strict();

const IngestMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'system', 'tool']).describe('Speaker role'),
  content: z.string().describe('Message text'),
  name: z.string().optional().describe('Speaker name'),
  timestamp: z.string().optional().describe('ISO timestamp of the turn'),
}).strict();

/**
 * Upper bound of a search query. A query is embedded and searched as one
 * text, and no real question is near this length. The bound keeps the work
 * per call small whatever a caller sends.
 */
export const MAX_QUERY_CHARS = 4096;
const SESSION_ID_MAX = 128;
const SESSION_AGENT_ID_MAX = 128;
const SESSION_TURN_MAX = 32_768;
const SESSION_SUMMARY_MAX = 4096;
const searchQuery = (what: string) => z.string().max(MAX_QUERY_CHARS).describe(what);

/**
 * Upper bounds of the arrays. Each is well above real use: an embedding
 * model has a few thousand dimensions at most, a memory a handful of tags.
 * A call at every bound stays under the total of `assertArgumentSize`.
 */
const MAX_TAGS = 100;
const MAX_ENTITIES = 100;
const MAX_SIGNALS = 100;
const MAX_EMBEDDING = 8192;
const MAX_MESSAGES = 500;
const tagList = (what: string) => z.array(z.string()).max(MAX_TAGS).optional().describe(what);
const entityList = (what: string) => z.array(EntitySchema).max(MAX_ENTITIES).optional().describe(what);
const vector = (what: string) => z.array(z.number()).max(MAX_EMBEDDING).optional().describe(what);

const memoryId = (what: string) => z.string().min(1).describe(`${what}: the full id, or its last 8 or more characters`);

const schemas = {
  memory_store: z.object({
    content: z.string().min(1).describe('The content to store as a memory'),
    memoryType: z.nativeEnum(MemoryType).describe('Type of memory: episodic, semantic, procedural, or working'),
    namespace: namespace('Namespace to store into'),
    tags: tagList('Tags for categorization'),
    entities: entityList('Entities mentioned in the memory'),
    signals: z.array(SignalSchema).max(MAX_SIGNALS).optional().describe('Keywords with weights for retrieval'),
    source: SourceSchema.optional().describe('Source information'),
    confidence: z.number().min(0).max(1).optional().describe('Confidence score'),
    salience: z.number().min(0).max(10).optional().describe('Importance score (0-10)'),
    decayRate: z.number().positive().optional().describe('Decay setting of the importance, as on the REST route. Default: the default of the store'),
    embedding: vector('Pre-computed embedding vector. Without it the server embeds the content'),
  }).strict(),
  memory_search: z.object({
    query: searchQuery('Search query. The server embeds it and searches by meaning').min(1),
    namespace: z.string().min(1).optional()
      .describe('Namespace to search. Default: the namespace of the token or of the URL. Without one, every namespace is searched'),
    memoryTypes: z.array(z.nativeEnum(MemoryType)).max(Object.values(MemoryType).length).optional().describe('Filter by memory types'),
    tags: tagList('Filter by tags'),
    limit: z.number().int().min(1).max(100).default(10).describe('Max results to return'),
    minSalience: z.number().min(0).max(10).optional().describe('Minimum salience score'),
    embedding: vector('Query embedding. With it the server does not embed the query'),
    scoreThreshold: z.number().min(0).max(1).optional().describe('Minimum similarity score'),
    includeInvalidated: z.boolean().default(false).describe('Also return superseded facts (default: current facts only)'),
    explain: z.boolean().default(false).describe('Attach a trace per result that explains its rank'),
    profile: z.number().int().min(0).max(PROFILE_GROUP_MAX).default(0)
      .describe('Also return up to this many profile memories (statements of the user about themselves, tag `profile`) that fit the query, after the ranked hits and marked with `layer: "profile"`. Needs one namespace. Default 0: off'),
  }).strict(),
  memory_recall: z.object({
    id: memoryId('Memory to recall'),
    namespace: namespace('Namespace of the memory'),
    includeRelations: z.boolean().default(false).describe('Include the relations of the memory'),
  }).strict(),
  memory_relate: z.object({
    fromId: memoryId('Source memory'),
    fromNamespace: namespace('Namespace of the source memory'),
    toId: memoryId('Target memory'),
    toNamespace: namespace('Namespace of the target memory'),
    relationType: z.nativeEnum(RelationType).describe('Type of relation. `supersedes` invalidates the target as the previous version'),
    strength: z.number().min(0).max(1).default(1).describe('Relation strength'),
    bidirectional: z.boolean().default(false).describe('Create the reverse relation too'),
    metadata: z.record(z.string(), z.unknown()).optional().describe('Additional relation metadata'),
  }).strict(),
  memory_forget: z.object({
    id: memoryId('Memory to delete'),
    namespace: namespace('Namespace of the memory'),
  }).strict(),
  memory_export: z.object({
    namespace: namespace('Namespace to export'),
  }).strict(),
  session_start: z.object({
    sessionId: z.string().min(1).max(SESSION_ID_MAX).optional().describe('Custom session id (generated if not provided)'),
    agentId: z.string().max(SESSION_AGENT_ID_MAX).optional().describe('Agent starting the session'),
    namespace: namespace('Namespace for session memories'),
    contextQuery: searchQuery('Initial query to retrieve relevant context').optional(),
    contextLimit: z.number().int().min(1).max(50).default(5).describe('Number of relevant memories to retrieve'),
  }).strict(),
  session_add_turn: z.object({
    sessionId: z.string().min(1).max(SESSION_ID_MAX).describe('Session id'),
    role: z.enum(['user', 'assistant', 'system']).describe('Who said this'),
    content: z.string().max(SESSION_TURN_MAX).describe('The message content'),
    metadata: z.record(z.string(), z.unknown()).optional().describe('Additional turn metadata'),
  }).strict(),
  session_get_context: z.object({
    sessionId: z.string().min(1).max(SESSION_ID_MAX).describe('Session id'),
    query: searchQuery('Query to find relevant context'),
    limit: z.number().int().min(1).max(50).default(10).describe('Max memories to retrieve'),
    includeSessionHistory: z.boolean().default(true).describe('Include recent session turns'),
    historyLimit: z.number().int().min(1).max(100).default(10).describe('Max session turns to include'),
  }).strict(),
  session_end: z.object({
    sessionId: z.string().min(1).max(SESSION_ID_MAX).describe('Session id to end'),
    summary: z.string().max(SESSION_SUMMARY_MAX).optional().describe('Summary of the session'),
    extractMemories: z.boolean().default(true).describe('Extract important memories from the session'),
    archiveNamespace: namespace('Where to archive the session data; default: the session namespace'),
  }).strict(),
  memory_status: z.object({
    namespace: namespace('Namespace to load context for'),
    topN: z.number().int().min(1).max(50).default(15).describe('Number of top-salience memories in the L1 context'),
  }).strict(),
  memory_wakeup: z.object({
    namespace: namespace('Namespace to wake up for'),
    query: searchQuery('Topic query to pre-load relevant L2 context').optional(),
    depth: z.enum(['index', 'full']).default('full').describe(
      "'index' returns one line per memory within about 150 tokens; 'full' returns contents within about 900 tokens",
    ),
  }).strict(),
  memory_ingest: z.object({
    messages: z.array(IngestMessageSchema).min(1).max(MAX_MESSAGES).describe('Conversation turns to distill into memories'),
    namespace: namespace('Namespace to store extracted memories in'),
    sessionId: z.string().optional().describe('Session or conversation id for provenance'),
    agentId: z.string().optional().describe('Agent id for provenance'),
    dryRun: z.boolean().default(false).describe('Extract facts only, without storing'),
    resolve: z.boolean().default(true).describe('Resolve stored facts against their neighbours'),
  }).strict(),
  memory_current: z.object({
    id: memoryId('Memory to resolve to its current version'),
    namespace: namespace('Namespace of the memory'),
  }).strict(),
  memory_update: z.object({
    id: memoryId('Memory to update'),
    namespace: namespace('Namespace of the memory'),
    content: z.string().min(1).optional().describe('New content. The server embeds it again'),
    tags: tagList('Replace tags'),
    entities: entityList('Replace entities'),
    salience: z.number().min(0).max(10).optional().describe('New importance score'),
  }).strict(),
} as const;

export type ToolName = keyof typeof schemas;
export type ToolInput<T extends ToolName> = z.infer<(typeof schemas)[T]>;

export interface ToolSpec {
  name: ToolName;
  description: string;
  scope: typeof READ_SCOPE | typeof WRITE_SCOPE;
  schema: z.ZodObject<z.ZodRawShape>;
}

const spec = (name: ToolName, scope: ToolSpec['scope'], description: string): ToolSpec => ({
  name,
  description,
  scope,
  schema: schemas[name] as unknown as z.ZodObject<z.ZodRawShape>,
});

/** In the order of v1.3.2. */
export const TOOL_SPECS: readonly ToolSpec[] = [
  spec('memory_store', WRITE_SCOPE, 'Store a new memory. Use for facts, events, procedures, or working context. The server embeds the content.'),
  spec('memory_search', READ_SCOPE, 'Search memories by meaning. The answer names the mode that ran: dense, hybrid or lexical.'),
  spec('memory_recall', READ_SCOPE, 'Retrieve one memory by its id or id suffix. Can include its relations.'),
  spec('memory_relate', WRITE_SCOPE, 'Create a relation between two memories: causal, supportive, contradictory and others. `supersedes` marks the target as the previous version.'),
  spec('memory_forget', WRITE_SCOPE, 'Delete a memory. This is permanent: the content is not kept anywhere.'),
  spec('memory_export', READ_SCOPE, 'Export all memories of a namespace in the portable format, for backup or migration.'),
  spec('session_start', WRITE_SCOPE, 'Start a working memory session. Returns relevant context for the initial query.'),
  spec('session_add_turn', WRITE_SCOPE, 'Add a conversation turn to a session. It is stored as working memory.'),
  spec('session_get_context', READ_SCOPE, 'Get relevant context for a query: long-term memories and the session history.'),
  spec('session_end', WRITE_SCOPE, 'End a session, archive what matters, and extract semantic memories.'),
  spec('memory_status', READ_SCOPE, 'CALL THIS FIRST at session start. Returns the top memories of the namespace and the protocol for using this memory. Call it before answering any question about past work, projects, or stored knowledge.'),
  spec('memory_wakeup', READ_SCOPE, 'Load tiered memory context for a topic: top-salience memories plus memories relevant to the query, within a small token budget.'),
  spec('memory_ingest', WRITE_SCOPE, 'Distill conversation messages into discrete memories (fact extraction and conflict resolution). Use it instead of memory_store for raw conversation turns. Needs a configured LLM.'),
  spec('memory_current', READ_SCOPE, 'Resolve a memory to its CURRENT version by walking the supersedes chain. Use it when a recalled fact might be outdated.'),
  spec('memory_update', WRITE_SCOPE, 'Update an existing memory (content, tags, entities, salience). New content is embedded again. When a fact CHANGED, prefer a new memory plus memory_relate(supersedes).'),
];

const BY_NAME = new Map<string, ToolSpec>(TOOL_SPECS.map((tool) => [tool.name, tool]));

export function toolSpec(name: string): ToolSpec | undefined {
  return BY_NAME.get(name);
}

type JsonSchema = Record<string, unknown>;

function described(field: z.ZodTypeAny, schema: JsonSchema): JsonSchema {
  return field.description ? { ...schema, description: field.description } : schema;
}

/** The definition of one check of a field: a bound of a number, or a length bound of an array. */
interface CheckDef {
  check?: string;
  value?: unknown;
  inclusive?: boolean;
  minimum?: number;
  maximum?: number;
}

function checksOf(field: z.ZodTypeAny): CheckDef[] {
  return (field.def.checks ?? []).map((check) => check._zod.def as CheckDef);
}

function numberBounds(field: z.ZodNumber): JsonSchema {
  const bounds: JsonSchema = { type: field.isInt ? 'integer' : 'number' };
  for (const check of checksOf(field)) {
    if (check.check === 'greater_than') bounds[check.inclusive ? 'minimum' : 'exclusiveMinimum'] = check.value;
    if (check.check === 'less_than') bounds[check.inclusive ? 'maximum' : 'exclusiveMaximum'] = check.value;
  }
  return bounds;
}

function arrayBounds(field: z.ZodTypeAny): JsonSchema {
  const bounds: JsonSchema = {};
  for (const check of checksOf(field)) {
    if (check.check === 'min_length') bounds['minItems'] = check.minimum;
    if (check.check === 'max_length') bounds['maxItems'] = check.maximum;
  }
  return bounds;
}

/** JSON Schema of one field. Covers the zod types the tool schemas use. */
function fieldSchema(field: z.ZodTypeAny): JsonSchema {
  if (field instanceof z.ZodOptional) return described(field, fieldSchema(field.unwrap() as z.ZodTypeAny));
  if (field instanceof z.ZodDefault) {
    return described(field, { ...fieldSchema(field.unwrap() as z.ZodTypeAny), default: field.def.defaultValue });
  }
  if (field instanceof z.ZodString) {
    return described(field, {
      type: 'string',
      ...(field.minLength ? { minLength: field.minLength } : {}),
      ...(field.maxLength !== null ? { maxLength: field.maxLength } : {}),
    });
  }
  if (field instanceof z.ZodNumber) return described(field, numberBounds(field));
  if (field instanceof z.ZodBoolean) return described(field, { type: 'boolean' });
  if (field instanceof z.ZodArray) {
    return described(field, {
      type: 'array',
      items: fieldSchema(field.element as z.ZodTypeAny),
      ...arrayBounds(field),
    });
  }
  // Covers `z.enum` and `z.nativeEnum`: both are the same type.
  if (field instanceof z.ZodEnum) return described(field, { type: 'string', enum: [...field.options] });
  if (field instanceof z.ZodRecord) return described(field, { type: 'object', additionalProperties: true });
  if (field instanceof z.ZodObject) return described(field, objectSchema(field as z.ZodObject<z.ZodRawShape>));
  throw new Error('tool schema uses a zod type without a JSON Schema mapping');
}

function objectSchema(schema: z.ZodObject<z.ZodRawShape>): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const [key, field] of Object.entries(schema.shape)) {
    properties[key] = fieldSchema(field as z.ZodTypeAny);
    if (!(field instanceof z.ZodOptional) && !(field instanceof z.ZodDefault)) required.push(key);
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

/**
 * The namespace of a `memory_search`: the given one. With `profile` above 0
 * the search needs one, and a call without it is refused. A profile is the
 * profile of one namespace, and its group has no score by which the pages of
 * several namespaces could be merged.
 */
export function searchNamespace(namespace: string | undefined, profile: number | undefined): string | undefined {
  if (namespace === undefined && (profile ?? 0) > 0) {
    throw new ToolError(
      'invalid_params',
      'Invalid parameters: `profile` needs one namespace, and this call names no `namespace`.',
      'Name the namespace to search in `namespace`, or set `profile` to 0.',
    );
  }
  return namespace;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Built once at load. A schema type without a mapping fails the start, not a call. */
export const TOOL_DEFINITIONS: readonly ToolDefinition[] = TOOL_SPECS.map((tool) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: objectSchema(tool.schema),
}));
