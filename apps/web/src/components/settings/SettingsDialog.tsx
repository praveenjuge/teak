import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

export function SettingsList({
  children,
  className,
  label,
}: {
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <ul aria-label={label} className={cn("divide-y", className)}>
      {children}
    </ul>
  );
}

const SKELETON_ROW_KEYS = ["first", "second", "third"];

export function SettingsListSkeleton({
  label,
  rows = 2,
}: {
  label: string;
  rows?: number;
}) {
  return (
    <div aria-busy="true" role="status">
      <span className="sr-only">{label}</span>
      <div aria-hidden className="divide-y">
        {SKELETON_ROW_KEYS.slice(0, rows).map((key) => (
          <div className="flex items-center gap-3 px-4 py-3" key={key}>
            <span className="bg-muted size-7 shrink-0 animate-pulse rounded-lg" />
            <span className="flex-1 space-y-2">
              <span className="bg-muted block h-3 w-2/5 animate-pulse rounded-full" />
              <span className="bg-muted block h-3 w-1/4 animate-pulse rounded-full" />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SettingsEmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="text-muted-foreground px-4 py-3 text-[13px] leading-5">
      {children}
    </p>
  );
}
