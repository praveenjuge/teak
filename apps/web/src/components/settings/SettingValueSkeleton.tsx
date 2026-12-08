import { cn } from "../../lib/utils";

export function SettingValueSkeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "bg-muted mx-2.5 block h-4 animate-pulse rounded-full",
        className
      )}
      data-slot="setting-value-skeleton"
    />
  );
}
