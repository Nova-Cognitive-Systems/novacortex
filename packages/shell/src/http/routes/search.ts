/**
 * Search. `POST /search` takes a text `query` or a `vector`;
 * `POST /memories/search` takes a vector. Both need memories:read.
 */
import type { IRouter, Request } from 'express';
import { profileGroupSize, type MemoryService, type SearchResult } from '@novacortex/core';
import { bodyString, guarded, scopedNamespace, within, type Caller } from '../middleware/access.js';
import { visibleMemory } from './memories.js';
import { VectorSearchSchema } from './memory-schemas.js';

const READ = 'memories:read';

/**
 * Ranking steps may add neighbours of a hit, and `includeRelations` attaches edges that can
 * end elsewhere. A bound token gets only its own namespace back: hits and both ends of a relation.
 */
function visible(caller: Caller, results: SearchResult[]): SearchResult[] {
  return results
    .filter((result) => within(caller, [result.memory.id.namespace]))
    .map((result) => ({ ...result, memory: visibleMemory(caller, result.memory) }));
}

/**
 * The vector store searches one namespace. A search that names none covers
 * every stored namespace, as in v1.3.2: one search per namespace, merged by score.
 */
export async function acrossNamespaces(
  service: MemoryService,
  window: { limit?: unknown; offset?: unknown },
  search: (namespace: string, page: { limit: number; offset: number }) => Promise<SearchResult[]>,
): Promise<SearchResult[]> {
  const limit = typeof window.limit === 'number' && window.limit > 0 ? window.limit : 10;
  const offset = typeof window.offset === 'number' && window.offset > 0 ? window.offset : 0;
  const names = new Set([...(await service.getStats()).namespaces, 'default']);
  const found: SearchResult[] = [];
  for (const name of names) {
    found.push(...await search(name, { limit: offset + limit, offset: 0 }));
  }
  found.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return found.slice(offset, offset + limit);
}

export function installSearchRoutes(router: IRouter, service: MemoryService): void {
  const named = { scope: READ, namespace: (req: Request) => bodyString(req, 'namespace') };

  router.post(
    '/memories/search',
    guarded(named, async (req, res, caller) => {
      const parsed = VectorSearchSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation error', details: parsed.error.issues });
        return;
      }
      const namespace = scopedNamespace(caller, parsed.data.namespace) || undefined;
      const found = namespace
        ? await service.vectorSearch({ ...parsed.data, namespace })
        : await acrossNamespaces(service, parsed.data, (name, page) => (
          service.vectorSearch({ ...parsed.data, ...page, namespace: name })
        ));
      const results = visible(caller, found);
      res.json({ data: results, count: results.length });
    }),
  );

  // A text query is embedded by the server. Without an embedder the search
  // falls back to a substring match and says so in `mode`.
  router.post(
    '/search',
    guarded(named, async (req, res, caller) => {
      const body = (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {}) as
        Record<string, unknown>;
      const { vector, query, ...options } = body;

      if (typeof options['asOf'] === 'string' && options['asOf'].length > 0) {
        const asOf = new Date(options['asOf']);
        if (Number.isNaN(asOf.getTime())) {
          res.status(400).json({ error: 'bad_request', message: '`asOf` must be an ISO 8601 datetime.' });
          return;
        }
        options['asOf'] = asOf;
      }
      const namespace = scopedNamespace(caller, typeof options['namespace'] === 'string' ? options['namespace'] : undefined)
        || undefined;
      if (namespace === undefined) delete options['namespace'];
      else options['namespace'] = namespace;

      // A profile is the profile of one namespace, and its group has no
      // score by which the pages of several namespaces could be merged.
      if (!namespace && profileGroupSize(options['profile']) > 0) {
        res.status(400).json({
          error: 'bad_request',
          message: '`profile` needs one namespace: name a `namespace` in the request, or set `profile` to 0.',
        });
        return;
      }

      if (Array.isArray(vector) && vector.length > 0) {
        const found = namespace
          ? await service.vectorSearch({ ...options, vector: vector as number[] })
          : await acrossNamespaces(service, options, (name, page) => (
            service.vectorSearch({ ...options, ...page, vector: vector as number[], namespace: name })
          ));
        const results = visible(caller, found);
        res.json({ data: results, count: results.length, mode: 'vector' });
        return;
      }
      if (typeof query === 'string' && query.length > 0) {
        let found = await service.searchByText(query, options);
        // The substring fallback reads every namespace on its own. The ranked modes read one.
        if (!namespace && found.mode !== 'text') {
          const mode = found.mode;
          const merged = await acrossNamespaces(service, options, async (name, page) => (
            (await service.searchByText(query, { ...options, ...page, namespace: name })).results
          ));
          found = { results: merged, mode };
        }
        const results = visible(caller, found.results);
        res.json({ data: results, count: results.length, mode: found.mode });
        return;
      }
      res.status(400).json({
        error: 'bad_request',
        message: 'Provide either a `query` (text) or a `vector` (number[]) to search.',
      });
    }),
  );
}
