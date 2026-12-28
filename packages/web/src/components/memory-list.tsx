"use client";

import { memo, useMemo } from "react";
import { MemoryCard } from "./memory-card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyMemories, EmptySearchResults } from "@/components/empty-state";
import type { Memory } from "@/types/memory";

interface MemoryListProps {
  memories: Memory[];
  isLoading?: boolean;
  showNamespace?: boolean;
  /** Active search text. An empty result then uses the search empty state. */
  searchQuery?: string;
  /** True when a search or a filter is active. */
  filtered?: boolean;
  onClearSearch?: () => void;
}

// OPTIMIZATION: Memoized skeleton component to avoid recreation
const LoadingSkeleton = memo(function LoadingSkeleton() {
  return (
    <div className="space-y-4">
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} className="h-40 w-full" />
      ))}
    </div>
  );
});

/**
 * OPTIMIZATION: Wrapped with React.memo to prevent unnecessary re-renders
 */
export const MemoryList = memo(function MemoryList({
  memories,
  isLoading,
  showNamespace = true,
  searchQuery,
  filtered = false,
  onClearSearch,
}: MemoryListProps) {
  // OPTIMIZATION: Memoize the memory keys computation
  const memoryItems = useMemo(
    () =>
      memories.map((memory) => ({
        key: `${memory.id.namespace}:${memory.id.id}`,
        memory,
      })),
    [memories]
  );

  if (isLoading) {
    return <LoadingSkeleton />;
  }

  if (memories.length === 0) {
    if (filtered || searchQuery) {
      return <EmptySearchResults query={searchQuery} onClearSearch={onClearSearch} />;
    }
    return <EmptyMemories />;
  }

  return (
    <div className="space-y-4">
      {memoryItems.map(({ key, memory }) => (
        <MemoryCard key={key} memory={memory} showNamespace={showNamespace} />
      ))}
    </div>
  );
});
