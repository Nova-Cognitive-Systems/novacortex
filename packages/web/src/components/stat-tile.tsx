import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface StatTileProps {
  label: string;
  value: ReactNode;
  /** A line below the value, for example its unit or its share. */
  hint?: ReactNode;
  icon?: ReactNode;
  className?: string;
}

/** One number with its label. */
export function StatTile({ label, value, hint, icon, className }: StatTileProps) {
  return (
    <div className={cn("min-w-0 rounded-lg border bg-card p-4 text-card-foreground", className)}>
      <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span className="min-w-0 truncate">{label}</span>
        {icon && <span aria-hidden>{icon}</span>}
      </div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="mt-1 min-w-0 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}
