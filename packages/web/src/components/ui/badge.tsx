import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-border bg-secondary text-secondary-foreground",
        destructive: "border-transparent bg-destructive-tint text-destructive",
        outline: "border-border text-foreground",
        episodic: "border-transparent bg-memory-episodic-tint text-memory-episodic",
        semantic: "border-transparent bg-memory-semantic-tint text-memory-semantic",
        procedural: "border-transparent bg-memory-procedural-tint text-memory-procedural",
        working: "border-transparent bg-memory-working-tint text-memory-working",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
