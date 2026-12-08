import type { ComponentProps, ReactNode } from "react";
import { ariaKeyShortcut } from "../../lib/keyboardShortcuts";
import { cn } from "../../lib/utils";
import { ShortcutTooltip } from "../shortcuts/ShortcutTooltip";

export function HeaderIconButton({
  children,
  className,
  label,
  pressed,
  shortcut,
  tooltipSide,
  ref,
  ...props
}: ComponentProps<"button"> & {
  children: ReactNode;
  label: string;
  pressed?: boolean;
  shortcut?: readonly string[];
  tooltipSide?: "top" | "right" | "bottom" | "left";
}) {
  return (
    <ShortcutTooltip keys={shortcut} label={label} side={tooltipSide}>
      <button
        aria-keyshortcuts={shortcut ? ariaKeyShortcut(shortcut) : undefined}
        aria-label={label}
        aria-pressed={pressed}
        className={cn(
          "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring data-popup-open:bg-muted data-popup-open:text-foreground flex size-8 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-4",
          className
        )}
        ref={ref}
        type="button"
        {...props}
      >
        {children}
      </button>
    </ShortcutTooltip>
  );
}
