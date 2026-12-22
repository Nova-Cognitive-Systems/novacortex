import type { IRouter, Request, Response } from 'express';
import { MemoryType, type MemoryService } from '@memory-stack/core';
import {
  type Caller,
  denyNamespace,
  guarded,
  queryString,
  scopedNamespace,
  within,
} from '../middleware/access.js';
import type { BucketService, KnowledgeBucket } from '../../services/buckets.js';
import { KnowledgeParseError, type KnowledgeService } from '../../services/knowledge.js';
import type { LicenseService } from '../../services/license.js';
import type { MemoryEvents, MemoryRuntime } from '../../services/memory-runtime.js';
import { getProcessor } from '../../services/processor.js';
import { installAgentKnowledgeRoutes, MultipartLimitError, parseMultipartUpload } from './index.js';
import type { BucketDocuments } from './buckets.js';

const READ = 'knowledge:read';
const WRITE = 'knowledge:write';
const PERMISSIONS = ['read', 'write', 'delete'] as const;
type KnowledgePermission = (typeof PERMISSIONS)[number];

type KnowledgeEntry = NonNullable<Awaited<ReturnType<KnowledgeService['getDocumentAsync']>>>;

async function loadDocument(
  knowledge: KnowledgeService,
  documentId: string,
  res: Response,
  caller: Caller,
): Promise<KnowledgeEntry | null> {
  const entry = await knowledge.getDocumentAsync(documentId);
  if (!entry) {
    res.status(404).json({ error: 'Document not found' });
    return null;
  }
  if (!within(caller, [entry.document.namespace])) {
    denyNamespace(res);
    return null;
  }
  return entry;
}

function parsePermissions(value: unknown): KnowledgePermission[] | null {
  if (value === undefined) return ['read'];
  if (!Array.isArray(value)) return null;
  if (!value.every((p) => typeof p === 'string' && (PERMISSIONS as readonly string[]).includes(p))) return null;
  return value as KnowledgePermission[];
}

export function parseJsonStringArray(raw: string | undefined): string[] | { error: string } {
  if (raw === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
      return { error: 'Field must be a JSON array of strings' };
    }
    return parsed;
  } catch {
    return { error: 'Field must be valid JSON' };
  }
}

async function agentsVisibleToCaller(knowledge: KnowledgeService, caller: Caller): Promise<string[]> {
  if (!caller.namespaceClaim) return knowledge.getAllAgents();
  const docs = await knowledge.getDocumentsAsync(caller.namespaceClaim);
  const agents = new Set<string>();
  for (const entry of docs) {
    for (const access of entry.access) agents.add(access.agentId);
  }
  return Array.from(agents);
}

export function installKnowledgeRoutes(
  router: IRouter,
  deps: {
    knowledge: KnowledgeService;
    license: LicenseService;
    memory: MemoryRuntime;
  },
): void {
  const { knowledge, license, memory } = deps;
  const { service, events } = memory;

  router.post(
    '/knowledge/upload',
    guarded({ scope: WRITE }, async (req, res, caller) => {
      try {
        const upload = await parseMultipartUpload(req);
        if (!upload) {
          res.status(400).json({ error: 'No file uploaded' });
          return;
        }
        const namespace = scopedNamespace(caller, upload.fields.namespace || 'default') ?? 'default';
        const accessParsed = parseJsonStringArray(upload.fields.accessAgents);
        if ('error' in accessParsed) {
          res.status(400).json({ error: accessParsed.error });
          return;
        }
        const accessAgents = accessParsed;
        const entry = await knowledge.storeDocument(
          upload.buffer,
          upload.name,
          upload.mimetype,
          namespace,
          upload.fields.uploadedBy,
          accessAgents,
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
        if (error instanceof KnowledgeParseError) {
          res.status(400).json({ error: 'invalid_document' });
          return;
        }
        if (error instanceof MultipartLimitError) {
          res.status(413).json({ error: 'payload_too_large', message: 'Upload exceeded size limits' });
          return;
        }
        console.error('Upload error:', error);
        res.status(500).json({ error: 'Upload failed' });
      }
    }),
  );

  router.get(
    '/knowledge',
    guarded({ scope: READ, namespace: (req) => queryString(req, 'namespace') }, async (req, res, caller) => {
      const namespace = scopedNamespace(caller, queryString(req, 'namespace') || 'default') ?? 'default';
      const documents = await knowledge.getDocumentsAsync(namespace);
      res.json({
        namespace,
        documents: documents.map((e) => ({
          id: e.document.id,
          filename: e.document.filename,
          mimeType: e.document.mimeType,
          size: e.document.size,
          chunks: e.document.chunks.length,
          uploadedAt: e.document.uploadedAt,
          metadata: e.document.metadata,
          accessCount: e.access.length,
          memoriesLinked: e.memoryIds.length,
        })),
        count: documents.length,
      });
    }),
  );

  router.get(
    '/knowledge/agent/:agentId',
    guarded({ scope: READ }, async (req, res, caller) => {
      const agentId = req.params.agentId!;
      const documents = (await knowledge.getAccessibleDocumentsAsync(agentId))
        .filter((e) => within(caller, [e.document.namespace]));
      res.json({
        agentId,
        documents: documents.map((e) => ({
          id: e.document.id,
          filename: e.document.filename,
          namespace: e.document.namespace,
          mimeType: e.document.mimeType,
          permissions: e.access.find((a) => a.agentId === agentId)?.permissions || [],
        })),
        count: documents.length,
      });
    }),
  );

  router.get(
    '/knowledge/agents/list',
    guarded({ scope: READ }, async (_req, res, caller) => {
      res.json({ agents: await agentsVisibleToCaller(knowledge, caller) });
    }),
  );

  router.get('/knowledge/:documentId', guarded({ scope: READ }, async (req, res, caller) => {
    const entry = await loadDocument(knowledge, req.params.documentId!, res, caller);
    if (!entry) return;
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
        uploadedBy: entry.document.uploadedBy,
        metadata: entry.document.metadata,
      },
      access: entry.access,
      memoryIds: entry.memoryIds,
    });
  }));

  router.post('/knowledge/:documentId/access', guarded({ scope: WRITE }, async (req, res, caller) => {
    const { agentId, permissions, grantedBy } = req.body as Record<string, unknown>;
    const documentId = req.params.documentId!;
    if (!agentId || typeof agentId !== 'string') {
      res.status(400).json({ error: 'agentId is required' });
      return;
    }
    const perms = parsePermissions(permissions);
    if (!perms) {
      res.status(400).json({ error: 'permissions must be an array of read, write, delete' });
      return;
    }
    const entry = await loadDocument(knowledge, documentId, res, caller);
    if (!entry) return;
    const success = await knowledge.grantAccess(
      documentId,
      agentId,
      perms,
      typeof grantedBy === 'string' ? grantedBy : undefined,
    );
    if (!success) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    res.json({
      success: true,
      message: `Granted ${perms.join(', ')} access to ${agentId}`,
      documentId,
      agentId,
      permissions: perms,
    });
  }));

  router.delete(
    '/knowledge/:documentId/access/:agentId',
    guarded({ scope: WRITE }, async (req, res, caller) => {
      const documentId = req.params.documentId!;
      const entry = await loadDocument(knowledge, documentId, res, caller);
      if (!entry) return;
      const success = await knowledge.revokeAccess(documentId, req.params.agentId!);
      if (!success) {
        res.status(404).json({ error: 'Document or access not found' });
        return;
      }
      res.json({
        success: true,
        message: `Revoked access for ${req.params.agentId}`,
        documentId,
        agentId: req.params.agentId,
      });
    }),
  );

  router.delete('/knowledge/:documentId', guarded({ scope: WRITE }, async (req, res, caller) => {
    const documentId = req.params.documentId!;
    const entry = await loadDocument(knowledge, documentId, res, caller);
    if (!entry) return;
    await knowledge.deleteDocument(documentId);
    res.json({ success: true, message: 'Document deleted', documentId });
  }));

  installAgentKnowledgeRoutes(router, knowledge, license, memory, storeChunksAsMemories);
}

export async function storeChunksAsMemories(
  service: MemoryService,
  entry: Awaited<ReturnType<KnowledgeService['storeDocument']>>,
  namespace: string,
  tags: string[],
  events?: MemoryEvents,
): Promise<string[]> {
  const memoryIds: string[] = [];
  for (let i = 0; i < entry.document.chunks.length; i += 1) {
    const chunk = entry.document.chunks[i];
    if (!chunk) continue;
    const memory = await service.createMemory({
      content: `[Source: ${entry.document.filename} | Chunk ${i + 1}/${entry.document.chunks.length}]\n\n${chunk}`,
      memoryType: MemoryType.SEMANTIC,
      namespace,
      tags,
    });
    memoryIds.push(memory.id.id);
    getProcessor()?.embedSingleMemory(memory.id).catch(() => {});
    events?.emit('memory.created', memory);
  }
  return memoryIds;
}

export function createBucketDocumentsAdapter(
  knowledge: KnowledgeService,
  buckets: BucketService,
  service: MemoryService,
  events: MemoryEvents,
): BucketDocuments {
  return {
    async upload(req: Request, bucket: KnowledgeBucket) {
      const upload = await parseMultipartUpload(req);
      if (!upload) return null;
      const createMemories = upload.fields.createMemories === 'true';
      const entry = await knowledge.storeDocument(
        upload.buffer,
        upload.name,
        upload.mimetype,
        bucket.namespace,
        'admin',
        bucket.agents,
      );
      for (const agentId of bucket.agents) {
        await knowledge.grantAccess(entry.document.id, agentId, ['read'], `bucket:${bucket.id}`);
      }
      if (createMemories) {
        const memoryIds = await storeChunksAsMemories(service, entry, bucket.namespace, [
          'knowledge-base',
          `doc:${entry.document.id}`,
          `bucket:${bucket.id}`,
          entry.document.filename,
        ], events);
        await knowledge.linkMemories(entry.document.id, memoryIds);
        entry.memoryIds = memoryIds;
      }
      await buckets.addUpload(bucket.id, {
        filename: entry.document.filename,
        size: entry.document.size,
        mimeType: entry.document.mimeType,
        uploadedBy: 'admin',
        documentId: entry.document.id,
      });
      return {
        success: true,
        document: {
          id: entry.document.id,
          filename: entry.document.filename,
          mimeType: entry.document.mimeType,
          size: entry.document.size,
          chunks: entry.document.chunks.length,
          namespace: entry.document.namespace,
          uploadedAt: entry.document.uploadedAt,
        },
        bucket: { id: bucket.id, name: bucket.name },
        memoriesCreated: createMemories ? entry.memoryIds.length : 0,
      };
    },
    async list(documentIds) {
      const entries = await knowledge.getDocumentsByIds(documentIds);
      return entries.map((e) => ({
        id: e.document.id,
        filename: e.document.filename,
        mimeType: e.document.mimeType,
        size: e.document.size,
        chunks: e.document.chunks.length,
        uploadedAt: e.document.uploadedAt,
      }));
    },
  };
}