import type { ComponentProps } from "react";
import { cn } from "../../lib/utils";

export function Separator({
  className,
  orientation = "horizontal",
  decorative = true,
  ...props
}: ComponentProps<"div"> & {
  orientation?: "horizontal" | "vertical";
  decorative?: boolean;
}) {
  const semantics = decorative
    ? { role: "none" }
    : { role: "separator", "aria-orientation": orientation };
  return (
    <div
      className={cn(
        "fallback:bg-border shrink-0 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px",
        className
      )}
      data-orientation={orientation}
      data-slot="separator"
      {...semantics}
      {...props}
    />
  );
}
