import { cn, variants } from "@/lib/utils";

// The sidebar's look, for its React parts and its Effect UI ones.

export const sidebarGroupClass =
  "relative flex w-full min-w-0 flex-col px-2 py-1";

export const sidebarMenuClass = "fallback:w-full flex min-w-0 flex-col gap-px";

export const sidebarMenuItemClass = "group/menu-item relative";

export const sidebarMenuButtonVariants = variants(
  "peer/menu-button fallback:text-sidebar-foreground/75 ring-sidebar-ring fallback:hover:bg-sidebar-accent/70 fallback:hover:text-sidebar-foreground fallback:active:bg-sidebar-accent active:text-sidebar-accent-foreground data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground data-panel-open:hover:bg-sidebar-accent data-popup-open:hover:bg-sidebar-accent data-panel-open:hover:text-sidebar-accent-foreground data-popup-open:hover:text-sidebar-accent-foreground [&>svg]:text-sidebar-foreground data-[active=true]:[&>svg]:text-sidebar-accent-foreground fallback:flex fallback:w-full items-center gap-2 overflow-hidden rounded-md fallback:px-[9px] py-0 text-left fallback:text-[13px] outline-hidden transition-[width,height,padding,background-color,color] duration-150 ease-out group-has-data-[sidebar=menu-action]/menu-item:pr-8 fallback:group-data-[collapsible=icon]:h-7! group-data-[collapsible=icon]:w-8! fallback:group-data-[collapsible=icon]:px-[9px]! focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[active=true]:font-medium [&>span:last-child]:truncate fallback:[&>svg]:size-3.5 [&>svg]:shrink-0 fallback:[&>svg]:opacity-55 [&>svg]:transition-[color,opacity] hover:[&>svg]:opacity-80 data-[active=true]:[&>svg]:opacity-100",
  {
    variants: {
      variant: {
        default: "",
        outline:
          "fallback:bg-background fallback:hover:bg-sidebar-accent hover:text-sidebar-accent-foreground shadow-[0_0_0_1px_var(--sidebar-border)] hover:shadow-[0_0_0_1px_var(--sidebar-accent)]",
      },
      size: {
        default: "fallback:h-7",
        sm: "fallback:h-6 text-xs",
        lg: "fallback:h-12 text-sm group-data-[collapsible=icon]:p-0!",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export function sidebarMenuActionClass(
  showOnHover: boolean,
  className?: string
) {
  return cn(
    "text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-border/60 hover:text-sidebar-accent-foreground peer-hover/menu-button:text-sidebar-accent-foreground absolute top-1 right-1 flex aspect-square w-5 items-center justify-center rounded-md p-0 outline-hidden transition-colors focus-visible:ring-2 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:opacity-60 [&>svg]:transition-opacity peer-hover/menu-button:[&>svg]:opacity-100 hover:[&>svg]:opacity-100",
    "after:absolute after:-inset-2 md:after:hidden",
    "peer-data-[size=sm]/menu-button:top-1",
    "peer-data-[size=default]/menu-button:top-1",
    "peer-data-[size=lg]/menu-button:top-2.5",
    "group-data-[collapsible=icon]:hidden",
    showOnHover &&
      "peer-data-[active=true]/menu-button:text-sidebar-accent-foreground group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 data-popup-open:opacity-100 md:pointer-fine:opacity-0",
    className
  );
}
