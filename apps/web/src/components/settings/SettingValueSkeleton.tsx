import { cn } from "../../lib/utils";

export function SettingValueSkeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "bg-muted fallback:mx-2.5 fallback:h-4 block animate-pulse rounded-full",
        className
      )}
      data-slot="setting-value-skeleton"
    />
  );
}
