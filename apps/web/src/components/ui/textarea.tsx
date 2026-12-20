import type * as React from "react";

import { cn } from "../../lib/utils";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      className={cn(
        "border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 fallback:dark:bg-input/30 dark:aria-invalid:ring-destructive/40 fallback:min-h-16 fallback:w-full fallback:rounded-xl fallback:border fallback:px-3 fallback:py-2 fallback:text-base fallback:focus-visible:ring-[3px] fallback:md:text-sm flex field-sizing-content bg-transparent transition-[color,box-shadow] outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      data-slot="textarea"
      {...props}
    />
  );
}

export { Textarea };
