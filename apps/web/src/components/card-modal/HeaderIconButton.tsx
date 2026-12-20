import type { ComponentProps, ReactNode } from "react";
import { ariaKeyShortcut } from "../../lib/keyboardShortcuts";
import { cn } from "../../lib/utils";
import { ShortcutTooltip } from "../shortcuts/ShortcutTooltip";

export const HEADER_ICON_CLASS =
  "fallback:text-muted-foreground fallback:hover:bg-muted hover:text-foreground focus-visible:ring-ring data-popup-open:bg-muted data-popup-open:text-foreground fallback:size-8 fallback:disabled:pointer-events-none fallback:disabled:opacity-35 fallback:[&_svg]:size-4 flex shrink-0 items-center justify-center rounded-full transition-colors focus-visible:ring-2 focus-visible:outline-none";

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
        className={cn(HEADER_ICON_CLASS, className)}
        ref={ref}
        type="button"
        {...props}
      >
        {children}
      </button>
    </ShortcutTooltip>
  );
}
