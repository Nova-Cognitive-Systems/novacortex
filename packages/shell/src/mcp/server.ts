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

/** One issue as a sentence. It names the field and the rule, never the received value. */
function describeIssue(issue: ZodIssue): string[] {
  const field = issue.path.join('.');
  const name = `\`${field}\``;
  switch (issue.code) {
    case 'unrecognized_keys':
      return issue.keys.map((key) => `\`${field ? `${field}.` : ''}${key}\` is not a parameter of this tool`);
    case 'invalid_type':
      return [issue.received === 'undefined' ? `${name} is required` : `${name} must be of type ${issue.expected}`];
    case 'invalid_enum_value':
      return [`${name} must be one of: ${issue.options.join(', ')}`];
    case 'too_small':
      return [`${name} must be ${issue.type === 'string' ? 'at least' : issue.inclusive ? 'at least' : 'more than'} ${String(issue.minimum)}${issue.type === 'string' ? ' characters long' : issue.type === 'array' ? ' items long' : ''}`];
    case 'too_big':
      return [`${name} must be ${issue.inclusive ? 'at most' : 'less than'} ${String(issue.maximum)}${issue.type === 'string' ? ' characters long' : issue.type === 'array' ? ' items long' : ''}`];
    default:
      return [`${name} is not valid`];
  }
}

function invalidParams(error: ZodError): ToolErrorBody {
  const problems = error.issues.flatMap(describeIssue);
  return {
    code: 'invalid_params',
    message: `Invalid parameters: ${problems.join('; ')}`,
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
