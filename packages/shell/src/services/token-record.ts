/**
 * Token record shape, templates and the hash helper.
 * Cleartext tokens are never stored; callers persist `sha256Hex` only.
 */
import crypto from 'crypto';

export type TokenPrefix = 'nc_pat' | 'nc_agt' | 'nc_boot' | 'nc_agt_migrated';

export type TokenTemplate =
  | 'admin-full'
  | 'admin-readonly'
  | 'agent'
  | 'knowledge-ingest';

export interface TokenRecord {
  id: string;
  tokenHash: string;
  prefix: TokenPrefix;
  name: string;
  scopes: string[];
  namespaceClaim?: string;
  agentId?: string;
  createdAt: Date;
  createdBy?: string;
  lastUsedAt?: Date;
  expiresAt?: Date;
  revokedAt?: Date;
}

export interface SurrealDBConfig {
  url: string;
  user: string;
  pass: string;
  namespace: string;
  database: string;
}

export interface SurrealLike {
  query<T = unknown>(sql: string, params?: Record<string, unknown>): Promise<T>;
}

export interface CreateOpts {
  template: TokenTemplate;
  name: string;
  agentId?: string;
  namespaceClaim?: string;
  expiresAt?: Date;
  createdBy?: string;
}

/**
 * Expand a token template into its concrete scope list.
 * Agent templates require an agentId to inject the agent:{id} scope.
 */
export function expandTemplate(
  template: TokenTemplate,
  opts?: { agentId?: string }
): string[] {
  switch (template) {
    case 'admin-full':
      return ['admin:*', 'tokens:read', 'tokens:write'];
    case 'admin-readonly':
      return [
        'memories:read',
        'namespaces:read',
        'knowledge:read',
        'buckets:read',
        'processor:read',
      ];
    case 'agent':
      if (!opts?.agentId) throw new Error('agentId required for agent template');
      return ['memories:read', 'memories:write', 'knowledge:read', `agent:${opts.agentId}`];
    case 'knowledge-ingest':
      return ['knowledge:write', 'knowledge:read'];
    default: {
      const _exhaustive: never = template;
      throw new Error(`unknown template: ${_exhaustive as string}`);
    }
  }
}

let lastAuditPrune = 0;

/** Prune at most once a minute, including on audit writes. */
export function pruneAuditLogSoon(db: SurrealLike): Promise<void> | undefined {
  const now = Date.now();
  if (now - lastAuditPrune < 60_000) return undefined;
  lastAuditPrune = now;
  return pruneAuditLog(db);
}

/** Drop audit rows older than seven days. A missing table is ignored. */
export async function pruneAuditLog(db: SurrealLike): Promise<void> {
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  try {
    await db.query('DELETE FROM audit_log WHERE at < $cutoff', { cutoff });
  } catch {
    // The table is created with the token schema. A failed prune must not block start.
  }
}

/** Hash helper exported for tests. */
export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Rows minted by registerAdminToken, including rows written before shellAdmin existed. */
export function isShellAdminRow(row: Record<string, unknown>): boolean {
  if (row['shellAdmin'] === true) return true;
  const scopes = row['scopes'];
  // Pre-flag shell rows were named Admin. A setup-exchange row is named Initial Admin.
  return row['name'] === 'Admin'
    && row['prefix'] === 'nc_pat'
    && row['createdBy'] == null
    && Array.isArray(scopes)
    && scopes.includes('admin:*');
}

/** Embedded Surreal returns a RecordId object. Callers and SQL binds need the string form. */
export function recordId(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  return String(value);
}

export function rowToRecord(row: Record<string, unknown>): TokenRecord | null {
  if (!row['tokenHash']) return null;
  return {
    id: recordId(row['id']),
    tokenHash: row['tokenHash'] as string,
    prefix: row['prefix'] as TokenPrefix,
    name: row['name'] as string,
    scopes: (row['scopes'] as string[] | undefined) ?? [],
    namespaceClaim: row['namespaceClaim'] as string | undefined,
    agentId: row['agentId'] as string | undefined,
    createdAt: new Date(row['createdAt'] as string),
    createdBy: row['createdBy'] as string | undefined,
    lastUsedAt: row['lastUsedAt'] ? new Date(row['lastUsedAt'] as string) : undefined,
    expiresAt: row['expiresAt'] ? new Date(row['expiresAt'] as string) : undefined,
    revokedAt: row['revokedAt'] ? new Date(row['revokedAt'] as string) : undefined,
  };
}
