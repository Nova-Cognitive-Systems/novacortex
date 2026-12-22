import type { Request } from 'express';
import { MemoryType, type MemoryService } from '@memory-stack/core';
import type { BucketService, KnowledgeBucket } from '../../services/buckets.js';
import type { KnowledgeService } from '../../services/knowledge.js';
import { getProcessor } from '../../services/processor.js';
import type { MemoryEvents } from '../../services/memory-runtime.js';
import { parseMultipartUpload } from './index.js';
import type { BucketDocuments } from './buckets.js';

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