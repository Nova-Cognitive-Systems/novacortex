"use client";

import * as React from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ToastVariant = "info" | "error";

export interface ToastInput {
  message: string;
  variant?: ToastVariant;
}

interface ToastItem extends Required<ToastInput> {
  id: number;
}

interface ToastContextValue {
  toast: (input: string | ToastInput, variant?: ToastVariant) => void;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

const DISMISS_MS = 6000;

/** Non-blocking feedback that replaces the native alert dialog. The region never takes the focus. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const nextId = React.useRef(1);

  const dismiss = React.useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const toast = React.useCallback((input: string | ToastInput, variant: ToastVariant = "info") => {
    const next = typeof input === "string" ? { message: input, variant } : { variant: "info" as const, ...input };
    const id = nextId.current;
    nextId.current += 1;
    setItems((current) => [...current, { id, message: next.message, variant: next.variant ?? "info" }]);
    window.setTimeout(() => dismiss(id), DISMISS_MS);
  }, [dismiss]);

  const value = React.useMemo(() => ({ toast }), [toast]);
  const assertive = items.some((item) => item.variant === "error");

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live={assertive ? "assertive" : "polite"}
        aria-relevant="additions"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4"
      >
        {items.map((item) => (
          <div
            key={item.id}
            className={cn(
              "pointer-events-auto flex w-full max-w-md items-start gap-2 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-lg",
              item.variant === "error" ? "border-destructive/40" : "border-border"
            )}
          >
            <p className="min-w-0 flex-1 break-words py-1">{item.message}</p>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Dismiss"
              onClick={() => dismiss(item.id)}
            >
              <X aria-hidden className="h-4 w-4" />
            </Button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = React.useContext(ToastContext);
  if (!context) throw new Error("useToast requires ToastProvider");
  return context;
}
