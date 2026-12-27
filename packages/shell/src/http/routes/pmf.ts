/**
 * Export and import: JSON, PMF (JSON, MessagePack, encrypted), differential
 * and streamed. Exports need memories:read, imports need memories:write.
 */
import type { IRouter, Request, Response } from 'express';
import {
  decodePmfBinary,
  decryptPmf,
  encodePmfBinary,
  encryptPmf,
  isEncryptedPmf,
  type MemoryService,
  type PortableMemory,
  type PortableMemoryFormat,
} from '@novacortex/core';
import { bodyString, denyNamespace, guarded, requireUnscoped, within, type Caller } from '../middleware/access.js';
import type { MemoryRuntime } from '../../services/memory-runtime.js';
import { importLegacyPmf, LegacyImportError } from '../../services/migrate-legacy.js';

const READ = 'memories:read';
const WRITE = 'memories:write';
const TARGET_HEADER = 'x-pmf-target-namespace';

const pathNamespace = (req: Request): string => req.params['namespace']!;

/**
 * A namespace can hold any character. In the header it is reduced to a name
 * that cannot end the quoting or break the header line.
 */
function attachment(namespace: string, extension: string): string {
  const name = namespace.replace(/[^A-Za-z0-9._-]/g, '_') || 'namespace';
  return `attachment; filename="${name}-export.${extension}"`;
}

function badRequest(res: Response, message: string): void {
  res.status(400).json({ error: 'bad_request', message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value);
}

function installExports(router: IRouter, service: MemoryService): void {
  router.get(
    '/memories/export/:namespace',
    guarded({ scope: READ, namespace: pathNamespace }, async (req, res, caller) => {
      const namespace = pathNamespace(req);
      const portable = await service.exportNamespace(namespace);
      // The checksum covers the relations, so a relation into another
      // namespace cannot be left out for a bound token.
      const ends = portable.relations.flatMap((relation) => [relation.fromMemory.namespace, relation.toMemory.namespace]);
      if (!within(caller, ends)) {
        denyNamespace(res);
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', attachment(namespace, 'json'));
      res.json(portable);
    }),
  );

  // ?format=binary gives MessagePack, ?encrypt=true AES-256-GCM with the
  // password from the X-PMF-Password header.
  router.get(
    '/memories/export/:namespace/pmf',
    guarded({ scope: READ, namespace: pathNamespace }, async (req, res, caller) => {
      const namespace = pathNamespace(req);
      const binary = req.query['format'] === 'binary';
      const encrypt = req.query['encrypt'] === 'true';
      // Never from the query string: it would end up in request logs.
      const password = req.header('x-pmf-password');

      const pmf = await service.exportNamespacePMF(namespace, {
        includeEmbeddings: req.query['embeddings'] === 'true',
        nodeId: req.query['nodeId'] as string | undefined,
        exportedBy: req.query['exportedBy'] as string | undefined,
      });
      if (!within(caller, pmf.relations.flatMap((relation) => [relation.fromNs, relation.toNs]))) {
        denyNamespace(res);
        return;
      }

      let payload: Buffer | object = pmf;
      let contentType = 'application/vnd.novacortex.pmf+json';
      let extension = 'pmf.json';
      if (binary) {
        payload = Buffer.from(encodePmfBinary(pmf));
        contentType = 'application/x-msgpack';
        extension = 'pmf.msgpack';
      }
      if (encrypt) {
        if (!password) {
          badRequest(res, 'encrypt=true requires the X-PMF-Password header');
          return;
        }
        const plaintext = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(pmf));
        payload = await encryptPmf(plaintext, password);
        contentType = 'application/octet-stream';
        extension = `${extension}.enc`;
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', attachment(namespace, extension));
      if (Buffer.isBuffer(payload)) res.send(payload);
      else res.json(payload);
    }),
  );

  // ?since=ISO: memories created at or after that time.
  router.get(
    '/memories/export/:namespace/diff',
    guarded({ scope: READ, namespace: pathNamespace }, async (req, res) => {
      const sinceRaw = req.query['since'] as string | undefined;
      const since = sinceRaw ? new Date(sinceRaw) : new Date(0);
      if (Number.isNaN(since.getTime())) {
        badRequest(res, 'invalid `since` timestamp (use ISO 8601)');
        return;
      }
      res.json(await service.exportNamespaceDiff(pathNamespace(req), since));
    }),
  );

  // NDJSON, one memory per line, in pages ordered by memory id. Superseded
  // memories are included, as in the other exports.
  router.get(
    '/memories/export/:namespace/stream',
    guarded({ scope: READ, namespace: pathNamespace }, async (req, res) => {
      const namespace = pathNamespace(req);
      res.setHeader('Content-Type', 'application/x-ndjson');
      res.setHeader('Content-Disposition', attachment(namespace, 'ndjson'));

      let aborted = false;
      res.on('close', () => {
        aborted = true;
      });

      const pageSize = 200;
      let afterId: string | undefined;
      try {
        for (;;) {
          if (aborted) return;
          const batch = await service.listMemoriesById({ namespace, afterId, limit: pageSize, includeInvalidated: true });
          for (const memory of batch) {
            if (aborted) return;
            // Wait for the client, so a slow one cannot make the process buffer the namespace.
            if (!res.write(`${JSON.stringify(memory)}\n`)) {
              await new Promise<void>((resolve) => res.once('drain', () => resolve()));
            }
          }
          if (batch.length < pageSize) break;
          afterId = batch[batch.length - 1]!.id.id;
        }
        res.end();
      } catch (error) {
        // The headers are out. Cut the connection so the client sees a broken stream, not a short one.
        if (res.headersSent) {
          res.destroy(error as Error);
          return;
        }
        throw error;
      }
    }),
  );
}

/** Namespaces a JSON export body writes to, for the auth chain. */
function portableNamespaces(req: Request): string[] {
  const body = req.body as unknown;
  if (!isRecord(body)) return [];
  const names = new Set<string>();
  const memories = Array.isArray(body['memories']) ? body['memories'] : [];
  for (const memory of memories) {
    const id = isRecord(memory) ? memory['id'] : undefined;
    const namespace = isRecord(id) ? id['namespace'] : undefined;
    names.add(typeof namespace === 'string' ? namespace : '');
  }
  const relations = Array.isArray(body['relations']) ? body['relations'] : [];
  for (const relation of relations) {
    for (const end of ['fromMemory', 'toMemory']) {
      const id = isRecord(relation) ? relation[end] : undefined;
      const namespace = isRecord(id) ? id['namespace'] : undefined;
      names.add(typeof namespace === 'string' ? namespace : '');
    }
  }
  return [...names];
}

interface TargetChoice {
  /** Target namespaces the request names, strongest first. */
  named: string[];
  /** Set when the query parameter is present but unusable. */
  invalid?: string;
}

/** The query parameter wins over the body field, the body field over the header. */
function namedTargets(req: Request): TargetChoice {
  const named: string[] = [];
  let invalid: string | undefined;
  const query = req.query['namespace'];
  if (query !== undefined) {
    if (typeof query === 'string' && query.length > 0) named.push(query);
    else invalid = 'the `namespace` parameter must be given once and must not be empty';
  }
  const field = bodyString(req, 'targetNamespace');
  if (field !== undefined) named.push(field);
  const header = req.header(TARGET_HEADER);
  if (header) named.push(header);
  return { named, ...(invalid ? { invalid } : {}) };
}

type DecodedPmf = { pmf: PortableMemoryFormat } | { message: string };

async function decodePmfBody(req: Request): Promise<DecodedPmf> {
  let candidate: unknown;
  if (Buffer.isBuffer(req.body)) {
    let bytes: Uint8Array = req.body;
    if (isEncryptedPmf(bytes)) {
      const password = req.header('x-pmf-password');
      if (!password) return { message: 'encrypted PMF requires the X-PMF-Password header' };
      try {
        bytes = await decryptPmf(bytes, password);
      } catch {
        return { message: 'PMF decryption failed (wrong password or corrupt data)' };
      }
    }
    try {
      candidate = decodePmfBinary(bytes);
    } catch {
      try {
        candidate = JSON.parse(Buffer.from(bytes).toString('utf8'));
      } catch {
        return { message: 'could not decode PMF body (expected MessagePack or JSON)' };
      }
    }
  } else {
    const body = isRecord(req.body) ? req.body : {};
    candidate = body['pmf'] ?? body['data'] ?? body;
  }
  if (
    !isRecord(candidate)
    || !isRecord(candidate['header'])
    || !isRecord(candidate['header']['integrity'])
    || !Array.isArray(candidate['memories'])
    || !Array.isArray(candidate['relations'])
    || !candidate['memories'].every((entry) => isRecord(entry) && isRecord(entry['metadata']))
    || !candidate['relations'].every(isRecord)
  ) {
    return {
      message: 'Body must be a PMF document (with a header), or { pmf | data, targetNamespace }, or a binary/encrypted PMF.',
    };
  }
  return { pmf: candidate as unknown as PortableMemoryFormat };
}

/** Namespaces a PMF document writes to when the request names no target. */
function pmfNamespaces(pmf: PortableMemoryFormat): string[] {
  const names = new Set<string>();
  for (const entry of pmf.memories) names.add(typeof entry.namespace === 'string' ? entry.namespace : '');
  for (const relation of pmf.relations) {
    names.add(typeof relation.fromNs === 'string' ? relation.fromNs : '');
    names.add(typeof relation.toNs === 'string' ? relation.toNs : '');
  }
  return [...names];
}

function isPortable(body: unknown): body is PortableMemory {
  return isRecord(body)
    && Array.isArray(body['relations'])
    && body['relations'].every(isRecord)
    && Array.isArray(body['memories'])
    && body['memories'].every((memory) => isRecord(memory) && isRecord(memory['id']) && isRecord(memory['metadata']));
}

function installImports(router: IRouter, runtime: MemoryRuntime): void {
  const { service } = runtime;

  router.post(
    '/memories/import',
    guarded({ scope: WRITE, namespace: portableNamespaces }, async (req, res) => {
      const portable = req.body as unknown;
      if (!isPortable(portable)) {
        badRequest(res, 'Body must be a JSON export with `memories`, `relations` and `checksum`.');
        return;
      }
      // Every namespace is reserved before the first write: the import is stored as a whole or refused.
      const written = portable.memories.map((memory) => memory.id.namespace || 'default');
      res.json(await service.withNamespacesHeld(written, () => service.importMemories(portable)));
    }),
  );

  // JSON: a PMF document, or { pmf | data, targetNamespace }. Binary: MessagePack,
  // optionally encrypted, with the password in X-PMF-Password. The target
  // namespace comes from ?namespace=, then the body field, then the header
  // X-PMF-Target-Namespace, and last from the document itself.
  router.post(
    '/memories/import/pmf',
    guarded({ scope: WRITE, namespace: (req) => namedTargets(req).named }, async (req, res, caller: Caller) => {
      const choice = namedTargets(req);
      if (choice.invalid) {
        badRequest(res, choice.invalid);
        return;
      }
      const decoded = await decodePmfBody(req);
      if ('message' in decoded) {
        badRequest(res, decoded.message);
        return;
      }
      const { pmf } = decoded;
      const target = choice.named[0] ?? undefined;
      const written = target ? [target] : pmfNamespaces(pmf);
      if (!within(caller, written)) {
        denyNamespace(res);
        return;
      }
      // The core reserves the namespaces the import writes to before its first write, as above.
      res.json(await service.importFromPMF(pmf, target ? { targetNamespace: target } : {}));
    }),
  );

  // Migration from v1: the records keep their ids and timestamps. It writes to
  // every namespace the document names, so it is an instance-wide route.
  router.post(
    '/memories/import/legacy',
    guarded({ scope: 'admin:*' }, async (req, res, caller: Caller) => {
      if (!requireUnscoped(caller, res)) return;
      const decoded = await decodePmfBody(req);
      if ('message' in decoded) {
        badRequest(res, decoded.message);
        return;
      }
      try {
        res.json(await importLegacyPmf(runtime, decoded.pmf));
      } catch (error) {
        if (!(error instanceof LegacyImportError)) throw error;
        res.status(error.status).json({ error: error.status === 409 ? 'conflict' : 'bad_request', message: error.message });
      }
    }),
  );
}

/** Must be installed before the memory routes: `/memories/:namespace/:id` would match `/memories/export/x`. */
export function installPmfRoutes(router: IRouter, runtime: MemoryRuntime): void {
  installExports(router, runtime.service);
  installImports(router, runtime);
}
