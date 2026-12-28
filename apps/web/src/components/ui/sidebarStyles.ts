import { cn, variants } from "@/lib/utils";

// The sidebar's look.

export const sidebarGroupClass = "sidebar-group";

export const sidebarMenuClass = "sidebar-menu";

export const sidebarMenuItemClass = "sidebar-menu-item";

export const sidebarMenuButtonVariants = variants("sidebar-menu-button", {
  variants: {
    variant: {
      default: "",
      outline: "sidebar-menu-button-outline",
    },
    size: {
      default: "sidebar-menu-button-md",
      sm: "sidebar-menu-button-sm",
      lg: "sidebar-menu-button-lg",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
  },
});

export function sidebarMenuActionClass(
  showOnHover: boolean,
  className?: string
) {
  return cn(
    "sidebar-menu-action",
    "sidebar-menu-action-hit-area",
    "sidebar-menu-action-by-sm",
    "sidebar-menu-action-by-md",
    "sidebar-menu-action-by-lg",
    "hide-when-collapsed",
    showOnHover && "sidebar-menu-action-on-hover",
    className
  );
}
