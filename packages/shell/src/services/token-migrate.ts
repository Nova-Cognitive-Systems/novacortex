/**
 * One-time copy of legacy api_keys rows into hashed tokens.
 * The key service itself is not ported. Cleartext is hashed and not stored.
 */
import { sha256Hex, type SurrealLike, type TokenPrefix, type TokenRecord } from './token-record.js';

export async function migrateLegacyApiKeys(
  db: SurrealLike,
  cache: Map<string, TokenRecord>,
): Promise<{ migrated: number; skipped: number }> {
  let legacyRows: Array<Record<string, unknown>> = [];
  try {
    const result = await db.query<[Array<Record<string, unknown>>]>(
      'SELECT * FROM api_keys WHERE active = true'
    );
    legacyRows = result[0] ?? [];
  } catch {
    return { migrated: 0, skipped: 0 };
  }

  let migrated = 0;
  let skipped = 0;

  for (const row of legacyRows) {
    const cleartext = row['key'] as string | undefined;
    const agentId = row['agentId'] as string | undefined;
    const primaryNamespace = row['primaryNamespace'] as string | undefined;
    if (!cleartext || !agentId || !primaryNamespace) {
      skipped += 1;
      continue;
    }
    const tokenHash = sha256Hex(cleartext);
    if (cache.has(tokenHash)) {
      skipped += 1;
      continue;
    }

    const scopes = ['memories:read', 'memories:write', 'knowledge:read', `agent:${agentId}`];
    const createdAt = new Date((row['createdAt'] as string) ?? new Date().toISOString());

    await db.query(
      `CREATE tokens SET
         tokenHash = $tokenHash,
         prefix = $prefix,
         name = $name,
         scopes = $scopes,
         namespaceClaim = $namespaceClaim,
         agentId = $agentId,
         createdAt = $createdAt`,
      {
        tokenHash,
        prefix: 'nc_agt_migrated' as TokenPrefix,
        name: `Migrated: ${agentId}`,
        scopes,
        namespaceClaim: primaryNamespace,
        agentId,
        createdAt: createdAt.toISOString(),
      }
    );

    cache.set(tokenHash, {
      id: `tokens:migrated-${tokenHash.slice(0, 8)}`,
      tokenHash,
      prefix: 'nc_agt_migrated',
      name: `Migrated: ${agentId}`,
      scopes,
      namespaceClaim: primaryNamespace,
      agentId,
      createdAt,
    });
    migrated += 1;
  }

  return { migrated, skipped };
}
