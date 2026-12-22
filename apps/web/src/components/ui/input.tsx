import type * as React from "react";

import { cn } from "../../lib/utils";
import { inputClass } from "./partStyles";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      className={cn(inputClass, className)}
      data-slot="input"
      type={type}
      {...props}
    />
  );
}

export { Input };
