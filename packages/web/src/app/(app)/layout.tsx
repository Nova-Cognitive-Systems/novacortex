import { AppHeader } from "@/components/app-header";
import { Sidebar } from "@/components/sidebar";

export default function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-dvh">
      <a
        href="#main-content"
        className="fixed left-2 top-1.5 z-50 flex h-11 -translate-y-16 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground focus:translate-y-0"
      >
        Skip to main content
      </a>
      <AppHeader />
      <div className="flex">
        <Sidebar />
        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 scroll-mt-14 wrap-break-word outline-none">
          <div className="container mx-auto p-4 lg:p-6">{children}</div>
        </main>
      </div>
    </div>
  );
}
