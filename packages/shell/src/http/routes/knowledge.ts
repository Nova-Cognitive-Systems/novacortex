import type { IRouter, Request, Response } from 'express';
import { MemoryType, type MemoryService } from '@memory-stack/core';
import { guarded, queryString, scopedNamespace } from '../middleware/access.js';
import { requireScopes } from '../middleware/auth.js';
import type { BucketService, KnowledgeBucket } from '../../services/buckets.js';
import type { KnowledgeService } from '../../services/knowledge.js';
import type { LicenseService } from '../../services/license.js';
import type { MemoryEvents, MemoryRuntime } from '../../services/memory-runtime.js';
import { getProcessor } from '../../services/processor.js';
import { installAgentKnowledgeRoutes, parseMultipartUpload } from './index.js';
import type { BucketDocuments } from './buckets.js';

const READ = 'knowledge:read';
const WRITE = 'knowledge:write';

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
        const accessAgents = upload.fields.accessAgents ? JSON.parse(upload.fields.accessAgents) : [];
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
        console.error('Upload error:', error);
        res.status(500).json({
          error: 'Upload failed',
          message: error instanceof Error ? error.message : 'Unknown error',
        });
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

  router.get('/knowledge/agent/:agentId', requireScopes(READ), async (req: Request, res: Response) => {
    const agentId = req.params.agentId!;
    const documents = await knowledge.getAccessibleDocumentsAsync(agentId);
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
  });

  router.get('/knowledge/agents/list', requireScopes(READ), async (_req, res) => {
    res.json({ agents: await knowledge.getAllAgents() });
  });

  router.get('/knowledge/:documentId', requireScopes(READ), async (req, res) => {
    const entry = await knowledge.getDocumentAsync(req.params.documentId!);
    if (!entry) {
      res.status(404).json({ error: 'Document not found' });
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
        uploadedBy: entry.document.uploadedBy,
        metadata: entry.document.metadata,
      },
      access: entry.access,
      memoryIds: entry.memoryIds,
    });
  });

  router.post('/knowledge/:documentId/access', requireScopes(WRITE), async (req, res) => {
    const { agentId, permissions, grantedBy } = req.body as Record<string, unknown>;
    const documentId = req.params.documentId!;
    if (!agentId || typeof agentId !== 'string') {
      res.status(400).json({ error: 'agentId is required' });
      return;
    }
    const perms = (permissions as ('read' | 'write' | 'delete')[]) || ['read'];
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
  });

  router.delete('/knowledge/:documentId/access/:agentId', requireScopes(WRITE), async (req, res) => {
    const success = await knowledge.revokeAccess(req.params.documentId!, req.params.agentId!);
    if (!success) {
      res.status(404).json({ error: 'Document or access not found' });
      return;
    }
    res.json({
      success: true,
      message: `Revoked access for ${req.params.agentId}`,
      documentId: req.params.documentId,
      agentId: req.params.agentId,
    });
  });

  router.delete('/knowledge/:documentId', requireScopes(WRITE), async (req, res) => {
    const documentId = req.params.documentId!;
    const entry = await knowledge.getDocumentAsync(documentId);
    if (!entry) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    await knowledge.deleteDocument(documentId);
    res.json({ success: true, message: 'Document deleted', documentId });
  });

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