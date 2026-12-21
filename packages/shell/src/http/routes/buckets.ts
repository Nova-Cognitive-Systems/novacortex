/**
 * Knowledge buckets. Reads need buckets:read, changes need buckets:write.
 * A bucket belongs to one namespace; a bound token only reaches buckets of
 * its own. Storing and listing documents is done by the knowledge service,
 * which plugs in through `BucketDocuments`.
 */
import type { IRouter, Request, Response } from 'express';
import { bodyString, denyNamespace, guarded, scopedNamespace, within, type Caller } from '../middleware/access.js';
import type { BucketService, KnowledgeBucket } from '../../services/buckets.js';

const READ = 'buckets:read';
const WRITE = 'buckets:write';

export interface BucketDocumentSummary {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  chunks: number;
  uploadedAt: Date | string;
}

export interface BucketDocuments {
  /**
   * Stores the file of a multipart request in the bucket and returns the
   * response body. Resolves null when the request carries no file.
   */
  upload(req: Request, bucket: KnowledgeBucket): Promise<Record<string, unknown> | null>;
  list(documentIds: string[]): Promise<BucketDocumentSummary[]>;
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * Loads the bucket of the path and answers 404 or, for a bucket of another
 * namespace than the token's, 403. Returns null when it answered.
 */
async function bucketOf(
  buckets: BucketService,
  req: Request,
  res: Response,
  caller: Caller,
): Promise<KnowledgeBucket | null> {
  const bucket = await buckets.getBucket(req.params['id']!);
  if (!bucket) {
    res.status(404).json({ error: 'Bucket not found' });
    return null;
  }
  if (!within(caller, [bucket.namespace])) {
    denyNamespace(res);
    return null;
  }
  return bucket;
}

function installBucketCrud(router: IRouter, buckets: BucketService): void {
  const namedNamespace = (req: Request) => bodyString(req, 'namespace');

  router.get(
    '/buckets',
    guarded({ scope: READ }, async (_req, res, caller) => {
      const list = await buckets.getAllBuckets(caller.namespaceClaim);
      res.json({ buckets: list, count: list.length });
    }),
  );

  router.post(
    '/buckets',
    guarded({ scope: WRITE, namespace: namedNamespace }, async (req, res, caller) => {
      const { name, description, namespace, agents } = (req.body ?? {}) as Record<string, unknown>;
      if (!name || typeof name !== 'string') {
        res.status(400).json({ error: 'Bucket name is required' });
        return;
      }
      try {
        const bucket = await buckets.createBucket({
          name,
          description: typeof description === 'string' ? description : undefined,
          namespace: scopedNamespace(caller, typeof namespace === 'string' && namespace ? namespace : undefined)
            ?? 'default',
          agents: Array.isArray(agents) ? agents.filter((agent): agent is string => typeof agent === 'string') : [],
        });
        res.status(201).json({ success: true, bucket });
      } catch (error) {
        res.status(400).json({ error: message(error, 'Failed to create bucket') });
      }
    }),
  );

  router.get(
    '/buckets/:id',
    guarded({ scope: READ }, async (req, res, caller) => {
      const bucket = await bucketOf(buckets, req, res, caller);
      if (bucket) res.json({ bucket });
    }),
  );

  router.patch(
    '/buckets/:id',
    guarded({ scope: WRITE, namespace: namedNamespace }, async (req, res, caller) => {
      if (caller.namespaceClaim && !(await bucketOf(buckets, req, res, caller))) return;
      const { name, description, namespace, agents } = (req.body ?? {}) as Record<string, unknown>;
      try {
        const bucket = await buckets.updateBucket(req.params['id']!, {
          name: typeof name === 'string' ? name : undefined,
          description: typeof description === 'string' ? description : undefined,
          namespace: typeof namespace === 'string' ? namespace : undefined,
          agents: Array.isArray(agents) ? agents.filter((agent): agent is string => typeof agent === 'string') : undefined,
        });
        res.json({ success: true, bucket });
      } catch (error) {
        res.status(400).json({ error: message(error, 'Failed to update bucket') });
      }
    }),
  );

  router.delete(
    '/buckets/:id',
    guarded({ scope: WRITE }, async (req, res, caller) => {
      const bucket = await bucketOf(buckets, req, res, caller);
      if (!bucket) return;
      await buckets.deleteBucket(bucket.id);
      res.json({ success: true, message: 'Bucket deleted' });
    }),
  );

  router.post(
    '/buckets/:id/agents',
    guarded({ scope: WRITE }, async (req, res, caller) => {
      const agentId = bodyString(req, 'agentId');
      if (!agentId) {
        res.status(400).json({ error: 'agentId is required' });
        return;
      }
      if (caller.namespaceClaim && !(await bucketOf(buckets, req, res, caller))) return;
      try {
        const bucket = await buckets.addAgent(req.params['id']!, agentId);
        res.json({ success: true, bucket });
      } catch (error) {
        res.status(400).json({ error: message(error, 'Failed to add agent') });
      }
    }),
  );

  router.delete(
    '/buckets/:id/agents/:agentId',
    guarded({ scope: WRITE }, async (req, res, caller) => {
      if (caller.namespaceClaim && !(await bucketOf(buckets, req, res, caller))) return;
      try {
        const bucket = await buckets.removeAgent(req.params['id']!, req.params['agentId']!);
        res.json({ success: true, bucket });
      } catch (error) {
        res.status(400).json({ error: message(error, 'Failed to remove agent') });
      }
    }),
  );
}

function installBucketDocuments(router: IRouter, buckets: BucketService, documents?: BucketDocuments): void {
  router.post(
    '/buckets/:id/upload',
    guarded({ scope: WRITE }, async (req, res, caller) => {
      const bucket = await bucketOf(buckets, req, res, caller);
      if (!bucket) return;
      const multipart = (req.headers['content-type'] ?? '').includes('multipart/form-data');
      try {
        if (!multipart) {
          res.status(400).json({ error: 'No file provided' });
          return;
        }
        if (!documents) throw new Error('Document storage is not available');
        const stored = await documents.upload(req, bucket);
        if (!stored) {
          res.status(400).json({ error: 'No file provided' });
          return;
        }
        res.json(stored);
      } catch (error) {
        res.status(500).json({ error: 'Upload failed', message: message(error, 'Unknown error') });
      }
    }),
  );

  router.get(
    '/buckets/:id/history',
    guarded({ scope: READ }, async (req, res, caller) => {
      const bucket = await bucketOf(buckets, req, res, caller);
      if (!bucket) return;
      const limit = parseInt(req.query['limit'] as string, 10) || 50;
      const history = bucket.uploadHistory.slice(0, limit);
      res.json({
        bucket: { id: bucket.id, name: bucket.name },
        history,
        count: history.length,
        total: bucket.uploadHistory.length,
      });
    }),
  );

  // Listed through the upload history, which also works for a bucket without agents.
  router.get(
    '/buckets/:id/documents',
    guarded({ scope: READ }, async (req, res, caller) => {
      const bucket = await bucketOf(buckets, req, res, caller);
      if (!bucket) return;
      const ids = bucket.uploadHistory.slice(0, 1000).map((entry) => entry.documentId).filter(Boolean);
      const found = documents && ids.length > 0 ? await documents.list(ids) : [];
      res.json({
        bucket: { id: bucket.id, name: bucket.name },
        documents: found.map((document) => ({
          id: document.id,
          filename: document.filename,
          mimeType: document.mimeType,
          size: document.size,
          chunks: document.chunks,
          uploadedAt: document.uploadedAt,
        })),
        count: found.length,
      });
    }),
  );
}

export function installBucketsRoutes(router: IRouter, buckets: BucketService, documents?: BucketDocuments): void {
  installBucketCrud(router, buckets);
  installBucketDocuments(router, buckets, documents);
}
