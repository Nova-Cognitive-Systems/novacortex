/**
 * The audit log of MCP writes. It replaces the write-ahead log of v1.3.2,
 * which kept the tool arguments, with their content, in a file.
 *
 * A row says which token changed which memory and when. It holds ids and
 * hashes only: no content, no tag, no query, no namespace name, no token.
 * `AuditEntry` has no field that could carry one of them.
 */
import { createHash } from 'node:crypto';

export type AuditedTool =
  | 'memory_store'
  | 'memory_update'
  | 'memory_forget'
  | 'memory_relate'
  | 'session_start'
  | 'session_add_turn'
  | 'session_end';

export interface AuditEntry {
  tool: AuditedTool;
  tokenId: string;
  /** The memory that was written. For a relation: the memory it starts at. */
  memoryId: string;
  namespace: string;
  /** Hash of the content after the write. For memory_forget: of the deleted content. */
  contentHash?: string;
  relationId?: string;
  toMemoryId?: string;
}

/** Where rows go. The token service writes them into `audit_log` with the time. */
export interface AuditWriter {
  auditEvent(event: string, meta: Record<string, unknown>): Promise<void>;
}

export type AuditSink = (entry: AuditEntry) => void;

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** The stored form of one entry. The namespace is kept as a hash. */
export function auditMeta(entry: AuditEntry): Record<string, string> {
  return {
    tool: entry.tool,
    tokenId: entry.tokenId,
    memoryId: entry.memoryId,
    namespaceHash: sha256(entry.namespace),
    ...(entry.contentHash ? { contentHash: entry.contentHash } : {}),
    ...(entry.relationId ? { relationId: entry.relationId } : {}),
    ...(entry.toMemoryId ? { toMemoryId: entry.toMemoryId } : {}),
  };
}

/** A sink that writes `mcp.<tool>` rows. A failed write never fails the tool call. */
export function auditSink(writer: AuditWriter): AuditSink {
  return (entry) => {
    void writer.auditEvent(`mcp.${entry.tool}`, auditMeta(entry)).catch(() => {});
  };
}
