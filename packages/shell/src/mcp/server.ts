/**
 * The MCP server of one request, and what every tool shares: the caller, the
 * result form and the error form `{code, message, hint}`.
 *
 * A server object is built per request and bound to the caller the auth
 * chain accepted. It holds no state between requests.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { ZodError, type ZodIssue } from 'zod';
import { logger } from '../lib/logger.js';
import { tokenService, type TokenRecord } from '../services/token-service.js';
import type { ToolDefinition } from './schemas.js';

export const SERVER_INFO = { name: 'novacortex', version: '2.0.0' };

/** Who calls a tool. Built by a transport from the decision of the auth chain. */
export interface ToolCaller {
  tokenId: string;
  scopes: readonly string[];
  /**
   * The one namespace the caller may use: the claim of the token, else the
   * namespace of the URL. Undefined for an unbound token on `/mcp`.
   */
  namespace?: string;
}

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

/** What a transport needs from the tool handler. */
export interface ToolRunner {
  getToolDefinitions(): ToolDefinition[];
  handleToolFor(caller: ToolCaller, name: string, args: unknown): Promise<ToolResult>;
}

export interface ToolErrorBody {
  code: string;
  message: string;
  hint: string;
}

/** An error a tool answers with. The message never repeats a value of the call. */
export class ToolError extends Error {
  constructor(readonly code: string, message: string, readonly hint: string) {
    super(message);
    this.name = 'ToolError';
  }
}

/** The same rule as the REST routes: a literal scope, or admin:* for everything but agent scopes. */
export function hasScope(caller: ToolCaller, scope: string): boolean {
  return tokenService.hasScope({ scopes: [...caller.scopes] } as TokenRecord, scope);
}

export function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function failure(body: ToolErrorBody): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(body) }], isError: true };
}

/**
 * Bounds on the shape of tool arguments. They are checked on the raw
 * arguments, before a schema runs: a schema visits every array item and
 * reports every wrong one, so its work and its error grow with what a caller
 * sends. A call at every bound of the tool schemas stays under these.
 */
export const MAX_ARGUMENT_VALUES = 10_000;
export const MAX_ARGUMENT_DEPTH = 32;
/** How many problems an error names. The rest is counted. */
const MAX_PROBLEMS_NAMED = 10;
const MAX_NAME_CHARS = 64;

/** A field name for a message. An unknown field is named by the caller, so a long name is cut. */
function shown(name: string): string {
  return name.length > MAX_NAME_CHARS ? `${name.slice(0, MAX_NAME_CHARS)}...` : name;
}

function oversized(field: string, problem: string): ToolError {
  return new ToolError(
    'invalid_params',
    `Invalid parameters: ${field ? `\`${shown(field)}\`` : 'the call'} ${problem}`,
    `A call takes at most ${MAX_ARGUMENT_VALUES} array items and object fields in total, nested at most ${MAX_ARGUMENT_DEPTH} levels deep. Send less per call.`,
  );
}

/**
 * Refuses arguments that hold too many values or are nested too deep. It
 * counts array items and object fields and stops at the bound, so its work
 * does not grow with the size of what was sent. It walks with a list, not
 * with recursion, so deep nesting cannot exhaust the call stack.
 */
export function assertArgumentSize(args: unknown): void {
  if (typeof args !== 'object' || args === null) return;
  let values = 0;
  const open: Array<{ value: object; depth: number; field: string }> = [{ value: args, depth: 0, field: '' }];
  const enter = (item: unknown, depth: number, field: string): void => {
    if (typeof item !== 'object' || item === null) return;
    if (depth > MAX_ARGUMENT_DEPTH) throw oversized(field, 'is nested too deep');
    open.push({ value: item, depth, field });
  };
  while (open.length > 0) {
    const { value, depth, field } = open.pop()!;
    if (Array.isArray(value)) {
      // The length is known without a visit: a huge array ends here.
      values += value.length;
      if (values > MAX_ARGUMENT_VALUES) throw oversized(field, 'holds too many values');
      for (const item of value) enter(item, depth + 1, field);
    } else {
      for (const key in value) {
        // Below the top level the field of the tool is named, not the nested key.
        const top = field || key;
        values += 1;
        if (values > MAX_ARGUMENT_VALUES) throw oversized(top, 'holds too many values');
        enter((value as Record<string, unknown>)[key], depth + 1, top);
      }
    }
  }
}

/** Type names as a JSON client knows them. */
const TYPE_NAMES: Record<string, string> = { int: 'integer', record: 'object' };

/** One issue as sentences, at most `limit` of them. They name the field and the rule, never the received value. */
function describeIssue(issue: ZodIssue, limit: number): string[] {
  const field = issue.path.map(String).join('.');
  const name = `\`${field}\``;
  const size = (type: string): string => (type === 'string' ? ' characters long' : type === 'array' ? ' items long' : '');
  // Present only when the call was parsed with `reportInput`. The value is compared, never shown.
  const missing = 'input' in issue && issue.input === undefined;
  switch (issue.code) {
    case 'unrecognized_keys':
      return issue.keys.slice(0, limit).map((key) => `\`${field ? `${field}.` : ''}${shown(key)}\` is not a parameter of this tool`);
    case 'invalid_type':
      return [missing ? `${name} is required` : `${name} must be of type ${TYPE_NAMES[issue.expected] ?? issue.expected}`];
    case 'invalid_value':
      return [missing ? `${name} is required` : `${name} must be one of: ${issue.values.map(String).join(', ')}`];
    case 'too_small':
      return [`${name} must be ${issue.inclusive || issue.origin === 'string' ? 'at least' : 'more than'} ${String(issue.minimum)}${size(issue.origin)}`];
    case 'too_big':
      return [`${name} must be ${issue.inclusive ? 'at most' : 'less than'} ${String(issue.maximum)}${size(issue.origin)}`];
    default:
      return [`${name} is not valid`];
  }
}

/** The bound every integer has. It says less than the bound of the field itself. */
function isSafeIntegerBound(issue: ZodIssue): boolean {
  if (issue.code !== 'too_big' && issue.code !== 'too_small') return false;
  return Math.abs(Number(issue.code === 'too_big' ? issue.maximum : issue.minimum)) === Number.MAX_SAFE_INTEGER;
}

/** A wrong type hides the rules that follow it on the same field, and the safe-integer bound yields to the next rule. */
function withoutEchoes(issues: readonly ZodIssue[]): ZodIssue[] {
  const kept: ZodIssue[] = [];
  const last = new Map<string, number>();
  for (const issue of issues) {
    const key = issue.path.map(String).join('.');
    const at = issue.code === 'unrecognized_keys' ? undefined : last.get(key);
    const before = at === undefined ? undefined : kept[at];
    if (before?.code === 'invalid_type') continue;
    if (at !== undefined && before && isSafeIntegerBound(before)) {
      kept[at] = issue;
      continue;
    }
    if (issue.code !== 'unrecognized_keys') last.set(key, kept.length);
    kept.push(issue);
  }
  return kept;
}

function invalidParams(error: ZodError): ToolErrorBody {
  const named: string[] = [];
  let total = 0;
  for (const issue of withoutEchoes(error.issues)) {
    total += issue.code === 'unrecognized_keys' ? issue.keys.length : 1;
    if (named.length < MAX_PROBLEMS_NAMED) named.push(...describeIssue(issue, MAX_PROBLEMS_NAMED - named.length));
  }
  const more = total - named.length;
  return {
    code: 'invalid_params',
    message: `Invalid parameters: ${named.join('; ')}${more > 0 ? ` ... (+${more} more)` : ''}`,
    hint: 'Compare the call with the input schema of the tool in tools/list.',
  };
}

/** Turns anything a tool throws into the answer of the tool. An unknown error is logged by name only. */
export function errorResult(tool: string, error: unknown): ToolResult {
  if (error instanceof ToolError) return failure({ code: error.code, message: error.message, hint: error.hint });
  if (error instanceof ZodError) return failure(invalidParams(error));
  const name = error instanceof Error ? error.name : '';
  if (name === 'NamespaceLimitError') {
    return failure({
      code: 'namespace_limit',
      message: (error as Error).message,
      hint: 'Write into a namespace that exists, delete one that is no longer needed, or activate a license with a higher limit.',
    });
  }
  if (name === 'VectorDimensionError') {
    return failure({
      code: 'invalid_params',
      message: `Invalid parameters: \`embedding\` has the wrong length (${(error as Error).message})`,
      hint: 'Leave `embedding` out and the server embeds the text itself.',
    });
  }
  // No message and no arguments: either could carry content of a memory.
  logger.error('MCP tool failed', { tool, error: name || typeof error });
  return failure({
    code: 'internal_error',
    message: 'The tool failed on the server.',
    hint: 'Try again. If it keeps failing, the server log names the tool and the error type.',
  });
}

/** The MCP server for one caller. `tools/list` and `tools/call` are all it serves. */
export function createMcpServer(runner: ToolRunner, caller: ToolCaller): Server {
  const server = new Server(SERVER_INFO, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: runner.getToolDefinitions() }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => (
    runner.handleToolFor(caller, request.params.name, request.params.arguments ?? {})
  ));
  return server;
}
