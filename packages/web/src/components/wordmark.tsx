import Image from "next/image";
import { cn } from "@/lib/utils";

/** The mark and the name of the product. The only place that uses Chakra Petch. */
export function Wordmark({ size = "md", className }: { size?: "md" | "lg"; className?: string }) {
  const large = size === "lg";
  return (
    <span className={cn("inline-flex items-center gap-2.5 text-foreground", className)}>
      <Image
        src="/icon.svg"
        alt=""
        width={large ? 48 : 28}
        height={large ? 48 : 28}
        loading="eager"
        className={large ? "h-12 w-12" : "h-7 w-7"}
      />
      <span className={cn("font-wordmark font-semibold leading-none", large ? "text-3xl" : "text-xl")}>
        NovaCortex
      </span>
    </span>
  );
}
