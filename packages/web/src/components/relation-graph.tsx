"use client";

import { useEffect, useRef, useMemo, useCallback } from "react";
import dynamic from "next/dynamic";
import type { ForceGraphMethods, LinkObject, NodeObject } from "react-force-graph-2d";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/empty-state";
import type { Memory, MemoryRelation } from "@/types/memory";
import { RelationType } from "@/types/memory";
import { MEMORY_TYPE_CLASS, relationColour, typeColour, readToken, withAlpha } from "@/lib/graph-colors";

const RELATION_CLASS: Record<RelationType, string> = {
  [RelationType.CAUSES]: "bg-destructive",
  [RelationType.CAUSED_BY]: "bg-memory-working",
  [RelationType.RELATED_TO]: "bg-primary",
  [RelationType.CONTRADICTS]: "bg-destructive",
  [RelationType.SUPPORTS]: "bg-memory-semantic",
  [RelationType.SUPERSEDES]: "bg-memory-procedural",
  [RelationType.PART_OF]: "bg-memory-episodic",
  [RelationType.REFERENCES]: "bg-muted-foreground",
  [RelationType.TEMPORAL_BEFORE]: "bg-memory-working",
  [RelationType.TEMPORAL_AFTER]: "bg-memory-procedural",
};
import { useTheme } from "@/components/theme-provider";

// Dynamic import for react-force-graph-2d to avoid SSR issues
const ForceGraph2D = dynamic(() => import("react-force-graph-2d"), {
  ssr: false,
  loading: () => <Skeleton className="h-[400px] w-full" />,
});

interface RelationGraphProps {
  memories: Memory[];
  relations: MemoryRelation[];
  onNodeClick?: (memory: Memory) => void;
  width?: number;
  height?: number;
}

interface GraphNode {
  id: string;
  name: string;
  type: string;
  memory: Memory;
  val: number;
  x?: number;
  y?: number;
}

interface GraphLink {
  source: string;
  target: string;
  type: RelationType;
  strength: number;
}

const MEMORY_TYPES = ["episodic", "semantic", "procedural", "working"] as const;
const RELATION_TYPES = Object.values(RelationType);

export function RelationGraph({
  memories,
  relations,
  onNodeClick,
  width = 800,
  height = 400,
}: RelationGraphProps) {
  const { design } = useTheme();
  const graphRef = useRef<ForceGraphMethods | undefined>(undefined);

  const graphData = useMemo(() => {
    const nodes: GraphNode[] = memories.map((m) => ({
      id: `${m.id.namespace}:${m.id.id}`,
      name: m.content.slice(0, 50) + (m.content.length > 50 ? "..." : ""),
      type: m.memoryType,
      memory: m,
      val: m.metadata.salience,
    }));

    const nodeIds = new Set(nodes.map((n) => n.id));

    const links: GraphLink[] = relations
      .filter((r) => {
        const sourceId = `${r.fromMemory.namespace}:${r.fromMemory.id}`;
        const targetId = `${r.toMemory.namespace}:${r.toMemory.id}`;
        return nodeIds.has(sourceId) && nodeIds.has(targetId);
      })
      .map((r) => ({
        source: `${r.fromMemory.namespace}:${r.fromMemory.id}`,
        target: `${r.toMemory.namespace}:${r.toMemory.id}`,
        type: r.relationType,
        strength: r.strength,
      }));

    return { nodes, links };
  }, [memories, relations]);

  const handleNodeClick = useCallback(
    (nodeData: NodeObject) => {
      const node = nodeData as GraphNode;
      if (onNodeClick && node.memory) {
        onNodeClick(node.memory);
      }
    },
    [onNodeClick]
  );

  const nodeCanvasObject = useCallback(
    (nodeData: NodeObject, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const node = nodeData as GraphNode;
      const label = node.name;
      const fontSize = 12 / globalScale;
      ctx.font = `${fontSize}px Sans-Serif`;
      const textWidth = ctx.measureText(label).width;
      const size = Math.sqrt(node.val) * 5;
      const x = node.x ?? 0;
      const y = node.y ?? 0;

      // Node circle
      ctx.beginPath();
      ctx.arc(x, y, size, 0, 2 * Math.PI, false);
      ctx.fillStyle = typeColour(node.type);
      ctx.fill();
      ctx.strokeStyle = readToken("--nc-label");
      ctx.lineWidth = 1 / globalScale;
      ctx.stroke();

      // Label background
      ctx.fillStyle = withAlpha(readToken("--nc-bg"), 0.7);
      ctx.fillRect(
        x - textWidth / 2 - 2,
        y + size + 2,
        textWidth + 4,
        fontSize + 2
      );

      // Label text
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillStyle = readToken("--nc-label");
      ctx.fillText(label, x, y + size + 3);
      void design;
    },
    [design]
  );

  const linkCanvasObject = useCallback(
    (link: LinkObject, ctx: CanvasRenderingContext2D) => {
      const start = link.source;
      const end = link.target;
      if (typeof start !== "object" || start === null || typeof end !== "object" || end === null) return;
      if (start.x == null || end.x == null) return;

      ctx.beginPath();
      ctx.moveTo(start.x, start.y ?? 0);
      ctx.lineTo(end.x, end.y ?? 0);
      ctx.strokeStyle = relationColour((link as GraphLink).type);
      ctx.lineWidth = (link as GraphLink).strength * 2;
      ctx.stroke();
      void design;
    },
    [design]
  );

  useEffect(() => {
    if (graphRef.current) {
      graphRef.current.d3Force("charge")?.strength(-200);
      graphRef.current.d3Force("link")?.distance(100);
    }
  }, []);

  if (memories.length === 0) {
    return (
      <EmptyState
        title="No memories to visualize"
        description="Create memories to see their relations."
        size="sm"
      />
    );
  }

  return (
    <div className="rounded-lg border bg-card">
      <ForceGraph2D
        ref={graphRef}
        graphData={graphData}
        width={width}
        height={height}
        nodeCanvasObject={nodeCanvasObject}
        linkCanvasObject={linkCanvasObject}
        onNodeClick={handleNodeClick}
        nodeRelSize={6}
        linkDirectionalParticles={2}
        linkDirectionalParticleSpeed={0.005}
        backgroundColor="transparent"
        cooldownTicks={100}
      />
    </div>
  );
}

export function RelationGraphCard({
  memories,
  relations,
  onNodeClick,
  title = "Memory Relations",
}: RelationGraphProps & { title?: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <RelationGraph
          memories={memories}
          relations={relations}
          onNodeClick={onNodeClick}
        />
        <div className="mt-4 flex flex-wrap gap-4">
          <div className="text-sm">
            <span className="font-medium">Node Colors:</span>
            <div className="mt-1 flex flex-wrap gap-2">
              {MEMORY_TYPES.map((type) => (
                <span key={type} className="flex items-center gap-1">
                  <span className={`inline-block h-3 w-3 rounded-full ${MEMORY_TYPE_CLASS[type]}`} />
                  <span className="text-xs">{type}</span>
                </span>
              ))}
            </div>
          </div>
          <div className="text-sm">
            <span className="font-medium">Link Colors:</span>
            <div className="mt-1 flex flex-wrap gap-2">
              {RELATION_TYPES.slice(0, 5).map((type) => (
                <span key={type} className="flex items-center gap-1">
                  <span className={`inline-block h-2 w-4 ${RELATION_CLASS[type]}`} />
                  <span className="text-xs">{type.replace("_", " ")}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
