import { variants } from "@/lib/utils";

export const buttonVariants = variants(
  "focus-visible:border-ring fallback:focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 fallback:inline-flex shrink-0 items-center fallback:justify-center fallback:rounded-full fallback:text-sm fallback:font-medium whitespace-nowrap fallback:transition-all outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "fallback:bg-primary fallback:text-primary-foreground fallback:hover:bg-primary/90",
        destructive:
          "fallback:bg-destructive fallback:hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40 fallback:text-white",
        outline:
          "fallback:bg-background fallback:hover:bg-accent fallback:hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50 border",
        secondary:
          "fallback:bg-secondary fallback:text-secondary-foreground fallback:hover:bg-secondary/80",
        ghost:
          "fallback:hover:bg-accent fallback:hover:text-accent-foreground dark:hover:bg-accent/50",
        link: "fallback:text-primary underline-offset-4 hover:underline",
      },
      size: {
        default:
          "fallback:h-9 fallback:gap-2 fallback:px-4 fallback:py-2 has-[>svg]:px-3",
        sm: "fallback:h-8 fallback:gap-1.5 fallback:px-3 has-[>svg]:px-2.5",
        lg: "fallback:h-10 fallback:gap-2 fallback:px-6 has-[>svg]:px-4",
        icon: "fallback:size-9 fallback:gap-2",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);
