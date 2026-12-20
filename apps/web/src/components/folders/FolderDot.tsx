import type { FolderColor } from "@teak/shared/folders";
import { FOLDER_DOT_CLASSES } from "../../lib/folders";
import { cn } from "../../lib/utils";

export function FolderDot({
  color,
  className,
}: {
  className?: string;
  color?: FolderColor | null;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "fallback:size-2.5 inline-block shrink-0 rounded-full",
        color
          ? FOLDER_DOT_CLASSES[color]
          : "border-muted-foreground/50 border-[1.5px]",
        className
      )}
    />
  );
}
