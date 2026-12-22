import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";
import { skeletonClass } from "./partStyles";

function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(skeletonClass, className)}
      data-slot="skeleton"
      {...props}
    />
  );
}

export { Skeleton };
