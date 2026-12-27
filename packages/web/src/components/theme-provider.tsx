"use client";

import * as React from "react";
import { DARK_SCHEME_QUERY, THEME_STORAGE_KEY, type Design, type ThemeChoice } from "@/lib/theme";

export type { Design, ThemeChoice };

type ThemeProviderState = {
  /** The look on screen, with "system" already resolved. */
  design: Design;
  /** What the user picked. */
  choice: ThemeChoice;
  setDesign: (choice: ThemeChoice) => void;
};

const ThemeProviderContext = React.createContext<ThemeProviderState | undefined>(undefined);

export const designs: { id: Design; name: string; description: string }[] = [
  { id: "dark", name: "Dark", description: "Light text on a dark background" },
  { id: "light", name: "Light", description: "Dark text on a light background" },
];

/** A choice the browser refused to store. It holds until the page is closed. */
let unsavedChoice: ThemeChoice | undefined;

function readChoice(): ThemeChoice {
  if (unsavedChoice) return unsavedChoice;
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "dark" || stored === "light" ? stored : "system";
  } catch {
    return "system";
  }
}

function readDesign(): Design {
  const choice = readChoice();
  if (choice !== "system") return choice;
  return window.matchMedia(DARK_SCHEME_QUERY).matches ? "dark" : "light";
}

const listeners = new Set<() => void>();
let systemScheme: MediaQueryList | undefined;

/**
 * The class follows the store and not a render: while React hydrates, the
 * rendered design is still the one of the server, and an effect would undo
 * what the script in the document head has set.
 */
function publish() {
  const design = readDesign();
  document.documentElement.classList.remove("dark", "light");
  document.documentElement.classList.add(design);
  listeners.forEach((listener) => listener());
}

function watch() {
  systemScheme = window.matchMedia(DARK_SCHEME_QUERY);
  systemScheme.addEventListener("change", publish);
  window.addEventListener("storage", publish);
}

function unwatch() {
  systemScheme?.removeEventListener("change", publish);
  window.removeEventListener("storage", publish);
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) watch();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) unwatch();
  };
}

function setDesign(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, choice);
    unsavedChoice = undefined;
  } catch {
    unsavedChoice = choice;
  }
  publish();
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const design = React.useSyncExternalStore<Design>(subscribe, readDesign, () => "dark");
  const choice = React.useSyncExternalStore<ThemeChoice>(subscribe, readChoice, () => "system");
  const value = React.useMemo(() => ({ design, choice, setDesign }), [design, choice]);

  return <ThemeProviderContext.Provider value={value}>{children}</ThemeProviderContext.Provider>;
}

export function useTheme() {
  const context = React.useContext(ThemeProviderContext);
  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}
