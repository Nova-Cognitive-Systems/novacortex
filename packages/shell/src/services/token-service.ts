/** Token hashes only. Cleartext is never persisted. */

import crypto from 'crypto';
import { acquireSurrealHandle, type SurrealHandle } from '@memory-stack/core';
import { DetachedWrites } from './detached-writes.js';
import { migrateLegacyApiKeys } from './token-migrate.js';
import {
  expandTemplate,
  isShellAdminRow,
  recordId,
  pruneAuditLog,
  pruneAuditLogSoon,
  rowToRecord,
  sha256Hex,
  type CreateOpts,
  type SurrealDBConfig,
  type SurrealLike,
  type TokenPrefix,
  type TokenRecord,
} from './token-record.js';

export {
  expandTemplate,
  sha256Hex,
  type CreateOpts,
  type SurrealDBConfig,
  type SurrealLike,
  type TokenPrefix,
  type TokenRecord,
  type TokenTemplate,
} from './token-record.js';

const CLOSE_WAIT_MS = 2_000;

export class TokenService {
  private db: SurrealLike | null = null;
  private handle: SurrealHandle | null = null;
  private cache: Map<string, TokenRecord> = new Map(); // tokenHash → record
  private currentBootstrapCode: string | null = null;
  private burning = new Set<string>();
  private readonly writes = new DetachedWrites();

  constructor(db?: SurrealLike) {
    if (db) this.db = db;
  }

  async connect(cfg: SurrealDBConfig): Promise<void> {
    if (!this.db) {
      const handle = await acquireSurrealHandle({
        url: cfg.url,
        user: cfg.user,
        pass: cfg.pass,
        namespace: cfg.namespace,
        database: cfg.database,
      });
      this.handle = handle;
      this.db = handle.db as unknown as SurrealLike;
    }
    await this.initSchema();
    await pruneAuditLog(this.requireDb());
    await this.loadCache();
  }

  /** Waits for the detached writes, then releases the shared handle. Injected test databases are left open. */
  async close(): Promise<void> {
    const handle = this.handle;
    this.handle = null;
    if (handle) this.db = null;
    await this.writes.settled(CLOSE_WAIT_MS);
    if (handle) await handle.release();
  }

  /** Memory count for /health. A missing table is an empty store, not an error. */
  async countMemories(namespace?: string): Promise<number> {
    const db = this.requireDb();
    const query = namespace
      ? 'SELECT count() AS total FROM memories WHERE namespace = $namespace GROUP ALL'
      : 'SELECT count() AS total FROM memories GROUP ALL';
    try {
      const result = await db.query<Array<Array<{ total?: number }>>>(
        query,
        namespace ? { namespace } : {},
      );
      return result?.[0]?.[0]?.total ?? 0;
    } catch {
      return 0;
    }
  }

  private async initSchema(): Promise<void> {
    const db = this.db!;
    await db.query(`
      DEFINE TABLE IF NOT EXISTS tokens SCHEMALESS;
      DEFINE INDEX IF NOT EXISTS idx_token_hash ON tokens FIELDS tokenHash UNIQUE;
      DEFINE INDEX IF NOT EXISTS idx_token_agent ON tokens FIELDS agentId;
      DEFINE TABLE IF NOT EXISTS audit_log SCHEMALESS;
    `);
  }

  private async loadCache(): Promise<void> {
    const db = this.db!;
    const result = await db.query<[Array<Record<string, unknown>>]>(
      'SELECT * FROM tokens WHERE revokedAt IS NONE OR revokedAt IS NULL'
    );
    const rows = result[0] ?? [];
    this.cache.clear();
    for (const row of rows) {
      const rec = rowToRecord(row);
      if (rec) this.cache.set(rec.tokenHash, rec);
    }
  }

  async needsBootstrap(): Promise<boolean> {
    for (const rec of this.cache.values()) {
      if (rec.prefix !== 'nc_boot' && !rec.revokedAt) return false;
    }
    return true;
  }

  async generateBootstrapCode(): Promise<string> {
    if (this.currentBootstrapCode) return this.currentBootstrapCode;
    const db = this.requireDb();
    const random = crypto.randomBytes(18).toString('base64url');
    const cleartext = `nc_boot_${random}`;
    const tokenHash = sha256Hex(cleartext);
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + 60 * 60 * 1000); // 1h

    const created = await db.query<Array<Array<{ id?: unknown }>>>(
      `CREATE tokens SET
         tokenHash = $tokenHash,
         prefix = 'nc_boot',
         name = 'Bootstrap code',
         scopes = $scopes,
         createdAt = $createdAt,
         expiresAt = $expiresAt`,
      {
        tokenHash,
        scopes: ['bootstrap'],
        createdAt: createdAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      }
    );

    this.cache.set(tokenHash, {
      id: recordId(created?.[0]?.[0]?.id) || `tokens:boot-${tokenHash.slice(0, 8)}`,
      tokenHash,
      prefix: 'nc_boot',
      name: 'Bootstrap code',
      scopes: ['bootstrap'],
      createdAt,
      expiresAt,
    });
    this.currentBootstrapCode = cleartext;
    return cleartext;
  }

  async exchangeBootstrapCode(code: string): Promise<{ token: string; record: TokenRecord }> {
    const hash = sha256Hex(code);
    const cached = this.cache.get(hash);
    const candidate = Buffer.from(hash, 'hex');
    const reference = Buffer.from(cached?.tokenHash ?? '0'.repeat(64), 'hex');
    const hashMatch =
      candidate.length === reference.length && crypto.timingSafeEqual(candidate, reference);
    if (!cached || !hashMatch || cached.prefix !== 'nc_boot') {
      throw new Error('invalid_setup_code');
    }
    if (cached.revokedAt) throw new Error('invalid_setup_code');
    if (cached.expiresAt && cached.expiresAt.getTime() < Date.now()) {
      throw new Error('invalid_setup_code');
    }
    if (this.burning.has(hash)) throw new Error('invalid_setup_code');
    this.burning.add(hash);
    this.cache.delete(hash);
    this.currentBootstrapCode = null;
    const burned = await this.revoke(cached.id, 'setup-exchange');
    if (!burned) throw new Error('invalid_setup_code');
    const minted = await this.create({ template: 'admin-full', name: 'Initial Admin' });
    return minted;
  }

  async validate(cleartext: string): Promise<TokenRecord | null> {
    if (!cleartext || typeof cleartext !== 'string') return null;
    const hash = sha256Hex(cleartext);
    if (this.burning.has(hash)) return null;

    let record = this.cache.get(hash);

    if (!record && this.db) {
      try {
        const rows = await this.db.query<TokenRecord[][]>(
          'SELECT * FROM tokens WHERE tokenHash = $hash LIMIT 1',
          { hash }
        );
        const row = rows?.[0]?.[0];
        if (row) {
          const normalized = rowToRecord(row as unknown as Record<string, unknown>);
          if (normalized && !this.burning.has(hash)) {
            this.cache.set(hash, normalized);
            record = normalized;
          }
        }
      } catch {
        // DB unavailable — fall through to null
      }
    }

    if (!record) return null;
    if (record.revokedAt) return null;
    if (record.expiresAt && record.expiresAt.getTime() < Date.now()) return null;
    record.lastUsedAt = new Date();
    const db = this.db;
    if (db) {
      const now = record.lastUsedAt.toISOString();
      this.writes.latest(hash, () => db.query('UPDATE tokens SET lastUsedAt = $now WHERE tokenHash = $hash', { now, hash }));
    }
    return record;
  }

  hasScope(record: TokenRecord, required: string): boolean {
    if (!record.scopes || record.scopes.length === 0) return false;
    // Literal match
    if (record.scopes.includes(required)) return true;
    // admin:* matches everything except agent:{id}
    if (record.scopes.includes('admin:*') && !required.startsWith('agent:')) return true;
    return false;
  }

  async create(opts: CreateOpts): Promise<{ token: string; record: TokenRecord }> {
    const db = this.requireDb();
    const scopes = expandTemplate(opts.template, { agentId: opts.agentId });
    const prefix: TokenPrefix = opts.template === 'agent' ? 'nc_agt' : 'nc_pat';
    const random = crypto.randomBytes(24).toString('base64url');
    const cleartext = `${prefix}_${random}`;
    const tokenHash = sha256Hex(cleartext);
    const createdAt = new Date();

    const createResult = await db.query<Array<Array<{ id: string }>>>(
      `CREATE tokens SET
         tokenHash = $tokenHash,
         prefix = $prefix,
         name = $name,
         scopes = $scopes,
         namespaceClaim = $namespaceClaim,
         agentId = $agentId,
         createdAt = $createdAt,
         createdBy = $createdBy,
         expiresAt = $expiresAt`,
      {
        tokenHash,
        prefix,
        name: opts.name,
        scopes,
        namespaceClaim: opts.namespaceClaim ?? null,
        agentId: opts.agentId ?? null,
        createdAt: createdAt.toISOString(),
        createdBy: opts.createdBy ?? null,
        expiresAt: opts.expiresAt?.toISOString() ?? null,
      }
    );

    const dbId = recordId(createResult?.[0]?.[0]?.id) || `tokens:cached-${tokenHash.slice(0, 8)}`;

    const record: TokenRecord = {
      id: dbId,
      tokenHash,
      prefix,
      name: opts.name,
      scopes,
      namespaceClaim: opts.namespaceClaim,
      agentId: opts.agentId,
      createdAt,
      createdBy: opts.createdBy,
      expiresAt: opts.expiresAt,
    };
    this.cache.set(tokenHash, record);
    return { token: cleartext, record };
  }

  async list(filter?: { prefix?: TokenPrefix }): Promise<Array<Omit<TokenRecord, 'tokenHash'>>> {
    return Array.from(this.cache.values())
      .filter((rec) => !filter?.prefix || rec.prefix === filter.prefix)
      .map(({ tokenHash: _tokenHash, ...rest }) => rest);
  }

  /** Write a best-effort audit event. Silently drops on error (never blocks a request). */
  async auditEvent(event: string, meta: Record<string, unknown>): Promise<void> {
    const db = this.db;
    if (!db) return;
    const prune = pruneAuditLogSoon(db);
    if (prune) this.writes.run(prune);
    const write = db.query('CREATE audit_log SET event = $event, at = $at, meta = $meta', {
      event,
      at: new Date().toISOString(),
      meta,
    });
    this.writes.run(write);
    // Audit must never break the request flow.
    await write.catch(() => {});
  }

  async revoke(id: string, revokedBy?: string): Promise<boolean> {
    const db = this.requireDb();
    const wanted = recordId(id);
    if (!wanted) return false;
    let hash = '';
    for (const rec of this.cache.values()) {
      if (recordId(rec.id) === wanted) {
        hash = rec.tokenHash;
        break;
      }
    }
    if (!hash) {
      const rows = await db.query<Array<Array<Record<string, unknown>>>>('SELECT * FROM tokens');
      const row = (rows?.[0] ?? []).find((item) => recordId(item['id']) === wanted);
      hash = typeof row?.['tokenHash'] === 'string' ? row['tokenHash'] : '';
    }
    if (!hash) return false;
    const now = new Date();
    const updated = await db.query<Array<Array<Record<string, unknown>>>>(
      'UPDATE tokens SET revokedAt = $now WHERE tokenHash = $hash',
      { now: now.toISOString(), hash },
    );
    if (!updated?.[0]?.length) return false;
    this.cache.delete(hash);
    this.writes.run(db.query('CREATE audit_log SET event = $event, at = $at, meta = $meta', {
      event: 'token.revoke',
      at: now.toISOString(),
      meta: { tokenId: wanted, by: revokedBy ?? null },
    }));
    return true;
  }

  async migrateFromApiKeys(): Promise<{ migrated: number; skipped: number }> {
    return migrateLegacyApiKeys(this.requireDb(), this.cache);
  }

  /** Stores the admin token by hash. A revoked shell admin row is reactivated. */
  async registerAdminToken(cleartext: string): Promise<void> {
    const tokenHash = sha256Hex(cleartext);
    const db = this.requireDb();
    const found = await db.query<Array<Array<Record<string, unknown>>>>(
      'SELECT * FROM tokens WHERE tokenHash = $hash LIMIT 1',
      { hash: tokenHash },
    );
    const row = found?.[0]?.[0];
    if (row) {
      if (!isShellAdminRow(row)) throw new Error('configured admin token matches a non-admin token');
      if (row['revokedAt']) {
        await db.query('UPDATE tokens SET revokedAt = NONE WHERE tokenHash = $hash', { hash: tokenHash });
        void this.auditEvent('admin.reactivate', { tokenId: recordId(row['id']) });
      }
      await this.loadCache();
      await this.retirePreviousAdminTokens(tokenHash);
      return;
    }
    await this.retirePreviousAdminTokens(tokenHash);
    const scopes = expandTemplate('admin-full');
    const createdAt = new Date();
    const createResult = await db.query<Array<Array<{ id: unknown }>>>(
      `CREATE tokens SET
         tokenHash = $tokenHash,
         prefix = $prefix,
         name = $name,
         scopes = $scopes,
         shellAdmin = $shellAdmin,
         createdAt = $createdAt`,
      { tokenHash, prefix: 'nc_pat', name: 'Admin', scopes, shellAdmin: true, createdAt: createdAt.toISOString() },
    );
    const dbId = recordId(createResult?.[0]?.[0]?.id) || `tokens:admin-${tokenHash.slice(0, 8)}`;
    this.cache.set(tokenHash, {
      id: dbId,
      tokenHash,
      prefix: 'nc_pat',
      name: 'Admin',
      scopes,
      createdAt,
    });
  }

  private async retirePreviousAdminTokens(currentHash: string): Promise<void> {
    const rows = await this.requireDb().query<Array<Array<Record<string, unknown>>>>(
      'SELECT * FROM tokens WHERE revokedAt IS NONE OR revokedAt IS NULL',
    );
    for (const row of rows?.[0] ?? []) {
      const hash = typeof row['tokenHash'] === 'string' ? row['tokenHash'] : '';
      if (!hash || hash === currentHash || !isShellAdminRow(row)) continue;
      await this.revoke(recordId(row['id']), 'admin-rotate');
    }
  }

  private requireDb(): SurrealLike {
    if (!this.db) throw new Error('TokenService not connected — call connect() first');
    return this.db;
  }
}

/** Singleton instance. Call `tokenService.connect(cfg)` before any method use. */
export const tokenService = new TokenService();
