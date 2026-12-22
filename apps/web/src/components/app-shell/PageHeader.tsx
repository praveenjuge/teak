import { Effect } from "effect";
import { type ReactNode, useState } from "react";
import { inNextFrame, listen, useScoped } from "@/lib/scoped";
import { cn } from "@/lib/utils";
import {
  headerActions,
  headerBar,
  headerRow,
  headerRowWithSearch,
  headerStart,
  titleCount,
  titleRow,
  titleText,
} from "./pageHeaderStyles";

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
      className={cn(headerBar, className)}
      data-page-header=""
      data-scrolled={scrolled || undefined}
    >
      <div className={cn(headerRow, hasSearchSlot && headerRowWithSearch)}>
        <div className={headerStart}>
          {leading}
          {title}
        </div>
        {children}
        <div className={headerActions}>{actions}</div>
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
    <div className={cn(titleRow, className)}>
      {icon}
      <h1 className={titleText} dir="auto">
        {children}
      </h1>
      {count !== undefined && count !== null && (
        <span className={titleCount}>{count}</span>
      )}
      {trailing}
    </div>
  );
}
