/**
 * MCP over Streamable HTTP on `/mcp` and `/mcp/:namespace/`.
 *
 * Every request carries `Authorization: Bearer <token>` and passes the auth
 * chain before its body is read. A request is served on its own: there is no
 * session, so the server keeps nothing between two calls and a restart loses
 * nothing. That is why only POST is served. GET would open a stream for
 * server messages and DELETE would end a session; this server has neither.
 *
 * `/mcp/:namespace/` confines the call to that namespace, also for a token
 * that is not bound to one. A token that is bound to another is refused.
 */
import type { IncomingMessage } from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { authorize, tierRateLimit, tokenService, type AuthDecision } from '../http/middleware/auth.js';
import { timeoutMiddleware } from '../http/middleware/error-handler.js';
import type { LicenseService } from '../services/license.js';
import { tierFeatures } from '../services/license-key.js';
import type { MemoryRuntime } from '../services/memory-runtime.js';
import { auditSink } from './audit.js';
import { createMcpServer, type ToolCaller, type ToolErrorBody } from './server.js';
import { ToolHandler } from './tools.js';

export interface McpRouterOptions {
  memory: MemoryRuntime;
  /** Source of the request budget. Without it the unregistered budget applies, as on the REST routes. */
  license?: LicenseService;
}

const REQUEST_TIMEOUT_MS = 60_000;
const BODY_LIMIT = '10mb';
/** JSON-RPC codes: the two standard ones, and one of the range left to the server. */
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const REFUSED = -32001;

const HINTS: Record<string, string> = {
  missing_token: 'Send the header Authorization: Bearer <token>.',
  invalid_token: 'Check that the whole token was copied, or create a new one.',
  forbidden_namespace: 'Call the URL of the namespace the token is bound to, or /mcp.',
};

function refusal(rpcCode: number, error: ToolErrorBody): Record<string, unknown> {
  return { jsonrpc: '2.0', error: { code: rpcCode, message: error.message, data: error }, id: null };
}

/** The answer of the auth chain in the error form of the tools. It never repeats the token. */
function deny(res: Response, decision: Extract<AuthDecision, { ok: false }>): void {
  const code = typeof decision.body['error'] === 'string' ? decision.body['error'] : 'forbidden';
  const message = typeof decision.body['message'] === 'string' ? decision.body['message'] : 'The request was refused.';
  const hint = typeof decision.body['hint'] === 'string' ? decision.body['hint'] : undefined;
  if (decision.status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
  res.status(decision.status).json(refusal(REFUSED, {
    code,
    message,
    hint: HINTS[code] ?? hint ?? 'Check the token and the URL.',
  }));
}

export function createMcpRouter(options: McpRouterOptions): express.Router {
  const { memory, license } = options;
  const tools = new ToolHandler(memory.service, {
    audit: auditSink(tokenService),
    events: memory.events,
    sessions: memory.sessions,
  });
  const parseBody = express.json({ limit: BODY_LIMIT });

  /** Runs before the body is read: a caller without a valid token costs no parsing. */
  const authenticate = (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      const urlNamespace = req.params['namespace'];
      const decision = await authorize(req, urlNamespace !== undefined ? { namespace: urlNamespace } : {});
      if (!decision.ok) {
        deny(res, decision);
        return;
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        res.status(405).json(refusal(INVALID_REQUEST, {
          code: 'method_not_allowed',
          message: 'This endpoint serves POST only.',
          hint: 'Send each JSON-RPC message as a POST. The server keeps no session and opens no stream.',
        }));
        return;
      }
      const caller: ToolCaller = {
        tokenId: decision.auth.tokenId,
        scopes: decision.auth.scopes,
        // The claim of the token wins. The auth chain has already refused a URL that names another namespace.
        namespace: decision.auth.namespaceClaim ?? urlNamespace,
      };
      res.locals['mcpCaller'] = caller;
      next();
    })().catch(next);
  };

  /**
   * One message per request. The SDK would run a JSON-RPC array as a batch,
   * all calls of it inside one request of the request limit. The protocol
   * dropped batches in 2025-06-18, so an array is refused before any of it runs.
   */
  const singleMessage = (req: Request, res: Response, next: NextFunction): void => {
    if (!Array.isArray(req.body)) {
      next();
      return;
    }
    res.status(400).json(refusal(INVALID_REQUEST, {
      code: 'invalid_request',
      message: 'The request body is a JSON array. This endpoint does not serve JSON-RPC batches.',
      hint: 'Send one JSON-RPC message per POST. Each request counts against the request limit of the token.',
    }));
  };

  const serve = (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      // The namespace limit follows the license on each request, as on the REST routes.
      memory.quota();
      const server = createMcpServer(tools, res.locals['mcpCaller'] as ToolCaller);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => {
        void transport.close().catch(() => {});
        void server.close().catch(() => {});
      });
      await server.connect(transport);
      // The SDK types `req.auth` in its own form and only passes it on to request
      // handlers. Ours do not read it: the caller is bound to the server above.
      await transport.handleRequest(req as unknown as IncomingMessage, res, req.body);
    })().catch(next);
  };

  const bodyError = (error: unknown, _req: Request, res: Response, next: NextFunction): void => {
    const failure = error as { status?: number; type?: string };
    if (res.headersSent) {
      next(error);
    } else if (failure.status === 413 || failure.type === 'entity.too.large') {
      res.status(413).json(refusal(INVALID_REQUEST, {
        code: 'payload_too_large',
        message: 'The request body is too large.',
        hint: `Send at most ${BODY_LIMIT} per request. Store a long text as several memories.`,
      }));
    } else if (error instanceof SyntaxError) {
      res.status(400).json(refusal(PARSE_ERROR, {
        code: 'parse_error',
        message: 'The request body is not valid JSON.',
        hint: 'Send one JSON-RPC 2.0 message with Content-Type: application/json.',
      }));
    } else if (failure.status === 415) {
      // The parser names the charset or encoding it was sent. That is text of the caller, so it is not repeated.
      res.status(415).json(refusal(INVALID_REQUEST, {
        code: 'unsupported_media_type',
        message: 'The charset or the content encoding of the request body is not supported.',
        hint: 'Send the JSON as UTF-8, without a Content-Encoding or with gzip or deflate.',
      }));
    } else if (typeof failure.status === 'number' && failure.status >= 400 && failure.status < 500) {
      res.status(failure.status).json(refusal(INVALID_REQUEST, {
        code: 'invalid_request',
        message: 'The request body could not be read.',
        hint: 'Send one JSON-RPC 2.0 message as UTF-8 JSON. A compressed body must match its Content-Encoding.',
      }));
    } else {
      next(error);
    }
  };

  const router = express.Router();
  router.use(timeoutMiddleware(REQUEST_TIMEOUT_MS));
  // The same budget as the REST data routes: per token, from the license tier.
  router.use(tierRateLimit(() => (
    license ? license.getApiRateLimit() : tierFeatures('unregistered').api_rate_limit
  )));
  router.all(['/', '/:namespace'], authenticate, parseBody, singleMessage, serve);
  router.use(bodyError);
  return router;
}
