import { useAtomValue } from "@effect/atom-react";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as React from "react";
import { listen, resource, useScoped, useScopedLayout } from "@/lib/scoped";
import {
  changeSidebar,
  type SidebarLayout,
  sidebarAtom,
  toggleSidebar,
} from "@/lib/sidebarAtom";
import { cn } from "@/lib/utils";
import { useIsMobile } from "../../hooks/useIsMobile";
import {
  clampSidebarWidth,
  SIDEBAR_DEFAULT_WIDTH,
} from "../../lib/sidebarState";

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
      className={cn("group/sidebar-wrapper flex min-h-svh w-full", className)}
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

function SidebarInset({ className, ...props }: React.ComponentProps<"main">) {
  return (
    <main
      className={cn(
        "bg-background relative flex w-full flex-1 flex-col",
        className
      )}
      data-slot="sidebar-inset"
      {...props}
    />
  );
}

export { SidebarInset, SidebarProvider };
