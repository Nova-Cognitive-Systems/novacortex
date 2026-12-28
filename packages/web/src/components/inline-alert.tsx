import type { ReactNode } from "react";
import { CircleAlert, Info } from "lucide-react";
import { cn } from "@/lib/utils";

interface InlineAlertProps {
  variant?: "info" | "error";
  children: ReactNode;
  /** Takes the place of the icon of the variant, for example a spinner. */
  icon?: ReactNode;
  /** A control next to the message, for example a retry button. */
  action?: ReactNode;
  id?: string;
  className?: string;
}

/** A message next to the thing it is about. An error interrupts a screen reader, an info waits. */
export function InlineAlert({ variant = "info", children, icon, action, id, className }: InlineAlertProps) {
  const isError = variant === "error";
  const Icon = isError ? CircleAlert : Info;

  return (
    <div
      id={id}
      role={isError ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 rounded-md px-3 py-2 text-sm",
        isError ? "bg-destructive-tint text-destructive" : "bg-accent-tint text-primary",
        className
      )}
    >
      {icon ?? <Icon aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />}
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {action}
    </div>
  );
}
