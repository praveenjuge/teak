import type * as React from "react";

import { cn } from "../../lib/utils";

function Card({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "fallback:bg-card text-card-foreground fallback:border fallback:py-6 flex flex-col gap-6 rounded-2xl",
        className
      )}
      data-slot="card"
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("fallback:px-6", className)}
      data-slot="card-content"
      {...props}
    />
  );
}

export { Card, CardContent };
