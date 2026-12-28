"use client";

import { useId } from "react";
import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useTheme, type ThemeChoice } from "@/components/theme-provider";
import { cn } from "@/lib/utils";

const options: { value: ThemeChoice; label: string; icon: LucideIcon }[] = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** Segmented control. The radio buttons give it the arrow keys and the checked state. */
export function ThemeSwitcher({ className }: { className?: string }) {
  const name = useId();
  const { choice, setDesign } = useTheme();

  return (
    <fieldset className={cn("flex min-w-0 rounded-lg border bg-background p-0.5", className)}>
      <legend className="sr-only">Theme</legend>
      {options.map(({ value, label, icon: Icon }) => (
        <label
          key={value}
          className="relative flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground has-checked:bg-accent-tint has-checked:text-primary has-checked:ring-1 has-checked:ring-inset has-checked:ring-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring max-lg:min-h-11"
        >
          <input
            type="radio"
            name={name}
            value={value}
            checked={choice === value}
            onChange={() => setDesign(value)}
            className="absolute inset-0 cursor-pointer appearance-none rounded-md outline-none"
          />
          <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />
          {label}
        </label>
      ))}
    </fieldset>
  );
}
