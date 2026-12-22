import { useAtomValue } from "@effect/atom-react";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as React from "react";
import { AppLink, type AppLinkProps } from "@/components/AppLink";
import {
  ShortcutTooltip,
  type ShortcutTooltipProps,
} from "@/components/shortcuts/ShortcutTooltip";
import { onDemand } from "@/lib/lazyWithPreload";
import {
  listen,
  observeResize,
  resource,
  useScoped,
  useScopedLayout,
  whenIdle,
} from "@/lib/scoped";
import {
  changeSidebar,
  type SidebarLayout,
  sidebarAtom,
  toggleSidebar,
} from "@/lib/sidebarAtom";
import { cn, type VariantProps, variants } from "@/lib/utils";
import { useIsMobile } from "../../hooks/useIsMobile";
import {
  clampSidebarWidth,
  SIDEBAR_DEFAULT_WIDTH,
} from "../../lib/sidebarState";
import { Skeleton } from "./skeleton";

const MobileSidebar = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./MobileSidebar")),
    (module) => module.MobileSidebar
  )
);
const SIDEBAR_WIDTH_ICON = "3rem";
const SIDEBAR_KEYBOARD_SHORTCUT = "b";

const FALLBACK: SidebarLayout = {
  isMobile: false,
  isResizing: false,
  open: true,
  openMobile: false,
  width: SIDEBAR_DEFAULT_WIDTH,
};

/** The sidebar's layout and its writes, for the React parts that remain. */
function useSidebar() {
  const registry = React.useContext(RegistryContext);
  const layout = useAtomValue(sidebarAtom) ?? FALLBACK;
  const writes = React.useMemo(() => {
    const run = (
      effect: Effect.Effect<void, never, AtomRegistry.AtomRegistry>
    ) =>
      Effect.runSync(
        Effect.provideService(effect, AtomRegistry.AtomRegistry, registry)
      );
    return {
      setOpenMobile: (openMobile: boolean) =>
        run(changeSidebar({ openMobile })),
      toggleSidebar: () => run(toggleSidebar),
    };
  }, [registry]);
  return {
    ...layout,
    ...writes,
    state: layout.open ? ("expanded" as const) : ("collapsed" as const),
  };
}

function SidebarProvider({
  defaultOpen = true,
  defaultWidth = SIDEBAR_DEFAULT_WIDTH,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  defaultOpen?: boolean;
  defaultWidth?: number;
}) {
  const registry = React.useContext(RegistryContext);
  const isMobile = useIsMobile();
  // Set before the first child renders, unless the loading shell already has.
  React.useState(() => {
    if (!registry.get(sidebarAtom)) {
      registry.set(sidebarAtom, {
        ...FALLBACK,
        open: defaultOpen,
        width: clampSidebarWidth(defaultWidth),
      });
    }
  });
  const { isResizing, toggleSidebar: toggle, width } = useSidebar();

  useScopedLayout(
    () =>
      changeSidebar({ isMobile }).pipe(
        Effect.provideService(AtomRegistry.AtomRegistry, registry)
      ),
    [isMobile, registry]
  );

  useScoped(
    () =>
      resource(() => {
        const root = document.documentElement;
        root.style.setProperty("--teak-sidebar-width", `${width}px`);
        return () => {
          root.style.removeProperty("--teak-sidebar-width");
        };
      }),
    [width]
  );

  useScoped(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.isContentEditable ||
        target?.closest("input, textarea, select, [contenteditable]")
      ) {
        return;
      }
      if (
        event.key === SIDEBAR_KEYBOARD_SHORTCUT &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault();
        toggle();
      }
    };

    return listen(window, "keydown", handleKeyDown);
  }, [toggle]);

  return (
    <div
      className={cn(
        "group/sidebar-wrapper has-data-[variant=inset]:bg-sidebar flex min-h-svh w-full",
        className
      )}
      data-resizing={isResizing || undefined}
      data-slot="sidebar-wrapper"
      style={
        {
          "--sidebar-width": `${width}px`,
          "--sidebar-width-icon": SIDEBAR_WIDTH_ICON,
          ...style,
        } as React.CSSProperties
      }
      {...props}
    >
      {children}
    </div>
  );
}

function Sidebar({
  side = "left",
  variant = "sidebar",
  collapsible = "offcanvas",
  className,
  children,
  mobileFinalFocus,
  ...props
}: React.ComponentProps<"div"> & {
  side?: "left" | "right";
  variant?: "sidebar" | "floating" | "inset";
  collapsible?: "offcanvas" | "icon" | "none";
  mobileFinalFocus?: () => HTMLElement | boolean;
}) {
  const t = useTranslations("ui");
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar();

  // Ready before the first tap on the toggle.
  useScoped(
    () =>
      isMobile
        ? whenIdle(Effect.tryPromise(() => MobileSidebar.preload()))
        : Effect.void,
    [isMobile]
  );

  if (collapsible === "none") {
    return (
      <nav
        aria-label={t("menu")}
        className={cn(
          "bg-sidebar text-sidebar-foreground flex h-full w-(--sidebar-width) flex-col",
          className
        )}
        data-slot="sidebar"
        {...props}
      >
        {children}
      </nav>
    );
  }

  if (isMobile) {
    return (
      <MobileSidebar
        finalFocus={mobileFinalFocus}
        onOpenChange={setOpenMobile}
        open={openMobile}
        side={side}
      >
        {children}
      </MobileSidebar>
    );
  }

  let gapWidth = "w-(--sidebar-width)";
  if (state === "collapsed") {
    gapWidth = collapsible === "offcanvas" ? "w-0" : "w-(--sidebar-width-icon)";
  }

  return (
    <div
      className="group peer text-sidebar-foreground hidden md:block"
      data-collapsible={state === "collapsed" ? collapsible : ""}
      data-side={side}
      data-slot="sidebar"
      data-state={state}
      data-variant={variant}
    >
      <div
        className={cn(
          "relative bg-transparent transition-[width] duration-150 ease-out group-data-[resizing]/sidebar-wrapper:transition-none",
          "group-data-[side=right]:rotate-180",
          variant === "floating" || variant === "inset"
            ? "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]"
            : gapWidth
        )}
        data-slot="sidebar-gap"
      />
      <div
        className={cn(
          "fixed inset-y-0 z-10 hidden h-svh w-(--sidebar-width) transition-[left,right,width] duration-150 ease-out group-data-[resizing]/sidebar-wrapper:transition-none md:flex",
          side === "left"
            ? "left-0 group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]"
            : "right-0 group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)]",
          variant === "floating" || variant === "inset"
            ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]"
            : "group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l",
          className
        )}
        data-slot="sidebar-container"
        {...props}
      >
        {/* A navigation landmark, so screen readers can jump to the views. */}
        <nav
          aria-label={t("menu")}
          className="bg-sidebar group-data-[variant=floating]:border-sidebar-border flex h-full w-full flex-col group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:border group-data-[variant=floating]:shadow-sm"
          data-sidebar="sidebar"
          data-slot="sidebar-inner"
        >
          {children}
        </nav>
      </div>
    </div>
  );
}

function SidebarInset({ className, ...props }: React.ComponentProps<"main">) {
  return (
    <main
      className={cn(
        "bg-background relative flex w-full flex-1 flex-col",
        "md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2",
        className
      )}
      data-slot="sidebar-inset"
      {...props}
    />
  );
}

function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("fallback:flex-col fallback:gap-2 flex p-2", className)}
      data-sidebar="header"
      data-slot="sidebar-header"
      {...props}
    />
  );
}

function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("flex flex-col gap-2 p-2", className)}
      data-sidebar="footer"
      data-slot="sidebar-footer"
      {...props}
    />
  );
}

function SidebarContent({
  className,
  onScroll,
  ...props
}: React.ComponentProps<"div">) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = React.useState({
    bottom: false,
    top: false,
  });
  const measure = React.useCallback(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const top = element.scrollTop > 1;
    const bottom =
      element.scrollTop + element.clientHeight < element.scrollHeight - 1;
    setOverflow((previous) =>
      previous.top === top && previous.bottom === bottom
        ? previous
        : { bottom, top }
    );
  }, []);
  useScoped(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return Effect.void;
    }
    return Effect.sync(measure).pipe(
      Effect.andThen(
        Effect.forEach(
          [element, ...element.children],
          (watched) => observeResize(watched, measure),
          { discard: true }
        )
      )
    );
  }, [measure]);

  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-1 overflow-auto overscroll-contain group-data-[collapsible=icon]:overflow-hidden",
        "data-[overflow-bottom]:mask-b-from-[calc(100%-1.5rem)] data-[overflow-top]:mask-t-from-[calc(100%-1.5rem)]",
        className
      )}
      data-overflow-bottom={overflow.bottom || undefined}
      data-overflow-top={overflow.top || undefined}
      data-sidebar="content"
      data-slot="sidebar-content"
      onScroll={(event) => {
        measure();
        onScroll?.(event);
      }}
      ref={ref}
      {...props}
    />
  );
}

function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "relative flex w-full min-w-0 flex-col px-2 py-1",
        className
      )}
      data-sidebar="group"
      data-slot="sidebar-group"
      {...props}
    />
  );
}

function SidebarGroupLabel({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "text-sidebar-foreground/60 ring-sidebar-ring [&>svg]:text-sidebar-foreground flex h-6 shrink-0 items-center rounded-md px-[9px] text-[11px] font-medium outline-hidden transition-[margin,opacity] duration-150 ease-out focus-visible:ring-2 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:opacity-60",
        "group-data-[collapsible=icon]:-mt-6 group-data-[collapsible=icon]:opacity-0",
        className
      )}
      data-sidebar="group-label"
      data-slot="sidebar-group-label"
      {...props}
    />
  );
}

function SidebarGroupAction({
  className,
  ...props
}: React.ComponentProps<"button">) {
  return (
    <button
      className={cn(
        "text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground fallback:top-1.5 absolute right-3 flex aspect-square w-5 items-center justify-center rounded-md p-0 outline-hidden transition-colors focus-visible:ring-2 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:opacity-50 [&>svg]:transition-opacity hover:[&>svg]:opacity-100",
        "after:absolute after:-inset-2 md:after:hidden",
        "group-data-[collapsible=icon]:hidden",
        className
      )}
      data-sidebar="group-action"
      data-slot="sidebar-group-action"
      type="button"
      {...props}
    />
  );
}

function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      className={cn("fallback:w-full flex min-w-0 flex-col gap-px", className)}
      data-sidebar="menu"
      data-slot="sidebar-menu"
      {...props}
    />
  );
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      className={cn("group/menu-item relative", className)}
      data-sidebar="menu-item"
      data-slot="sidebar-menu-item"
      {...props}
    />
  );
}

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

function SidebarMenuButton({
  isActive = false,
  variant = "default",
  size = "default",
  tooltip,
  className,
  ...props
}: (React.ComponentProps<"button"> | AppLinkProps) & {
  isActive?: boolean;
  tooltip?: Pick<ShortcutTooltipProps, "keys" | "label" | "note" | "sequence">;
} & VariantProps<typeof sidebarMenuButtonVariants>) {
  const { isMobile, state } = useSidebar();

  const attributes = {
    className: sidebarMenuButtonVariants({ variant, size, className }),
    "data-active": isActive,
    "data-sidebar": "menu-button",
    "data-size": size,
    "data-slot": "sidebar-menu-button",
  };
  const button =
    "href" in props ? (
      <AppLink {...attributes} {...props} />
    ) : (
      <button type="button" {...attributes} {...props} />
    );

  if (!tooltip) {
    return button;
  }

  // Tooltips only help when the labels are hidden (collapsed to icons). Off
  // otherwise: an open tooltip would take the drawer's first Escape.
  return (
    <ShortcutTooltip
      delay={0}
      disabled={isMobile || state !== "collapsed"}
      side="right"
      {...tooltip}
    >
      {button}
    </ShortcutTooltip>
  );
}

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
function SidebarMenuAction({
  className,
  showOnHover = false,
  ...props
}: React.ComponentProps<"button"> & {
  showOnHover?: boolean;
}) {
  return (
    <button
      className={sidebarMenuActionClass(showOnHover, className)}
      data-sidebar="menu-action"
      data-slot="sidebar-menu-action"
      type="button"
      {...props}
    />
  );
}

function SidebarMenuBadge({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "text-sidebar-foreground/45 pointer-events-none absolute right-1 flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-[11px] tabular-nums select-none",
        "peer-data-[active=true]/menu-button:text-sidebar-accent-foreground/70",
        "peer-data-[size=sm]/menu-button:top-0.5",
        "peer-data-[size=default]/menu-button:top-1",
        "peer-data-[size=lg]/menu-button:top-2.5",
        "group-data-[collapsible=icon]:hidden",
        className
      )}
      data-sidebar="menu-badge"
      data-slot="sidebar-menu-badge"
      {...props}
    />
  );
}

function SidebarMenuSkeleton({
  className,
  showIcon = false,
  width = "70%",
  ...props
}: React.ComponentProps<"div"> & {
  showIcon?: boolean;
  width?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-7 items-center gap-2 rounded-md px-[9px]",
        className
      )}
      data-sidebar="menu-skeleton"
      data-slot="sidebar-menu-skeleton"
      {...props}
    >
      {showIcon ? (
        <Skeleton
          className="size-3.5 rounded-md"
          data-sidebar="menu-skeleton-icon"
        />
      ) : null}
      <Skeleton
        className="h-3 max-w-(--skeleton-width) flex-1"
        data-sidebar="menu-skeleton-text"
        style={
          {
            "--skeleton-width": width,
          } as React.CSSProperties
        }
      />
    </div>
  );
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarProvider,
  useSidebar,
};
