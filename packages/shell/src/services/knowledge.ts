/**
 * Knowledge base: document uploads, parsing, and agent access control.
 */
import { parse as csvParse } from 'csv-parse/sync';
import { createRequire } from 'module';

export interface KnowledgeDocument {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  content: string;
  chunks: string[];
  namespace: string;
  uploadedAt: Date;
  uploadedBy?: string;
  metadata: Record<string, unknown>;
}

export interface AgentAccess {
  agentId: string;
  permissions: ('read' | 'write' | 'delete')[];
  grantedAt: Date;
  grantedBy?: string;
}

export interface KnowledgeEntry {
  document: KnowledgeDocument;
  access: AgentAccess[];
  memoryIds: string[];
}

export interface KnowledgeDatabase {
  query<T = unknown>(sql: string, params?: Record<string, unknown>): Promise<T>;
}

export class KnowledgeParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KnowledgeParseError';
  }
}

export class KnowledgeService {
  private chunkSize = 1500;
  private chunkOverlap = 200;
  private _cachedDocs: KnowledgeEntry[] = [];

  constructor(private readonly db: KnowledgeDatabase) {}

  async init(): Promise<void> {
    await this.db.query(`
      DEFINE TABLE IF NOT EXISTS knowledge_documents SCHEMALESS;
      DEFINE INDEX IF NOT EXISTS idx_kdoc_id ON knowledge_documents FIELDS docId UNIQUE;
      DEFINE INDEX IF NOT EXISTS idx_kdoc_ns ON knowledge_documents FIELDS namespace;
    `);
  }

  private toEntry(record: Record<string, unknown>): KnowledgeEntry {
    const agentAccess = (record.agentAccess as Array<Record<string, unknown>> | undefined) ?? [];
    return {
      document: {
        id: String(record.docId),
        filename: String(record.filename),
        mimeType: String(record.mimeType),
        size: Number(record.size),
        content: String(record.content),
        chunks: (record.chunks as string[]) || [],
        namespace: String(record.namespace),
        uploadedAt: new Date(String(record.uploadedAt)),
        uploadedBy: record.uploadedBy ? String(record.uploadedBy) : undefined,
        metadata: (record.metadata as Record<string, unknown>) || {},
      },
      access: agentAccess.map((a) => ({
        agentId: String(a.agentId),
        permissions: a.permissions as ('read' | 'write' | 'delete')[],
        grantedAt: new Date(String(a.grantedAt)),
        grantedBy: a.grantedBy ? String(a.grantedBy) : undefined,
      })),
      memoryIds: (record.memoryIds as string[]) || [],
    };
  }

  async parseDocument(
    buffer: Buffer,
    filename: string,
    mimeType: string,
  ): Promise<{ content: string; metadata: Record<string, unknown> }> {
    const ext = filename.split('.').pop()?.toLowerCase();

    if (mimeType === 'text/plain' || ext === 'txt') {
      return { content: buffer.toString('utf-8'), metadata: { type: 'text' } };
    }
    if (mimeType === 'text/markdown' || ext === 'md') {
      return { content: buffer.toString('utf-8'), metadata: { type: 'markdown' } };
    }
    if (mimeType === 'text/csv' || ext === 'csv') {
      const text = buffer.toString('utf-8');
      const records = csvParse(text, { columns: true, skip_empty_lines: true }) as Record<string, string>[];
      const content = records
        .map((row) => Object.entries(row).map(([k, v]) => `${k}: ${v}`).join(', '))
        .join('\n');
      return { content, metadata: { type: 'csv', rowCount: records.length } };
    }
    if (mimeType === 'application/pdf' || ext === 'pdf') {
      const require = createRequire(import.meta.url);
      const mod = require('pdf-parse');
      const pdfParse = typeof mod === 'function' ? mod : (mod.default ?? mod);
      const data = await pdfParse(buffer);
      return { content: data.text, metadata: { type: 'pdf', pages: data.numpages, info: data.info } };
    }
    if (mimeType === 'application/json' || ext === 'json') {
      let json: unknown;
      try {
        json = JSON.parse(buffer.toString('utf-8'));
      } catch {
        throw new KnowledgeParseError('Invalid JSON document');
      }
      const content = typeof json === 'string' ? json : JSON.stringify(json, null, 2);
      return { content, metadata: { type: 'json' } };
    }
    throw new Error(`Unsupported file type: ${mimeType} (${ext})`);
  }

  chunkContent(content: string): string[] {
    const chunks: string[] = [];
    let start = 0;
    while (start < content.length) {
      const end = Math.min(start + this.chunkSize, content.length);
      let chunk = content.slice(start, end);
      if (end < content.length) {
        const lastPeriod = chunk.lastIndexOf('.');
        const lastNewline = chunk.lastIndexOf('\n');
        const breakPoint = Math.max(lastPeriod, lastNewline);
        if (breakPoint > this.chunkSize * 0.5) chunk = chunk.slice(0, breakPoint + 1);
      }
      chunks.push(chunk.trim());
      const advance = chunk.length - this.chunkOverlap;
      start = advance <= 0 ? end : start + advance;
    }
    return chunks.filter((c) => c.length > 0);
  }

  async storeDocument(
    buffer: Buffer,
    filename: string,
    mimeType: string,
    namespace: string,
    uploadedBy?: string,
    initialAccess?: string[],
  ): Promise<KnowledgeEntry> {
    const { content: rawContent, metadata } = await this.parseDocument(buffer, filename, mimeType);
    const content = rawContent
      .replace(/\0/g, '')
      .replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
      .replace(/\uFFFD/g, '')
      .trim();
    const chunks = this.chunkContent(content);
    const docId = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const now = new Date().toISOString();
    const access = (initialAccess || []).map((agentId) => ({
      agentId,
      permissions: ['read'],
      grantedAt: now,
      grantedBy: uploadedBy || null,
    }));

    await this.db.query(
      `CREATE knowledge_documents CONTENT {
        docId: $docId,
        filename: $filename,
        mimeType: $mimeType,
        size: $size,
        content: $content,
        chunks: $chunks,
        namespace: $namespace,
        uploadedAt: $now,
        uploadedBy: $uploadedBy,
        metadata: $metadata,
        agentAccess: $agentAccess,
        memoryIds: []
      }`,
      {
        docId,
        filename,
        mimeType,
        size: buffer.length,
        content,
        chunks,
        namespace,
        now,
        uploadedBy: uploadedBy || null,
        metadata,
        agentAccess: access,
      },
    );

    return {
      document: {
        id: docId,
        filename,
        mimeType,
        size: buffer.length,
        content,
        chunks,
        namespace,
        uploadedAt: new Date(),
        uploadedBy,
        metadata,
      },
      access: access.map((a) => ({
        ...a,
        grantedAt: new Date(a.grantedAt),
        grantedBy: a.grantedBy || undefined,
        permissions: a.permissions as ('read' | 'write' | 'delete')[],
      })),
      memoryIds: [],
    };
  }

  getDocuments(namespace: string): KnowledgeEntry[] {
    return this._cachedDocs.filter((e) => e.document.namespace === namespace);
  }

  async getDocumentsAsync(namespace: string): Promise<KnowledgeEntry[]> {
    const result = await this.db.query<[Array<Record<string, unknown>>]>(
      'SELECT * FROM knowledge_documents WHERE namespace = $ns',
      { ns: namespace },
    );
    const entries = (result[0] || []).map((r) => this.toEntry(r));
    this._cachedDocs = entries;
    return entries;
  }

  getAccessibleDocuments(agentId: string): KnowledgeEntry[] {
    return this._cachedDocs.filter((e) =>
      e.access.some((a) => a.agentId === agentId && a.permissions.includes('read')),
    );
  }

  async getAccessibleDocumentsAsync(agentId: string): Promise<KnowledgeEntry[]> {
    const result = await this.db.query<[Array<Record<string, unknown>>]>(
      `SELECT * FROM knowledge_documents WHERE agentAccess[WHERE agentId = $agentId AND permissions CONTAINS 'read'].agentId CONTAINS $agentId`,
      { agentId },
    );
    return (result[0] || []).map((r) => this.toEntry(r));
  }

  getDocument(id: string): KnowledgeEntry | undefined {
    return this._cachedDocs.find((e) => e.document.id === id);
  }

  async getDocumentAsync(id: string): Promise<KnowledgeEntry | undefined> {
    const result = await this.db.query<[Array<Record<string, unknown>>]>(
      'SELECT * FROM knowledge_documents WHERE docId = $id LIMIT 1',
      { id },
    );
    if (!result[0]?.length) return undefined;
    return this.toEntry(result[0][0]!);
  }

  async getDocumentsByIds(ids: string[]): Promise<KnowledgeEntry[]> {
    if (ids.length === 0) return [];
    const result = await this.db.query<[Array<Record<string, unknown>>]>(
      'SELECT * FROM knowledge_documents WHERE docId IN $ids',
      { ids },
    );
    return (result[0] || []).map((r) => this.toEntry(r));
  }

  async grantAccess(
    documentId: string,
    agentId: string,
    permissions: ('read' | 'write' | 'delete')[],
    grantedBy?: string,
  ): Promise<boolean> {
    const doc = await this.getDocumentAsync(documentId);
    if (!doc) return false;
    const newAccess = doc.access.filter((a) => a.agentId !== agentId);
    newAccess.push({ agentId, permissions, grantedAt: new Date(), grantedBy });
    const accessData = newAccess.map((a) => ({
      agentId: a.agentId,
      permissions: a.permissions,
      grantedAt: a.grantedAt.toISOString(),
      grantedBy: a.grantedBy || null,
    }));
    await this.db.query('UPDATE knowledge_documents SET agentAccess = $agentAccess WHERE docId = $id', {
      agentAccess: accessData,
      id: documentId,
    });
    return true;
  }

  async revokeAccess(documentId: string, agentId: string): Promise<boolean> {
    const doc = await this.getDocumentAsync(documentId);
    if (!doc) return false;
    const newAccess = doc.access.filter((a) => a.agentId !== agentId);
    if (newAccess.length === doc.access.length) return false;
    const accessData = newAccess.map((a) => ({
      agentId: a.agentId,
      permissions: a.permissions,
      grantedAt: a.grantedAt.toISOString(),
      grantedBy: a.grantedBy || null,
    }));
    await this.db.query('UPDATE knowledge_documents SET agentAccess = $agentAccess WHERE docId = $id', {
      agentAccess: accessData,
      id: documentId,
    });
    return true;
  }

  async hasPermission(
    documentId: string,
    agentId: string,
    permission: 'read' | 'write' | 'delete',
  ): Promise<boolean> {
    const doc = await this.getDocumentAsync(documentId);
    if (!doc) return false;
    return doc.access.some((a) => a.agentId === agentId && a.permissions.includes(permission));
  }

  async deleteDocument(id: string): Promise<boolean> {
    await this.db.query('DELETE FROM knowledge_documents WHERE docId = $id', { id });
    return true;
  }

  async linkMemories(documentId: string, memoryIds: string[]): Promise<boolean> {
    const doc = await this.getDocumentAsync(documentId);
    if (!doc) return false;
    const merged = [...new Set([...doc.memoryIds, ...memoryIds])];
    await this.db.query('UPDATE knowledge_documents SET memoryIds = $memoryIds WHERE docId = $id', {
      memoryIds: merged,
      id: documentId,
    });
    return true;
  }

  async getAllAgents(): Promise<string[]> {
    const result = await this.db.query<[Array<Record<string, unknown>>]>('SELECT agentAccess FROM knowledge_documents');
    const agents = new Set<string>();
    for (const record of result[0] || []) {
      for (const a of (record.agentAccess as Array<{ agentId: string }> | undefined) || []) {
        agents.add(a.agentId);
      }
    }
    return Array.from(agents);
  }
}