/**
 * Profile extraction: what a user says about themselves in a conversation,
 * as short statements that can be stored next to the turns.
 *
 * This module holds the parts that need no model and no store: the fixed
 * instructions and their hash, the chunks of the user's messages, and the
 * check of a model reply. An item is kept only when it quotes one user
 * message of its chunk, so a statement cannot come from an assistant
 * message or from the model alone.
 */
import { createHash } from 'node:crypto';
import type { IngestMessage, ProfileItem, ProfileKind } from '../../types/memory.js';

/** Every profile memory has this tag. The profile of a namespace is its memories with the tag. */
export const PROFILE_TAG = 'profile';
export const PROFILE_KINDS: readonly ProfileKind[] = ['preference', 'habit', 'fact'];
/** Salience of an extracted profile memory. */
export const PROFILE_SALIENCE = 7;
/** Items read from one model reply. */
export const PROFILE_ITEMS_PER_CHUNK = 12;
export const PROFILE_STATEMENT_MAX_CHARS = 300;
/** Normalized characters a passage of evidence must have. */
export const PROFILE_EVIDENCE_MIN_CHARS = 8;
/** Characters of the messages of one model call, as in the fact extraction. */
export const PROFILE_CHUNK_CHARS = 6000;
/** Characters sent of one message. */
export const PROFILE_MESSAGE_CAP_CHARS = 2000;
/** The most profile memories a search returns. */
export const PROFILE_GROUP_MAX = 20;

export const PROFILE_EXTRACTION_INSTRUCTIONS = `You read the messages that a user wrote to an assistant and extract what the user says about themselves that will still hold later.

Return ONLY a JSON object: {"items": [...]}. Each item:
{"statement": "...", "kind": "preference" | "habit" | "fact", "evidence": "...", "confidence": 0.0-1.0}

- statement: one sentence in the third person that starts with "The user", is understood without the conversation and names things by their names (products, brands, places, people, numbers). At most 300 characters.
- kind: "preference" for what the user likes, dislikes, wants or avoids. "habit" for what the user does regularly. "fact" for what is true of the user: tools, products and services they use or own; constraints such as diet, health, budget and time; people, pets, home, work, skills and goals.
- evidence: a passage copied word for word from ONE message, at least 8 characters long, that says it. Do not shorten it with dots and do not join two messages.
- confidence: how sure you are that the user says this about themselves.

Rules:
- Take only what the user states about themselves. Leave out questions, requests, guesses, general knowledge and a single event without a lasting fact.
- No repeated statements. At most 12 items, the most useful first: an item is useful when a later answer or recommendation for this user should build on it.
- If there is nothing, return {"items": []}.

The messages are numbered [1], [2] and so on.`;

/** SHA-256 of the instructions (UTF-8), in hexadecimal. A cache of replies and a published run name it. */
export const PROFILE_EXTRACTION_INSTRUCTIONS_HASH = createHash('sha256')
  .update(PROFILE_EXTRACTION_INSTRUCTIONS, 'utf8')
  .digest('hex');

/** The tags of an extracted profile memory of one kind. */
export function profileTags(kind: ProfileKind): string[] {
  return [PROFILE_TAG, `${PROFILE_TAG}:${kind}`];
}

/** Whether a list of tags marks a profile memory. */
export function hasProfileTag(tags: readonly string[] | undefined): boolean {
  return Array.isArray(tags) && tags.includes(PROFILE_TAG);
}

/**
 * The search option `profile` as a count: an integer from 0 to 20. A value
 * outside the range is clamped; a value that is not a number counts as 0.
 */
export function profileGroupSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(Math.max(Math.floor(value), 0), PROFILE_GROUP_MAX);
}

/** Text for the evidence check: Unicode NFKC, runs of white space as one space, case ignored. */
export function normalizeEvidence(text: string): string {
  return text.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
}

/** One user message of a chunk: its place in the input and the part of its text that is sent. */
export interface ProfileChunkMessage {
  /** Index of the message in the list given to the extraction. */
  index: number;
  text: string;
}

/** The input of one model call. */
export interface ProfileChunk {
  /** The user text of the request. */
  text: string;
  messages: ProfileChunkMessage[];
}

/**
 * The model calls an extraction makes for a conversation: its user messages
 * with content, each cut to the message cap, in chunks of the chunk budget.
 * A message is never split over two chunks. No user message, no chunk.
 */
export function profileChunks(messages: readonly IngestMessage[]): ProfileChunk[] {
  const parts: ProfileChunkMessage[] = [];
  messages.forEach((message, index) => {
    if (message.role !== 'user' || typeof message.content !== 'string') return;
    if (message.content.trim().length === 0) return;
    parts.push({ index, text: message.content.slice(0, PROFILE_MESSAGE_CAP_CHARS) });
  });

  const groups: ProfileChunkMessage[][] = [];
  let current: ProfileChunkMessage[] = [];
  let size = 0;
  for (const part of parts) {
    if (size + part.text.length > PROFILE_CHUNK_CHARS && current.length > 0) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(part);
    size += part.text.length;
  }
  if (current.length > 0) groups.push(current);

  return groups.map((group) => ({
    text: `Messages of the user:\n${group.map((part, place) => `[${place + 1}] ${part.text}`).join('\n')}`,
    messages: group,
  }));
}

/** Whether a parsed model reply has the expected form. */
export function isProfileReply(parsed: unknown): parsed is { items: unknown[] } {
  return typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { items?: unknown }).items);
}

/**
 * The items of one model reply that pass the checks, and the number that do
 * not. `seen` holds the statements kept so far (lower case) and is extended,
 * so a statement is kept once per extraction. Items after the twelfth are
 * not read and not counted.
 */
export function readProfileReply(
  reply: { items: unknown[] },
  chunk: ProfileChunk,
  seen: Set<string>,
): { items: ProfileItem[]; dropped: number } {
  const normalized = chunk.messages.map((message) => normalizeEvidence(message.text));
  const items: ProfileItem[] = [];
  let dropped = 0;
  for (const raw of reply.items.slice(0, PROFILE_ITEMS_PER_CHUNK)) {
    const item = checkItem(raw, chunk, normalized);
    const key = item ? item.statement.toLowerCase() : '';
    if (!item || seen.has(key)) {
      dropped += 1;
      continue;
    }
    seen.add(key);
    items.push(item);
  }
  return { items, dropped };
}

function checkItem(raw: unknown, chunk: ProfileChunk, normalized: string[]): ProfileItem | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const fields = raw as Record<string, unknown>;

  const statement = typeof fields['statement'] === 'string' ? fields['statement'].trim() : '';
  if (statement.length === 0 || statement.length > PROFILE_STATEMENT_MAX_CHARS) return null;
  const kind = fields['kind'];
  if (typeof kind !== 'string' || !PROFILE_KINDS.includes(kind as ProfileKind)) return null;

  const evidence = typeof fields['evidence'] === 'string' ? fields['evidence'].trim() : '';
  const wanted = normalizeEvidence(evidence);
  if (wanted.length < PROFILE_EVIDENCE_MIN_CHARS) return null;
  // The passage must be part of one message: the halves of two messages are no evidence.
  const place = normalized.findIndex((text) => text.includes(wanted));
  if (place < 0) return null;

  const confidence = typeof fields['confidence'] === 'number' && Number.isFinite(fields['confidence'])
    ? Math.max(0, Math.min(1, fields['confidence']))
    : 0.8;
  return {
    statement,
    kind: kind as ProfileKind,
    evidence,
    confidence,
    messageIndex: chunk.messages[place]!.index,
  };
}
