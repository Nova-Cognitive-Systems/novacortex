import type { Metadata, Viewport } from "next";
import "./fonts.css";
import "./globals.css";
import { Providers } from "@/components/providers";
import { themeInitScript } from "@/lib/theme";

export const metadata: Metadata = {
  title: "NovaCortex — The Memory OS for AI Agents",
  description:
    "Graph-native, self-hosted AI memory layer. 90%+ token savings, PMF portable memory format, MCP built-in. Free and open source.",
  keywords: [
    "AI memory", "agent memory", "self-hosted AI", "MCP memory",
    "knowledge graph", "RAG memory layer", "mem0 alternative",
    "cognee alternative", "PMF portable memory",
  ],
  openGraph: {
    title: "NovaCortex — The Memory OS for AI Agents",
    description: "Graph-native persistent memory for Claude, GPT, and any MCP client. Self-hostable, free, open source.",
    type: "website",
  },
  twitter: { card: "summary_large_image" },
  robots: { index: true, follow: true },
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="font-sans antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
