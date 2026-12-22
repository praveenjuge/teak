import { useAtomValue } from "@effect/atom-react";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  type CSSProperties,
  type ReactNode,
  useContext,
  useState,
} from "react";
import { followSidebar } from "@/lib/followSidebar";
import { useScopedLayout } from "@/lib/scoped";
import { sidebarAtom } from "@/lib/sidebarAtom";
import { clampSidebarWidth } from "@/lib/sidebarState";

const SIDEBAR_WIDTH_ICON = "3rem";

/** The page's row: the sidebar, then what it shows. */
export function SidebarProvider({
  children,
  defaultOpen,
  defaultWidth,
}: {
  children: ReactNode;
  defaultOpen: boolean;
  defaultWidth: number;
}) {
  const registry = useContext(RegistryContext);
  const [initial] = useState(() => {
    const sidebar = {
      isMobile: false,
      isResizing: false,
      open: defaultOpen,
      openMobile: false,
      width: clampSidebarWidth(defaultWidth),
    };
    // Set before the first child renders, unless the loading shell already has.
    if (!registry.get(sidebarAtom)) {
      registry.set(sidebarAtom, sidebar);
    }
    return sidebar;
  });
  const { isResizing, width } = useAtomValue(sidebarAtom) ?? initial;
  useScopedLayout(
    () =>
      Effect.provideService(followSidebar, AtomRegistry.AtomRegistry, registry),
    [registry]
  );
  return (
    <div
      className="group/sidebar-wrapper flex min-h-svh w-full"
      data-resizing={isResizing || undefined}
      data-slot="sidebar-wrapper"
      style={
        {
          "--sidebar-width": `${width}px`,
          "--sidebar-width-icon": SIDEBAR_WIDTH_ICON,
        } as CSSProperties
      }
    >
      {children}
    </div>
  );
}

export function SidebarInset({
  children,
  id,
}: {
  children: ReactNode;
  id?: string;
}) {
  return (
    <main
      className="bg-background relative flex w-full min-w-0 flex-1 flex-col outline-none"
      data-slot="sidebar-inset"
      id={id}
    >
      {children}
    </main>
  );
}
