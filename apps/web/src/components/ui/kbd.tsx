import type * as React from "react";

import { cn } from "../../lib/utils";
import { kbdClass } from "./partStyles";

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return <kbd className={cn(kbdClass, className)} data-slot="kbd" {...props} />;
}

function KbdGroup({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn("inline-flex items-center gap-1", className)}
      data-slot="kbd-group"
      {...props}
    />
  );
}

export { Kbd, KbdGroup };
