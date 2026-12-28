/**
 * Canvas colours of the relation graph. The values come from the token file
 * through the computed style, so a theme change reaches the canvas as well.
 */
import { RelationType } from "@/types/memory";

const TYPE_TOKEN: Record<string, string> = {
  episodic: "--nc-memory-episodic",
  semantic: "--nc-memory-semantic",
  procedural: "--nc-memory-procedural",
  working: "--nc-memory-working",
};

const RELATION_TOKEN: Record<RelationType, string> = {
  [RelationType.CAUSES]: "--nc-danger",
  [RelationType.CAUSED_BY]: "--nc-memory-working",
  [RelationType.RELATED_TO]: "--nc-accent",
  [RelationType.CONTRADICTS]: "--nc-danger",
  [RelationType.SUPPORTS]: "--nc-memory-semantic",
  [RelationType.SUPERSEDES]: "--nc-memory-procedural",
  [RelationType.PART_OF]: "--nc-memory-episodic",
  [RelationType.REFERENCES]: "--nc-label-2",
  [RelationType.TEMPORAL_BEFORE]: "--nc-memory-working",
  [RelationType.TEMPORAL_AFTER]: "--nc-memory-procedural",
};

export function readToken(name: string): string {
  if (typeof document === "undefined") return "transparent";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "transparent";
}

export function withAlpha(colour: string, alpha: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(colour)) return colour;
  const channel = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `${colour}${channel}`;
}

export function typeColour(type: string): string {
  return readToken(TYPE_TOKEN[type] ?? "--nc-label-2");
}

export function relationColour(type: RelationType | string): string {
  return readToken(RELATION_TOKEN[type as RelationType] ?? "--nc-label-2");
}

export const MEMORY_TYPE_CLASS: Record<string, string> = {
  episodic: "bg-memory-episodic",
  semantic: "bg-memory-semantic",
  procedural: "bg-memory-procedural",
  working: "bg-memory-working",
};
