import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { type VariantProps, variants } from "@/lib/utils";

const toggleVariants = variants(
  "fallback:hover:bg-muted fallback:hover:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 fallback:data-pressed:bg-accent fallback:data-pressed:text-accent-foreground dark:aria-invalid:ring-destructive/40 inline-flex items-center justify-center gap-2 fallback:rounded-md text-sm font-medium whitespace-nowrap transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline:
          "border-input hover:bg-accent hover:text-accent-foreground border bg-transparent fallback:shadow-xs",
      },
      size: {
        default: "h-9 fallback:min-w-9 fallback:px-2",
        sm: "h-8 fallback:min-w-8 fallback:px-1.5",
        lg: "h-10 fallback:min-w-10 fallback:px-2.5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

function Toggle({
  className,
  variant,
  size,
  ...props
}: Omit<TogglePrimitive.Props, "className"> & {
  className?: string;
} & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive
      className={toggleVariants({ variant, size, className })}
      data-slot="toggle"
      {...props}
    />
  );
}

export { Toggle, toggleVariants };
