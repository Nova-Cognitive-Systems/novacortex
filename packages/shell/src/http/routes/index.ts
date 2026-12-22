import type { IRouter, Request, Response } from 'express';
import Busboy from 'busboy';
import { requireScopes } from '../middleware/auth.js';
import { scopedRoute } from '../middleware/access.js';
import { parseJsonStringArray } from './knowledge.js';
import type { KnowledgeService } from '../../services/knowledge.js';
import type { LicenseService } from '../../services/license.js';
import type { MemoryRuntime } from '../../services/memory-runtime.js';

export const ALLOWED_UPLOAD_TYPES = [
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/pdf',
  'application/json',
];
export const ALLOWED_UPLOAD_EXTS = ['txt', 'md', 'csv', 'pdf', 'json'];
export const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_MULTIPART_FIELDS = 20;
const MAX_FIELD_SIZE = 8 * 1024;
const MAX_MULTIPART_PARTS = 25;

export class MultipartLimitError extends Error {
  constructor(readonly kind: 'file' | 'fields' | 'parts') {
    super(`multipart ${kind} limit exceeded`);
    this.name = 'MultipartLimitError';
  }
}

function searchQueryParam(req: Request): string | null | 'invalid' {
  const value = req.query.q;
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string') return 'invalid';
  return value;
}

export interface ParsedUpload {
  buffer: Buffer;
  name: string;
  mimetype: string;
  size: number;
  fields: Record<string, string>;
}

/** Parse a single-file multipart upload into memory (max {@link MAX_FILE_SIZE}). */
export function parseMultipartUpload(req: Request): Promise<ParsedUpload | null> {
  return new Promise((resolve, reject) => {
    if (!req.headers['content-type']?.includes('multipart/form-data')) {
      resolve(null);
      return;
    }

    const bb = Busboy({
      headers: req.headers as Record<string, string>,
      limits: {
        fileSize: MAX_FILE_SIZE,
        files: 1,
        fields: MAX_MULTIPART_FIELDS,
        fieldSize: MAX_FIELD_SIZE,
        parts: MAX_MULTIPART_PARTS,
      },
    });
    const fields: Record<string, string> = {};
    let fileMeta: { name: string; mimetype: string } | null = null;
    const chunks: Buffer[] = [];
    let limitKind: MultipartLimitError['kind'] | null = null;
    let fileTruncated = false;

    bb.on('fieldsLimit', () => {
      limitKind = 'fields';
    });
    bb.on('partsLimit', () => {
      limitKind = 'parts';
    });
    bb.on('filesLimit', () => {
      limitKind = 'file';
    });

    bb.on('field', (name: string, val: string) => {
      fields[name] = val;
    });

    bb.on('file', (_fieldname: string, stream: NodeJS.ReadableStream, info: { filename: string; mimeType: string }) => {
      const ext = info.filename.split('.').pop()?.toLowerCase();
      if (!ALLOWED_UPLOAD_TYPES.includes(info.mimeType) && !(ext && ALLOWED_UPLOAD_EXTS.includes(ext))) {
        (stream as NodeJS.ReadableStream & { resume?: () => void }).resume?.();
        return;
      }
      fileMeta = { name: info.filename, mimetype: info.mimeType };
      stream.on('limit', () => {
        fileTruncated = true;
        limitKind = 'file';
      });
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    });

    bb.on('close', () => {
      if (limitKind || fileTruncated) {
        reject(new MultipartLimitError(limitKind ?? 'file'));
        return;
      }
      if (!fileMeta) {
        resolve(null);
        return;
      }
      const buffer = Buffer.concat(chunks);
      resolve({
        buffer,
        name: fileMeta.name,
        mimetype: fileMeta.mimetype,
        size: buffer.length,
        fields,
      });
    });

    bb.on('error', (err: Error) => reject(err));
    req.pipe(bb);
  });
}

const READ = 'knowledge:read';
const WRITE = 'knowledge:write';

function requireAgentContext(
  req: Request,
  res: Response,
): { agentId: string; namespaceClaim: string } | null {
  const agentId = req.auth?.agentId;
  const namespaceClaim = req.auth?.namespaceClaim;
  if (!agentId || !namespaceClaim) {
    res.status(403).json({ error: 'forbidden_namespace', message: 'Token is not an agent token' });
    return null;
  }
  return { agentId, namespaceClaim };
}

export function installAgentKnowledgeRoutes(
  router: IRouter,
  knowledge: KnowledgeService,
  license: LicenseService,
  runtime: MemoryRuntime,
  storeChunksAsMemories: typeof import('./knowledge.js').storeChunksAsMemories,
): void {
  const { service, events } = runtime;

  router.get('/agent/knowledge', requireScopes(READ), scopedRoute(async (req, res) => {
    const ctx = requireAgentContext(req, res);
    if (!ctx) return;
    const readableNamespaces = license.getReadableNamespaces(ctx.agentId, ctx.namespaceClaim);
    const allDocs: Array<{
      id: string;
      filename: string;
      namespace: string;
      mimeType: string;
      size: number;
      chunks: number;
      uploadedAt: Date;
    }> = [];
    for (const ns of readableNamespaces) {
      const docs = await knowledge.getDocumentsAsync(ns);
      for (const entry of docs) {
        const hasAccess = entry.access.some((a) => a.agentId === ctx.agentId)
          || readableNamespaces.includes(entry.document.namespace);
        if (hasAccess) {
          allDocs.push({
            id: entry.document.id,
            filename: entry.document.filename,
            namespace: entry.document.namespace,
            mimeType: entry.document.mimeType,
            size: entry.document.size,
            chunks: entry.document.chunks.length,
            uploadedAt: entry.document.uploadedAt,
          });
        }
      }
    }
    const explicitAccess = await knowledge.getAccessibleDocumentsAsync(ctx.agentId);
    for (const entry of explicitAccess) {
      if (!allDocs.some((d) => d.id === entry.document.id)) {
        allDocs.push({
          id: entry.document.id,
          filename: entry.document.filename,
          namespace: entry.document.namespace,
          mimeType: entry.document.mimeType,
          size: entry.document.size,
          chunks: entry.document.chunks.length,
          uploadedAt: entry.document.uploadedAt,
        });
      }
    }
    res.json({
      agentId: ctx.agentId,
      readableNamespaces,
      documents: allDocs,
      count: allDocs.length,
    });
  }));

  router.get('/agent/knowledge/search', requireScopes(READ), scopedRoute(async (req, res) => {
    const ctx = requireAgentContext(req, res);
    if (!ctx) return;
    const rawQuery = searchQueryParam(req);
    if (rawQuery === 'invalid') {
      res.status(400).json({ error: 'Search query must be a single string (use ?q=...)' });
      return;
    }
    if (!rawQuery) {
      res.status(400).json({ error: 'Search query required (use ?q=...)' });
      return;
    }
    const query = rawQuery.toLowerCase();
    const results: Array<{
      documentId: string;
      filename: string;
      namespace: string;
      matches: Array<{ chunkIndex: number; preview: string }>;
    }> = [];
    const readableNamespaces = license.getReadableNamespaces(ctx.agentId, ctx.namespaceClaim);
    for (const ns of readableNamespaces) {
      const docs = await knowledge.getDocumentsAsync(ns);
      for (const entry of docs) {
        const hasAccess = entry.access.some((a) => a.agentId === ctx.agentId)
          || readableNamespaces.includes(entry.document.namespace);
        if (!hasAccess || !entry.document.content.toLowerCase().includes(query)) continue;
        const matches: Array<{ chunkIndex: number; preview: string }> = [];
        entry.document.chunks.forEach((chunk, idx) => {
          if (chunk.toLowerCase().includes(query)) {
            const pos = chunk.toLowerCase().indexOf(query);
            const start = Math.max(0, pos - 50);
            const end = Math.min(chunk.length, pos + query.length + 50);
            matches.push({ chunkIndex: idx, preview: `...${chunk.slice(start, end)}...` });
          }
        });
        if (matches.length > 0) {
          results.push({
            documentId: entry.document.id,
            filename: entry.document.filename,
            namespace: entry.document.namespace,
            matches: matches.slice(0, 5),
          });
        }
      }
    }
    res.json({
      query,
      agentId: ctx.agentId,
      readableNamespaces,
      results,
      totalMatches: results.reduce((sum, r) => sum + r.matches.length, 0),
    });
  }));

  router.get('/agent/knowledge/:documentId', requireScopes(READ), scopedRoute(async (req, res) => {
    const ctx = requireAgentContext(req, res);
    if (!ctx) return;
    const entry = await knowledge.getDocumentAsync(req.params.documentId!);
    if (!entry) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    const readableNamespaces = license.getReadableNamespaces(ctx.agentId, ctx.namespaceClaim);
    const hasExplicitAccess = entry.access.some((a) => a.agentId === ctx.agentId);
    if (!hasExplicitAccess && !readableNamespaces.includes(entry.document.namespace)) {
      res.status(403).json({ error: 'Access denied to this document' });
      return;
    }
    res.json({
      document: {
        id: entry.document.id,
        filename: entry.document.filename,
        mimeType: entry.document.mimeType,
        size: entry.document.size,
        content: entry.document.content,
        chunks: entry.document.chunks,
        namespace: entry.document.namespace,
        uploadedAt: entry.document.uploadedAt,
        metadata: entry.document.metadata,
      },
      memoryIds: entry.memoryIds,
    });
  }));

  router.post('/agent/knowledge/upload', requireScopes(WRITE), scopedRoute(async (req, res) => {
    const ctx = requireAgentContext(req, res);
    if (!ctx) return;
    try {
      const upload = await parseMultipartUpload(req);
      if (!upload) {
        res.status(400).json({ error: 'No file uploaded' });
        return;
      }
      const namespace = ctx.namespaceClaim;
      const grantParsed = parseJsonStringArray(upload.fields.grantAccessTo);
      if ('error' in grantParsed) {
        res.status(400).json({ error: grantParsed.error });
        return;
      }
      const additionalAgents = grantParsed;
      const entry = await knowledge.storeDocument(
        upload.buffer,
        upload.name,
        upload.mimetype,
        namespace,
        ctx.agentId,
        [ctx.agentId, ...additionalAgents],
      );
      if (upload.fields.createMemories === 'true') {
        const memoryIds = await storeChunksAsMemories(service, entry, namespace, [
          'knowledge-base',
          `doc:${entry.document.id}`,
          entry.document.filename,
        ], events);
        await knowledge.linkMemories(entry.document.id, memoryIds);
        entry.memoryIds = memoryIds;
      }
      res.json({
        success: true,
        document: {
          id: entry.document.id,
          filename: entry.document.filename,
          mimeType: entry.document.mimeType,
          size: entry.document.size,
          chunks: entry.document.chunks.length,
          namespace: entry.document.namespace,
          uploadedAt: entry.document.uploadedAt,
          metadata: entry.document.metadata,
        },
        access: entry.access,
        memoriesCreated: entry.memoryIds.length,
      });
    } catch (error) {
      if (error instanceof MultipartLimitError) {
        res.status(413).json({ error: 'payload_too_large', message: 'Upload exceeded size limits' });
        return;
      }
      console.error('Agent upload error:', error);
      res.status(500).json({ error: 'Upload failed' });
    }
  }));
}