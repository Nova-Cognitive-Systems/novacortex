import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

interface ListRowProps {
  title: ReactNode;
  description?: ReactNode;
  /** An icon or a badge before the text. */
  leading?: ReactNode;
  /** Values or controls after the text. */
  trailing?: ReactNode;
  /** Makes the row a link. Controls in `trailing` keep their own target. */
  href?: string;
  /** Makes the name and the description one button. Controls in `trailing` stay separate. */
  onClick?: () => void;
  className?: string;
}

function RowText({ title, description, href }: { title: ReactNode; description?: ReactNode; href?: string }) {
  return (
    <>
      <div className="truncate text-sm font-medium">
        {href ? (
          <Link
            href={href}
            className="outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:outline-ring"
          >
            {title}
          </Link>
        ) : (
          title
        )}
      </div>
      {description && <div className="truncate text-sm text-muted-foreground">{description}</div>}
    </>
  );
}

/** One entry of a list. */
export function ListRow({ title, description, leading, trailing, href, onClick, className }: ListRowProps) {
  return (
    <div
      className={cn(
        "relative flex min-h-11 items-center gap-3 rounded-md px-3 py-2",
        (href || onClick) && "transition-colors hover:bg-secondary",
        className
      )}
    >
      {leading && <div className="shrink-0">{leading}</div>}
      <div className="min-w-0 flex-1">
        {onClick ? (
          <button
            type="button"
            onClick={onClick}
            className="flex min-h-11 w-full flex-col justify-center rounded-md text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
          >
            <RowText title={title} description={description} />
          </button>
        ) : (
          <RowText title={title} description={description} href={href} />
        )}
      </div>
      {trailing && <div className="relative flex shrink-0 items-center gap-2">{trailing}</div>}
    </div>
  );
}
