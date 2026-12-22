/**
 * stdio adapter for MCP clients that cannot open an HTTP URL.
 *
 * @deprecated Point the client at the URL of the server instead (see the MCP
 * section of README.md). This adapter stays for clients that only start a
 * command. It will be removed once such clients are gone.
 *
 * It is a bridge and nothing else: each JSON-RPC message from stdin is sent
 * to the HTTP endpoint with the token, and the answer is written to stdout.
 * It opens no database and holds no memory service. Token, scopes and
 * namespace are checked by the server, exactly as for an HTTP client.
 *
 *   NOVACORTEX_TOKEN=... node packages/shell/dist/mcp/stdio.js
 */
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

export const DEFAULT_MCP_URL = 'http://localhost:3001/mcp';
/** A JSON-RPC code of the range left to the server. */
const BRIDGE_ERROR = -32000;

export interface StdioBridgeOptions {
  /** URL of the endpoint: `/mcp`, or `/mcp/<namespace>/` to stay in one namespace. */
  url: string;
  /** Sent as the bearer token of every request. It is never written to a stream. */
  token: string;
  stdin?: Readable;
  stdout?: Writable;
}

export interface StdioBridge {
  close(): Promise<void>;
}

/** Forwards messages between a stdio client and the HTTP endpoint until one side closes. */
export async function startStdioBridge(options: StdioBridgeOptions): Promise<StdioBridge> {
  const upstream = new StreamableHTTPClientTransport(new URL(options.url), {
    requestInit: { headers: { Authorization: `Bearer ${options.token}` } },
  });
  const local = new StdioServerTransport(options.stdin, options.stdout);
  let closing = false;
  let closed = Promise.resolve();
  const stdout = options.stdout ?? process.stdout;
  const close = (): Promise<void> => {
    // Closing the stdio side reports back through `onclose`. The flag is set first, so that call ends here.
    if (!closing) {
      closing = true;
      stdout.off('error', onStdoutError);
      closed = Promise.allSettled([local.close(), upstream.close()]).then(() => {});
    }
    return closed;
  };
  /** Without a client that reads the answers there is nothing left to bridge. */
  function onStdoutError(): void {
    void close();
  }
  /** Writes to the client. A write that fails ends the bridge instead of leaving a rejection behind. */
  const toClient = (message: JSONRPCMessage): void => {
    if (closing) return;
    local.send(message).catch(() => close());
  };

  local.onmessage = (message: JSONRPCMessage) => {
    upstream.send(message).catch((error: unknown) => {
      // A request must get an answer, or the client waits forever. The reason
      // is the status text of the server. The token is not part of it.
      if (!('id' in message) || !('method' in message)) return;
      const reason = error instanceof Error ? error.message : 'the request failed';
      toClient({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: BRIDGE_ERROR, message: `The MCP server did not accept the request: ${reason}` },
      });
    });
  };
  upstream.onmessage = toClient;
  local.onclose = () => {
    void close();
  };

  stdout.on('error', onStdoutError);
  await upstream.start();
  await local.start();
  return { close };
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  return !!entry && import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (invokedDirectly()) {
  const token = process.env['NOVACORTEX_TOKEN'];
  if (!token) {
    console.error('NOVACORTEX_TOKEN is not set. Create a token on the server and put it into this variable.');
    process.exit(1);
  }
  // stdout carries the protocol. Everything for a person goes to stderr.
  console.error('The stdio adapter is deprecated. Point your MCP client at the URL of the server instead.');
  startStdioBridge({ url: process.env['NOVACORTEX_MCP_URL'] ?? DEFAULT_MCP_URL, token }).then((bridge) => {
    const stop = () => {
      void bridge.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }, () => {
    console.error('The stdio adapter could not start. Check NOVACORTEX_MCP_URL.');
    process.exit(1);
  });
}
