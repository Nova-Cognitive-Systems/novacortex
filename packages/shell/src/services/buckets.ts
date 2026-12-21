/**
 * Knowledge buckets, stored in SurrealDB. The service does not open a
 * connection of its own: it works on the shared handle of the data directory.
 */

export interface UploadHistoryEntry {
  filename: string;
  size: number;
  mimeType: string;
  uploadedAt: Date;
  uploadedBy?: string;
  documentId: string;
}

export interface KnowledgeBucket {
  id: string;
  name: string;
  description?: string;
  namespace: string;
  agents: string[];
  createdAt: Date;
  updatedAt: Date;
  documentCount: number;
  uploadHistory: UploadHistoryEntry[];
}

export interface CreateBucketInput {
  name: string;
  description?: string;
  namespace: string;
  agents: string[];
}

/** The part of a SurrealDB session the service uses. */
export interface BucketDatabase {
  query<T = unknown>(sql: string, vars?: Record<string, unknown>): Promise<T>;
}

interface BucketRecord {
  bucketId: string;
  name: string;
  description?: string | null;
  namespace: string;
  agents?: string[];
  createdAt: string;
  updatedAt: string;
  documentCount?: number;
  uploadHistory?: Array<Omit<UploadHistoryEntry, 'uploadedAt'> & { uploadedAt: string }>;
}

type Rows = [BucketRecord[]];

export class BucketService {
  constructor(private readonly db: BucketDatabase) {}

  async init(): Promise<void> {
    await this.db.query(`
      DEFINE TABLE IF NOT EXISTS knowledge_buckets SCHEMALESS;
      DEFINE INDEX IF NOT EXISTS idx_bucket_id ON knowledge_buckets FIELDS bucketId UNIQUE;
      DEFINE INDEX IF NOT EXISTS idx_bucket_name ON knowledge_buckets FIELDS nameLower;
    `);
  }

  private toBucket(record: BucketRecord): KnowledgeBucket {
    return {
      id: record.bucketId,
      name: record.name,
      description: record.description || undefined,
      namespace: record.namespace,
      agents: record.agents || [],
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.updatedAt),
      documentCount: record.documentCount || 0,
      uploadHistory: (record.uploadHistory || []).map((entry) => ({
        filename: entry.filename,
        size: entry.size,
        mimeType: entry.mimeType,
        uploadedAt: new Date(entry.uploadedAt),
        uploadedBy: entry.uploadedBy,
        documentId: entry.documentId,
      })),
    };
  }

  async createBucket(input: CreateBucketInput): Promise<KnowledgeBucket> {
    const name = input.name.trim();
    if (!name) throw new Error('Bucket name is required');

    const existing = await this.db.query<Rows>(
      'SELECT * FROM knowledge_buckets WHERE nameLower = $nameLower LIMIT 1',
      { nameLower: name.toLowerCase() },
    );
    if (existing[0]?.length) throw new Error(`Bucket "${name}" already exists`);

    const bucketId = `bucket_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const now = new Date().toISOString();
    const agents = [...new Set(input.agents || [])];

    await this.db.query(
      `CREATE knowledge_buckets CONTENT {
        bucketId: $bucketId,
        name: $name,
        nameLower: $nameLower,
        description: $description,
        namespace: $namespace,
        agents: $agents,
        createdAt: $now,
        updatedAt: $now,
        documentCount: 0,
        uploadHistory: []
      }`,
      {
        bucketId,
        name,
        nameLower: name.toLowerCase(),
        description: input.description?.trim() || null,
        namespace: input.namespace || 'default',
        agents,
        now,
      },
    );

    return {
      id: bucketId,
      name,
      description: input.description?.trim() || undefined,
      namespace: input.namespace || 'default',
      agents,
      createdAt: new Date(now),
      updatedAt: new Date(now),
      documentCount: 0,
      uploadHistory: [],
    };
  }

  /** All buckets, or only those of one namespace. */
  async getAllBuckets(namespace?: string): Promise<KnowledgeBucket[]> {
    const result = namespace === undefined
      ? await this.db.query<Rows>('SELECT * FROM knowledge_buckets ORDER BY updatedAt DESC')
      : await this.db.query<Rows>(
        'SELECT * FROM knowledge_buckets WHERE namespace = $namespace ORDER BY updatedAt DESC',
        { namespace },
      );
    return (result[0] || []).map((record) => this.toBucket(record));
  }

  async getBucket(id: string): Promise<KnowledgeBucket | undefined> {
    const result = await this.db.query<Rows>(
      'SELECT * FROM knowledge_buckets WHERE bucketId = $id LIMIT 1',
      { id },
    );
    const record = result[0]?.[0];
    return record ? this.toBucket(record) : undefined;
  }

  async updateBucket(id: string, updates: Partial<CreateBucketInput>): Promise<KnowledgeBucket> {
    const bucket = await this.getBucket(id);
    if (!bucket) throw new Error('Bucket not found');

    const sets: string[] = ['updatedAt = $now'];
    const params: Record<string, unknown> = { id, now: new Date().toISOString() };

    if (updates.name !== undefined) {
      const name = updates.name.trim();
      if (!name) throw new Error('Bucket name cannot be empty');
      const existing = await this.db.query<Rows>(
        'SELECT * FROM knowledge_buckets WHERE nameLower = $nameLower AND bucketId != $id LIMIT 1',
        { nameLower: name.toLowerCase(), id },
      );
      if (existing[0]?.length) throw new Error(`Bucket "${name}" already exists`);
      sets.push('name = $name', 'nameLower = $nameLower');
      params['name'] = name;
      params['nameLower'] = name.toLowerCase();
    }
    if (updates.description !== undefined) {
      sets.push('description = $description');
      params['description'] = updates.description.trim() || null;
    }
    if (updates.namespace !== undefined) {
      sets.push('namespace = $namespace');
      params['namespace'] = updates.namespace;
    }
    if (updates.agents !== undefined) {
      sets.push('agents = $agents');
      params['agents'] = [...new Set(updates.agents)];
    }

    await this.db.query(`UPDATE knowledge_buckets SET ${sets.join(', ')} WHERE bucketId = $id`, params);
    return (await this.getBucket(id))!;
  }

  async deleteBucket(id: string): Promise<boolean> {
    await this.db.query('DELETE FROM knowledge_buckets WHERE bucketId = $id', { id });
    return true;
  }

  async addAgent(bucketId: string, agentId: string): Promise<KnowledgeBucket> {
    const bucket = await this.getBucket(bucketId);
    if (!bucket) throw new Error('Bucket not found');

    if (!bucket.agents.includes(agentId)) {
      await this.db.query(
        'UPDATE knowledge_buckets SET agents = $agents, updatedAt = $now WHERE bucketId = $id',
        { agents: [...bucket.agents, agentId], now: new Date().toISOString(), id: bucketId },
      );
    }
    return (await this.getBucket(bucketId))!;
  }

  async removeAgent(bucketId: string, agentId: string): Promise<KnowledgeBucket> {
    const bucket = await this.getBucket(bucketId);
    if (!bucket) throw new Error('Bucket not found');

    await this.db.query(
      'UPDATE knowledge_buckets SET agents = $agents, updatedAt = $now WHERE bucketId = $id',
      { agents: bucket.agents.filter((agent) => agent !== agentId), now: new Date().toISOString(), id: bucketId },
    );
    return (await this.getBucket(bucketId))!;
  }

  async addUpload(bucketId: string, entry: Omit<UploadHistoryEntry, 'uploadedAt'>): Promise<void> {
    const bucket = await this.getBucket(bucketId);
    if (!bucket) return;

    const history = [
      { ...entry, uploadedAt: new Date().toISOString() },
      ...bucket.uploadHistory.map((item) => ({ ...item, uploadedAt: item.uploadedAt.toISOString() })),
    ];
    await this.db.query(
      'UPDATE knowledge_buckets SET uploadHistory = $history, documentCount = $count, updatedAt = $now WHERE bucketId = $id',
      { history, count: bucket.documentCount + 1, now: new Date().toISOString(), id: bucketId },
    );
  }

  async getUploadHistory(bucketId: string, limit = 50): Promise<UploadHistoryEntry[]> {
    const bucket = await this.getBucket(bucketId);
    return bucket ? bucket.uploadHistory.slice(0, limit) : [];
  }

  async incrementDocCount(bucketId: string): Promise<void> {
    await this.db.query(
      'UPDATE knowledge_buckets SET documentCount += 1, updatedAt = $now WHERE bucketId = $id',
      { now: new Date().toISOString(), id: bucketId },
    );
  }

  async decrementDocCount(bucketId: string): Promise<void> {
    const bucket = await this.getBucket(bucketId);
    if (bucket && bucket.documentCount > 0) {
      await this.db.query(
        'UPDATE knowledge_buckets SET documentCount -= 1, updatedAt = $now WHERE bucketId = $id',
        { now: new Date().toISOString(), id: bucketId },
      );
    }
  }

  async getBucketsForAgent(agentId: string): Promise<KnowledgeBucket[]> {
    const result = await this.db.query<Rows>(
      'SELECT * FROM knowledge_buckets WHERE agents CONTAINS $agentId',
      { agentId },
    );
    return (result[0] || []).map((record) => this.toBucket(record));
  }

  async hasAccess(bucketId: string, agentId: string): Promise<boolean> {
    const bucket = await this.getBucket(bucketId);
    return bucket ? bucket.agents.includes(agentId) : false;
  }
}
