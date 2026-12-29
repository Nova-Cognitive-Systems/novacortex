/**
 * One-hop expansion over typed relations (`expandRelations`).
 *
 * The step runs on the page of a search, after the cut to `limit` and after
 * the neighbour turns. Its seeds are the ranked hits of the page. For each
 * seed it follows the typed relations to the memory at the other end and
 * appends that memory to the result. A linked memory is never a seed: one
 * hop only. It has no score, so it never takes the place of a ranked hit, and
 * a reranker never sees it.
 *
 * Namespace rule: a relation stores the namespace of each end, and nothing
 * keeps the two equal. This module follows a relation only when both ends
 * are in the namespace of the seed. The caller loads the linked memories
 * from that namespace only.
 *
 * The functions here decide which relations are followed, in which order,
 * and which memories are returned. They read nothing from the store.
 */
import {
  RelationType,
  type Memory,
  type MemoryRelation,
  type RelationExpansionVia,
  type SearchResult,
} from '../../types/memory.js';

/** Upper bound of `expandRelations`: linked memories per ranked hit. */
export const RELATION_EXPANSION_MAX_PER_SEED = 3;
/** Linked memories of one search, whatever the number of hits. */
export const RELATION_EXPANSION_MAX_TOTAL = 10;
/**
 * Candidates per linked memory that can be returned. A linked memory that is
 * missing or not current is skipped and the next relation of the seed takes
 * its place, so the step loads spare candidates: per seed it considers its
 * first `expandRelations` times this number of relations, in serving order.
 */
export const RELATION_EXPANSION_CANDIDATE_FACTOR = 3;
/**
 * Memories loaded for one search, in one lookup statement of the store. With
 * no candidate skipped, the seeds that fill this limit return
 * RELATION_EXPANSION_MAX_TOTAL linked memories.
 */
export const RELATION_EXPANSION_LOAD_MAX = RELATION_EXPANSION_MAX_TOTAL * RELATION_EXPANSION_CANDIDATE_FACTOR;

/**
 * Not followed. A superseded version is the business of `resolveToCurrent`
 * and `includeInvalidated`, and the other side of `same_as` is a duplicate
 * of the hit.
 */
const NOT_FOLLOWED: ReadonlySet<RelationType> = new Set([RelationType.SUPERSEDES, RelationType.SAME_AS]);

/** A memory a relation of a seed leads to. It is in the namespace of the seed. */
export interface RelationCandidate {
  memoryId: string;
  via: RelationExpansionVia;
}

export interface RelationExpansionPlan {
  /** Per seed, in rank order: its candidates in serving order. */
  seeds: RelationCandidate[][];
  /** Ids of the memories to load, each once. All are in the namespace of the seeds. */
  load: string[];
}

export interface RelationExpansionRules {
  /** Linked memories per seed: the value of relationExpansionCount. */
  perSeed: number;
  includeInvalidated?: boolean;
  asOf?: Date;
  explain?: boolean;
}

/**
 * The value of `expandRelations` as a count per seed: a whole number from 0
 * to RELATION_EXPANSION_MAX_PER_SEED. A value outside the range is clamped.
 * A value that is not a number counts as 0.
 */
export function relationExpansionCount(value: unknown): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0;
  return Math.min(Math.max(Math.floor(value), 0), RELATION_EXPANSION_MAX_PER_SEED);
}

/** The trace line of a linked memory. It names the hit and the relation and holds no content. */
export function relationExpansionTrace(via: RelationExpansionVia): string {
  return `linked to hit ${via.seedId} by a ${via.relationType} relation (${via.direction})`;
}

function strengthOf(relation: MemoryRelation): number {
  return Number.isFinite(relation.strength) ? relation.strength : 0;
}

/** `contradicts` first, then the stronger relation, then the lower relation id. */
function servingOrder(a: MemoryRelation, b: MemoryRelation): number {
  const conflictA = a.relationType === RelationType.CONTRADICTS ? 0 : 1;
  const conflictB = b.relationType === RelationType.CONTRADICTS ? 0 : 1;
  if (conflictA !== conflictB) return conflictA - conflictB;
  const byStrength = strengthOf(b) - strengthOf(a);
  if (byStrength !== 0) return byStrength;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The candidates of one seed, in serving order: the other end of every
 * relation that may be followed. A relation is followed in both directions,
 * and only when both of its ends are in `namespace`. A memory that several
 * relations of the seed reach is a candidate once, through the first of them.
 */
export function relationCandidates(
  namespace: string,
  seedId: string,
  relations: readonly MemoryRelation[],
): RelationCandidate[] {
  const candidates: RelationCandidate[] = [];
  const reached = new Set<string>();
  for (const relation of [...relations].sort(servingOrder)) {
    if (NOT_FOLLOWED.has(relation.relationType)) continue;
    const { fromMemory, toMemory } = relation;
    if (fromMemory.namespace !== namespace || toMemory.namespace !== namespace) continue;
    const outgoing = fromMemory.id === seedId;
    const incoming = toMemory.id === seedId;
    // Neither end is the seed, or both are: nothing to follow.
    if (outgoing === incoming) continue;
    const memoryId = outgoing ? toMemory.id : fromMemory.id;
    if (reached.has(memoryId)) continue;
    reached.add(memoryId);
    candidates.push({
      memoryId,
      via: { seedId, relationType: relation.relationType, direction: outgoing ? 'outgoing' : 'incoming' },
    });
  }
  return candidates;
}

/**
 * Which memories to load for the seeds of a page.
 *
 * `seedIds` are the ranked hits of the page that are in `namespace`, in rank
 * order. `relations` holds the relations of each seed. `present` holds the
 * ids of the memories of `namespace` that the result already has: the
 * ranked hits and the neighbour turns. `perSeed` is the value of
 * relationExpansionCount.
 *
 * The plan is bounded: per seed `perSeed` times
 * RELATION_EXPANSION_CANDIDATE_FACTOR candidates, in total
 * RELATION_EXPANSION_LOAD_MAX memories. Seeds are planned in rank order.
 */
export function planRelationExpansion(
  namespace: string,
  seedIds: readonly string[],
  relations: ReadonlyMap<string, readonly MemoryRelation[]>,
  present: ReadonlySet<string>,
  perSeed: number,
): RelationExpansionPlan {
  const window = perSeed * RELATION_EXPANSION_CANDIDATE_FACTOR;
  const seeds: RelationCandidate[][] = [];
  const load = new Set<string>();
  for (const seedId of seedIds) {
    const candidates: RelationCandidate[] = [];
    for (const candidate of relationCandidates(namespace, seedId, relations.get(seedId) ?? [])) {
      if (candidates.length >= window) break;
      if (present.has(candidate.memoryId)) continue;
      // Past the load limit a seed keeps the candidates an earlier seed already loads.
      if (!load.has(candidate.memoryId) && load.size >= RELATION_EXPANSION_LOAD_MAX) continue;
      load.add(candidate.memoryId);
      candidates.push(candidate);
    }
    seeds.push(candidates);
  }
  return { seeds, load: [...load] };
}

/**
 * The linked memories of a plan, as results: seeds in rank order, per seed
 * at most `rules.perSeed`, in total at most RELATION_EXPANSION_MAX_TOTAL.
 *
 * `loaded` holds what the store returned for `plan.load`. A candidate is
 * skipped when its memory is missing, is of another namespace, was returned
 * for an earlier seed, or is not current: an invalidated memory is skipped
 * unless `includeInvalidated` or `asOf` is set, the rule of the neighbour
 * turns, and with `asOf` a memory created after that instant is skipped.
 */
export function linkedResults(
  namespace: string,
  plan: RelationExpansionPlan,
  loaded: readonly Memory[],
  rules: RelationExpansionRules,
): SearchResult[] {
  const byId = new Map<string, Memory>();
  for (const memory of loaded) {
    if (memory.id.namespace === namespace) byId.set(memory.id.id, memory);
  }
  const asOfMs = rules.asOf?.getTime();
  const results: SearchResult[] = [];
  const returned = new Set<string>();
  for (const candidates of plan.seeds) {
    let ofSeed = 0;
    for (const candidate of candidates) {
      if (results.length >= RELATION_EXPANSION_MAX_TOTAL) return results;
      if (ofSeed >= rules.perSeed) break;
      if (returned.has(candidate.memoryId)) continue;
      const memory = byId.get(candidate.memoryId);
      if (!memory) continue;
      if (memory.invalidatedAt && !rules.includeInvalidated && asOfMs === undefined) continue;
      if (asOfMs !== undefined && memory.createdAt.getTime() > asOfMs) continue;
      returned.add(candidate.memoryId);
      ofSeed += 1;
      results.push({
        memory,
        via: candidate.via,
        ...(rules.explain ? { trace: [relationExpansionTrace(candidate.via)] } : {}),
      });
    }
  }
  return results;
}
