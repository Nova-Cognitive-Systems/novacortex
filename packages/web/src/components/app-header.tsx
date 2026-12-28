import Link from "next/link";
import { MobileNav } from "@/components/sidebar";
import { ThemeSwitcher } from "@/components/theme-switcher";
import { Wordmark } from "@/components/wordmark";

/** The page scrolls below the header, so the glass has something to blur. */
export function AppHeader() {
  return (
    <header className="sticky top-0 z-40 flex h-14 items-center gap-1 border-b bg-glass px-2 backdrop-blur-xl lg:px-4">
      <MobileNav />
      <Link href="/dashboard" className="flex min-h-11 items-center rounded-md px-2">
        <Wordmark />
      </Link>
      <ThemeSwitcher className="ml-auto max-lg:hidden" />
    </header>
  );
}
