import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";

function Label({
  children,
  className,
  htmlFor,
  onMouseDown,
  ...props
}: ComponentProps<"label">) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: prevent accidental text selection without intercepting the control.
    <label
      className={cn(
        "fallback:text-sm/none fallback:font-medium flex items-center gap-2 select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50 peer-data-disabled:cursor-not-allowed peer-data-disabled:opacity-50",
        className
      )}
      data-slot="label"
      htmlFor={htmlFor}
      onMouseDown={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest("button, input, select, textarea")
        ) {
          return;
        }
        onMouseDown?.(event);
        if (!event.defaultPrevented && event.detail > 1) {
          event.preventDefault();
        }
      }}
      {...props}
    >
      {children}
    </label>
  );
}

export { Label };
