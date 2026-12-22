import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { MOBILE_BREAKPOINT } from "@/hooks/useIsMobile";
import { isTypingTarget } from "./keyboardShortcuts";
import { fire, listen, resource } from "./scoped";
import { changeSidebar, sidebarAtom, toggleSidebar } from "./sidebarAtom";

const KEY = "b";
const WIDTH = "--teak-sidebar-width";

/**
 * Keeps the sidebar in step with the page while the Scope is open: its key,
 * the drawer it becomes on a phone, and the width that toasts center by.
 */
export const followSidebar = Effect.flatMap(
  AtomRegistry.AtomRegistry,
  (registry) => {
    const run = (
      effect: Effect.Effect<void, never, AtomRegistry.AtomRegistry>
    ) =>
      fire(Effect.provideService(effect, AtomRegistry.AtomRegistry, registry));
    const fit = () => {
      const isMobile = window.innerWidth < MOBILE_BREAKPOINT;
      if (registry.get(sidebarAtom)?.isMobile !== isMobile) {
        run(changeSidebar({ isMobile }));
      }
    };
    return Effect.all(
      [
        Effect.sync(fit),
        listen(
          window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`),
          "change",
          fit
        ),
        listen(window, "keydown", (event: KeyboardEvent) => {
          if (
            event.key === KEY &&
            (event.metaKey || event.ctrlKey) &&
            !isTypingTarget(event.target)
          ) {
            event.preventDefault();
            run(toggleSidebar);
          }
        }),
        resource(() => {
          const { style } = document.documentElement;
          const stop = registry.subscribe(
            sidebarAtom,
            (sidebar) => {
              if (sidebar) {
                style.setProperty(WIDTH, `${sidebar.width}px`);
              }
            },
            { immediate: true }
          );
          return () => {
            stop();
            style.removeProperty(WIDTH);
          };
        }),
      ],
      { discard: true }
    );
  }
);
