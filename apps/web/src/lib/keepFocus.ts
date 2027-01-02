import { Effect, FiberSet } from "effect";
import { focusMain } from "@/components/app-shell/mainContent";
import { gridTabStop } from "@/components/grids/gridFocus";
import { listen, observeMutations } from "@/lib/scoped";

/** Long enough for a screen that knows a better place to choose it first. */
const WAIT = "500 millis";

const nowhere = () => document.activeElement === document.body;

/** The open window on top: the page behind it can't take the focus. */
const topWindow = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="dialog"][aria-modal="true"]:not([inert])'
    )
  ).at(-1);

/**
 * Gives the focus a place when what had it is gone and no screen chose one: a
 * toast whose button was pressed, a window with no opener. Without it, the
 * next Tab starts from the top and a screen reader reads the whole page. A
 * new page starts from its top, so only losing the place within one counts.
 */
export const keepFocus = Effect.gen(function* () {
  // Not FiberHandle: the build keeps it with code the first load leaves out.
  const run = yield* FiberSet.makeRuntime<never>();
  let waiting = false;
  let held: EventTarget | null = null;
  let page = "";
  const lost = () =>
    held instanceof Node &&
    !held.isConnected &&
    nowhere() &&
    page === location.pathname;
  yield* listen(document, "focusin", ({ target }) => {
    held = target;
    page = location.pathname;
  });
  yield* observeMutations(
    document.body,
    () => {
      if (!waiting && lost()) {
        waiting = true;
        run(
          Effect.sleep(WAIT).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                waiting = false;
                if (!lost()) {
                  return Effect.void;
                }
                const place = topWindow() ?? gridTabStop();
                place?.focus({ preventScroll: true });
                return place ? Effect.void : focusMain;
              })
            )
          )
        );
      }
    },
    { childList: true, subtree: true }
  );
});
