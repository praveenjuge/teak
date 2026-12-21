import type { ComponentProps } from "react";
import type { VariantProps } from "@/lib/utils";
import { buttonVariants } from "./buttonVariants";

function Button({
  className,
  variant,
  size,
  type = "button",
  ...props
}: ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
  return (
    <button
      className={buttonVariants({ variant, size, className })}
      data-slot="button"
      type={type}
      {...props}
    />
  );
}

export { buttonVariants } from "./buttonVariants";
export { Button };
