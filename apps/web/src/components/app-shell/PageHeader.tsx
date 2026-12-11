import { Effect } from "effect";
import { type ReactNode, useState } from "react";
import { inNextFrame, listen, useScoped } from "@/lib/scoped";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  leading?: ReactNode;
  title?: ReactNode;
}

export function PageHeader({
  actions,
  children,
  className,
  leading,
  title,
}: PageHeaderProps) {
  const hasSearchSlot = children !== null && children !== undefined;
  const [scrolled, setScrolled] = useState(false);
  useScoped(() => {
    const update = () => setScrolled(window.scrollY > 4);
    // Read once the new page has painted: reading the scroll position as it
    // mounts made the browser lay the whole page out early, inside the
    // click that opened it.
    return listen(window, "scroll", update, { passive: true }).pipe(
      Effect.andThen(inNextFrame(() => setTimeout(update))),
      Effect.tap((afterPaint) => Effect.sync(afterPaint))
    );
  }, []);

  return (
    <div
      className={cn(
        "bg-background/85 data-[scrolled]:border-border sticky top-0 z-20 -mx-4 mb-3 border-b border-transparent px-4 backdrop-blur-md transition-colors duration-150",
        className
      )}
      data-page-header=""
      data-scrolled={scrolled || undefined}
    >
      {/* With a search on wide screens: title on the left, the search in a
          fixed middle slot, actions on the right, so the search sits in the
          same place on every page. Without one, or on phones, the pieces
          share one row and the title takes the room it needs. */}
      <div
        className={cn(
          "relative flex h-13 items-center gap-2",
          hasSearchSlot &&
            "sm:grid sm:grid-cols-[minmax(6rem,1fr)_minmax(0,36rem)_minmax(auto,1fr)] sm:gap-4"
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 max-sm:contents">
          {leading}
          {title}
        </div>
        {children}
        <div className="flex items-center justify-end gap-2 max-sm:contents">
          {actions}
        </div>
      </div>
    </div>
  );
}

export function PageTitle({
  children,
  className,
  count,
  icon,
  trailing,
}: {
  children: ReactNode;
  className?: string;
  count?: ReactNode;
  icon?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-2 pr-2 max-sm:flex-1",
        className
      )}
    >
      {icon}
      <h1 className="min-w-0 truncate text-sm font-medium" dir="auto">
        {children}
      </h1>
      {count !== undefined && count !== null && (
        <span className="text-muted-foreground shrink-0 text-sm tabular-nums">
          {count}
        </span>
      )}
      {trailing}
    </div>
  );
}
