/**
 * Connection manager with reconnection logic and health monitoring.
 *
 * Also the one owner of SurrealDB connections: an embedded engine allows a
 * single handle per data directory, so every user in the process asks here
 * for the handle instead of opening its own.
 */

import { createHash } from 'crypto';
import { mkdirSync } from 'fs';
import path from 'path';
import WebSocket from 'ws';
import { Surreal, createRemoteEngines, type SurrealSession } from 'surrealdb';

// Polyfill WebSocket for Node.js versions without a global implementation.
if (typeof globalThis.WebSocket === 'undefined') {
  (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = WebSocket;
}

export enum ConnectionState {
  DISCONNECTED = 'DISCONNECTED',
  CONNECTING = 'CONNECTING',
  CONNECTED = 'CONNECTED',
  RECONNECTING = 'RECONNECTING',
  FAILED = 'FAILED',
}

export interface ConnectionConfig {
  /** Maximum reconnection attempts (default: 10) */
  maxReconnectAttempts?: number;
  /** Initial reconnection delay in ms (default: 1000) */
  initialReconnectDelayMs?: number;
  /** Maximum reconnection delay in ms (default: 30000) */
  maxReconnectDelayMs?: number;
  /** Health check interval in ms (default: 30000) */
  healthCheckIntervalMs?: number;
  /** Connection timeout in ms (default: 10000) */
  connectionTimeoutMs?: number;
  /** Name for logging */
  name?: string;
}

export interface ConnectionEvents {
  onConnected?: () => void;
  onDisconnected?: () => void;
  onReconnecting?: (attempt: number, maxAttempts: number) => void;
  onReconnectFailed?: () => void;
  onHealthCheckFailed?: (error: Error) => void;
}

const DEFAULT_CONFIG: Required<ConnectionConfig> = {
  maxReconnectAttempts: 10,
  initialReconnectDelayMs: 1000,
  maxReconnectDelayMs: 30000,
  healthCheckIntervalMs: 30000,
  connectionTimeoutMs: 10000,
  name: 'database',
};

export class ConnectionManager {
  private state: ConnectionState = ConnectionState.DISCONNECTED;
  private reconnectAttempts = 0;
  private healthCheckTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private config: Required<ConnectionConfig>;
  private events: ConnectionEvents;

  private connectFn: () => Promise<void>;
  private disconnectFn: () => Promise<void>;
  private healthCheckFn: () => Promise<boolean>;

  constructor(
    config: ConnectionConfig,
    events: ConnectionEvents,
    fns: {
      connect: () => Promise<void>;
      disconnect: () => Promise<void>;
      healthCheck: () => Promise<boolean>;
    }
  ) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.events = events;
    this.connectFn = fns.connect;
    this.disconnectFn = fns.disconnect;
    this.healthCheckFn = fns.healthCheck;
  }

  /**
   * Get current connection state
   */
  getState(): ConnectionState {
    return this.state;
  }

  /**
   * Check if connected
   */
  isConnected(): boolean {
    return this.state === ConnectionState.CONNECTED;
  }

  /**
   * Get connection statistics
   */
  getStats(): {
    state: ConnectionState;
    reconnectAttempts: number;
    maxReconnectAttempts: number;
  } {
    return {
      state: this.state,
      reconnectAttempts: this.reconnectAttempts,
      maxReconnectAttempts: this.config.maxReconnectAttempts,
    };
  }

  /**
   * Connect with automatic retry
   */
  async connect(): Promise<void> {
    if (this.state === ConnectionState.CONNECTED) {
      return;
    }

    if (this.state === ConnectionState.CONNECTING) {
      // Wait for existing connection attempt
      return this.waitForConnection();
    }

    this.state = ConnectionState.CONNECTING;

    try {
      await this.attemptConnection();
      this.state = ConnectionState.CONNECTED;
      this.reconnectAttempts = 0;
      this.startHealthCheck();
      this.events.onConnected?.();
    } catch (error) {
      this.state = ConnectionState.FAILED;
      throw error;
    }
  }

  /**
   * Disconnect and cleanup
   */
  async disconnect(): Promise<void> {
    this.stopHealthCheck();
    this.stopReconnectTimer();

    if (this.state === ConnectionState.DISCONNECTED) {
      return;
    }

    try {
      await this.disconnectFn();
    } finally {
      this.state = ConnectionState.DISCONNECTED;
      this.events.onDisconnected?.();
    }
  }

  /**
   * Trigger reconnection
   */
  async reconnect(): Promise<void> {
    await this.disconnect();
    await this.connect();
  }

  private async attemptConnection(): Promise<void> {
    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error(`Connection to ${this.config.name} timed out after ${this.config.connectionTimeoutMs}ms`));
      }, this.config.connectionTimeoutMs);
    });

    await Promise.race([this.connectFn(), timeoutPromise]);
  }

  private async waitForConnection(): Promise<void> {
    const maxWait = this.config.connectionTimeoutMs + 1000;
    const startTime = Date.now();

    while (this.state === ConnectionState.CONNECTING) {
      if (Date.now() - startTime > maxWait) {
        throw new Error('Connection wait timeout');
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (this.state !== ConnectionState.CONNECTED) {
      throw new Error('Connection failed');
    }
  }

  private startHealthCheck(): void {
    this.stopHealthCheck();

    this.healthCheckTimer = setInterval(async () => {
      try {
        const healthy = await this.healthCheckFn();
        if (!healthy) {
          throw new Error('Health check returned false');
        }
      } catch (error) {
        console.error(`[${this.config.name}] Health check failed:`, error);
        this.events.onHealthCheckFailed?.(error instanceof Error ? error : new Error(String(error)));
        this.scheduleReconnect();
      }
    }, this.config.healthCheckIntervalMs);
  }

  private stopHealthCheck(): void {
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = null;
    }
  }

  private stopReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.state === ConnectionState.RECONNECTING) {
      return;
    }

    this.state = ConnectionState.RECONNECTING;
    this.stopHealthCheck();

    this.attemptReconnect();
  }

  private async attemptReconnect(): Promise<void> {
    this.reconnectAttempts++;

    if (this.reconnectAttempts > this.config.maxReconnectAttempts) {
      this.state = ConnectionState.FAILED;
      console.error(`[${this.config.name}] Max reconnection attempts reached`);
      this.events.onReconnectFailed?.();
      return;
    }

    const delay = this.calculateReconnectDelay();
    console.log(
      `[${this.config.name}] Reconnecting in ${delay}ms ` +
      `(attempt ${this.reconnectAttempts}/${this.config.maxReconnectAttempts})`
    );

    this.events.onReconnecting?.(this.reconnectAttempts, this.config.maxReconnectAttempts);

    this.reconnectTimer = setTimeout(async () => {
      try {
        await this.disconnectFn().catch(() => {});
        await this.attemptConnection();
        this.state = ConnectionState.CONNECTED;
        this.reconnectAttempts = 0;
        this.startHealthCheck();
        console.log(`[${this.config.name}] Reconnected successfully`);
        this.events.onConnected?.();
      } catch (error) {
        console.error(`[${this.config.name}] Reconnection attempt failed:`, error);
        if (this.reconnectAttempts < this.config.maxReconnectAttempts) {
          this.attemptReconnect();
        } else {
          this.state = ConnectionState.FAILED;
          this.events.onReconnectFailed?.();
        }
      }
    }, delay);
  }

  private calculateReconnectDelay(): number {
    const exponentialDelay = this.config.initialReconnectDelayMs * Math.pow(2, this.reconnectAttempts - 1);
    const clampedDelay = Math.min(exponentialDelay, this.config.maxReconnectDelayMs);

    // Add jitter (0.5 to 1.5x)
    const jitter = 0.5 + Math.random();
    return Math.floor(clampedDelay * jitter);
  }
}

/**
 * Connection pool for managing multiple connections
 */
export class ConnectionPool<T> {
  private connections: Map<string, { instance: T; manager: ConnectionManager }> = new Map();

  constructor(
    private createConnection: (id: string) => Promise<T>,
    private destroyConnection: (instance: T) => Promise<void>,
    private checkConnection: (instance: T) => Promise<boolean>,
    private config: ConnectionConfig = {}
  ) {}

  /**
   * Get or create a connection
   */
  async acquire(id: string): Promise<T> {
    const existing = this.connections.get(id);
    if (existing && existing.manager.isConnected()) {
      return existing.instance;
    }

    if (existing) {
      await existing.manager.reconnect();
      return existing.instance;
    }

    const instance = await this.createConnection(id);
    const manager = new ConnectionManager(
      { ...this.config, name: `${this.config.name ?? 'pool'}-${id}` },
      {},
      {
        connect: async () => { /* Already connected */ },
        disconnect: () => this.destroyConnection(instance),
        healthCheck: () => this.checkConnection(instance),
      }
    );

    this.connections.set(id, { instance, manager });
    return instance;
  }

  /**
   * Release a connection back to the pool
   */
  async release(id: string): Promise<void> {
    const existing = this.connections.get(id);
    if (existing) {
      await existing.manager.disconnect();
      this.connections.delete(id);
    }
  }

  /**
   * Close all connections
   */
  async closeAll(): Promise<void> {
    const closePromises = Array.from(this.connections.entries()).map(
      async ([id]) => this.release(id)
    );
    await Promise.all(closePromises);
  }

  /**
   * Get pool statistics
   */
  getStats(): {
    totalConnections: number;
    activeConnections: number;
    connectionStates: Record<string, ConnectionState>;
  } {
    const states: Record<string, ConnectionState> = {};
    let activeCount = 0;

    for (const [id, { manager }] of this.connections) {
      const state = manager.getState();
      states[id] = state;
      if (state === ConnectionState.CONNECTED) {
        activeCount++;
      }
    }

    return {
      totalConnections: this.connections.size,
      activeConnections: activeCount,
      connectionStates: states,
    };
  }
}

const EMBEDDED_SCHEME = 'surrealkv://';

export type SurrealEndpoint =
  | { mode: 'embedded'; url: string; path: string }
  | { mode: 'remote'; url: string };

/** URL of the embedded engine for a data directory: the database lives in `<dataDir>/db`. */
export function embeddedSurrealUrl(dataDir = '/data'): string {
  return `${EMBEDDED_SCHEME}${path.join(path.resolve(dataDir), 'db')}`;
}

/** Decides between the embedded engine (`surrealkv://<path>`) and a remote server (http or ws URL). */
export function resolveSurrealEndpoint(url: string): SurrealEndpoint {
  if (url.startsWith(EMBEDDED_SCHEME)) {
    const dir = url.slice(EMBEDDED_SCHEME.length);
    if (!dir) throw new Error('embedded SurrealDB URL needs a path');
    const resolved = path.resolve(dir);
    return { mode: 'embedded', url: `${EMBEDDED_SCHEME}${resolved}`, path: resolved };
  }
  // SurrealDB's WebSocket RPC lives at /rpc; accept URLs with or without it.
  let wsUrl = url.replace(/^http/, 'ws');
  if (!/\/rpc\/?$/.test(wsUrl)) {
    wsUrl = `${wsUrl.replace(/\/+$/, '')}/rpc`;
  }
  return { mode: 'remote', url: wsUrl };
}

export interface SurrealConnectionOptions {
  /** `surrealkv://<path>` for the embedded engine, otherwise the URL of a server. */
  url: string;
  /** Root credentials of a remote server. The embedded engine ignores them. */
  user?: string;
  pass?: string;
  namespace: string;
  database: string;
}

export interface SurrealHandle {
  readonly db: SurrealSession;
  readonly endpoint: SurrealEndpoint;
  /** Gives the handle back. The connection closes when its last user released it. */
  release(): Promise<void>;
}

interface SharedConnection {
  ready: Promise<Surreal>;
  refs: number;
  namespace: string;
  database: string;
}

const sharedConnections = new Map<string, SharedConnection>();

const quoteIdent = (name: string): string => `\`${name.replace(/`/g, '')}\``;

function connectionKey(endpoint: SurrealEndpoint, options: SurrealConnectionOptions): string {
  if (endpoint.mode === 'embedded') return `embedded:${endpoint.path}`;
  const secret = createHash('sha256').update(options.pass ?? '').digest('hex').slice(0, 16);
  return `remote:${endpoint.url}|${options.user ?? ''}|${secret}|${options.namespace}|${options.database}`;
}

async function openConnection(endpoint: SurrealEndpoint, options: SurrealConnectionOptions): Promise<Surreal> {
  let db: Surreal;
  if (endpoint.mode === 'embedded') {
    // The native engine is loaded only when an embedded endpoint is used.
    const { createNodeEngines } = await import('@surrealdb/node');
    mkdirSync(endpoint.path, { recursive: true });
    db = new Surreal({ engines: { ...createRemoteEngines(), ...createNodeEngines() } });
    await db.connect(endpoint.url, { namespace: options.namespace, database: options.database });
  } else {
    db = new Surreal();
    await db.connect(new URL(endpoint.url), {
      versionCheck: false,
      namespace: options.namespace,
      database: options.database,
      authentication: { username: options.user ?? '', password: options.pass ?? '' },
    });
  }
  await ensureNamespace(db, options);
  return db;
}

/** Newer servers do not create a namespace or database on first use. */
async function ensureNamespace(session: SurrealSession, options: SurrealConnectionOptions): Promise<void> {
  try {
    await session.query(
      `DEFINE NAMESPACE IF NOT EXISTS ${quoteIdent(options.namespace)}; `
      + `USE NS ${quoteIdent(options.namespace)}; `
      + `DEFINE DATABASE IF NOT EXISTS ${quoteIdent(options.database)};`,
    );
    await session.use({ namespace: options.namespace, database: options.database });
  } catch {
    // A user without the right to define them works in an existing namespace.
  }
}

/**
 * Hands out the shared connection for an endpoint. Embedded: one connection per
 * data directory in this process; a user with another namespace or database
 * gets its own session on it. Remote: one connection per URL, user, namespace
 * and database.
 */
export async function acquireSurrealHandle(options: SurrealConnectionOptions): Promise<SurrealHandle> {
  const endpoint = resolveSurrealEndpoint(options.url);
  const key = connectionKey(endpoint, options);

  let shared = sharedConnections.get(key);
  if (!shared) {
    shared = {
      ready: openConnection(endpoint, options),
      refs: 0,
      namespace: options.namespace,
      database: options.database,
    };
    sharedConnections.set(key, shared);
  }
  const entry = shared;
  entry.refs += 1;

  const giveBack = async (): Promise<void> => {
    entry.refs -= 1;
    if (entry.refs > 0) return;
    if (sharedConnections.get(key) === entry) sharedConnections.delete(key);
    const root = await entry.ready.catch(() => null);
    if (root) await root.close().catch(() => {});
  };

  let root: Surreal;
  try {
    root = await entry.ready;
  } catch (error) {
    await giveBack();
    throw error;
  }

  let db: SurrealSession = root;
  let forked: SurrealSession | null = null;
  if (entry.namespace !== options.namespace || entry.database !== options.database) {
    try {
      forked = await root.forkSession();
      await forked.use({ namespace: options.namespace, database: options.database });
      await ensureNamespace(forked, options);
      db = forked;
    } catch (error) {
      await giveBack();
      throw error;
    }
  }

  let released = false;
  return {
    db,
    endpoint,
    release: async () => {
      if (released) return;
      released = true;
      if (forked) await forked.closeSession().catch(() => {});
      await giveBack();
    },
  };
}
