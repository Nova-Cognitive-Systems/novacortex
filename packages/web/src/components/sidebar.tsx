"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  LayoutDashboard,
  Database,
  Network,
  Settings,
  Menu,
  X,
  BookOpen,
  FolderTree,
  KeyRound,
  Cpu,
  LogOut,
} from "lucide-react";
import { clearAuthToken } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogOverlay, DialogPortal, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { Wordmark } from "@/components/wordmark";

const navItems = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/memories", label: "Memories", icon: Database },
  { href: "/knowledge", label: "Knowledge", icon: BookOpen },
  { href: "/graph", label: "Graph View", icon: Network },
  { href: "/namespaces", label: "Namespaces", icon: FolderTree },
  { href: "/agents", label: "Agents & Keys", icon: KeyRound },
  { href: "/processor", label: "Processor", icon: Cpu },
  { href: "/settings", label: "Settings", icon: Settings },
];

/** The width at which the sidebar replaces the drawer: the lg breakpoint of Tailwind. */
const SIDEBAR_QUERY = "(min-width: 64rem)";

function logout() {
  clearAuthToken();
  window.location.href = "/login";
}

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();

  return (
    <>
      <nav aria-label="Main" className="flex-1 space-y-1 overflow-y-auto p-3">
        {navItems.map(({ href, label, icon: Icon }) => {
          const isActive = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <Link
              key={href}
              href={href}
              onClick={onNavigate}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "flex h-9 items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors max-lg:min-h-11",
                isActive
                  ? "bg-accent-tint text-primary"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground"
              )}
            >
              <Icon aria-hidden className="h-4 w-4 shrink-0" />
              {label}
            </Link>
          );
        })}
      </nav>
      <div className="space-y-3 border-t p-3">
        <ThemeSwitcher className="lg:hidden" />
        <Button
          variant="ghost"
          className="w-full justify-start gap-3 px-3 text-muted-foreground"
          onClick={logout}
        >
          <LogOut aria-hidden className="h-4 w-4 shrink-0" />
          Log out
        </Button>
      </div>
    </>
  );
}

export function Sidebar() {
  return (
    <div className="sticky top-14 flex h-[calc(100dvh-3.5rem)] w-60 shrink-0 flex-col border-r bg-card max-lg:hidden">
      <Navigation />
    </div>
  );
}

/** The same navigation as a drawer, for screens without room for the sidebar. */
export function MobileNav() {
  const [open, setOpen] = useState(false);

  // An open drawer keeps the page behind it inert, also when the window grows and CSS hides the drawer.
  useEffect(() => {
    if (!open) return;
    const wide = window.matchMedia(SIDEBAR_QUERY);
    const close = () => setOpen(false);
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" className="lg:hidden">
          <Menu aria-hidden className="h-5 w-5" />
          <span className="sr-only">Open navigation</span>
        </Button>
      </DialogTrigger>
      <DialogPortal>
        <DialogOverlay className="lg:hidden" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r bg-card outline-none data-[state=open]:animate-slide-in lg:hidden"
        >
          <DialogTitle className="sr-only">Navigation</DialogTitle>
          <div className="flex h-14 shrink-0 items-center justify-between border-b pl-4 pr-2">
            <Wordmark />
            <DialogClose asChild>
              <Button variant="ghost" size="icon">
                <X aria-hidden className="h-5 w-5" />
                <span className="sr-only">Close navigation</span>
              </Button>
            </DialogClose>
          </div>
          <Navigation onNavigate={() => setOpen(false)} />
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}
