import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { VariantProps } from "@/lib/utils";
import { buttonVariants } from "./buttonVariants";

function Button({
  className,
  variant,
  size,
  render,
  ...props
}: useRender.ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
  return useRender({
    defaultTagName: "button",
    render,
    props: mergeProps<"button">(
      {
        className: buttonVariants({ variant, size, className }),
        "data-slot": "button",
      } as useRender.ElementProps<"button">,
      props
    ),
  });
}

export { buttonVariants } from "./buttonVariants";
export { Button };
