import { Effect } from "effect";
import { heard } from "@/lib/scoped";

export const MAIN_CONTENT_ID = "main-content";

/**
 * `main` takes the focus only for this jump, so a click inside the page
 * doesn't focus it; the next Tab goes to the page's first control.
 */
export const focusMain = Effect.gen(function* () {
  const main = document.getElementById(MAIN_CONTENT_ID);
  if (!main) {
    return;
  }
  main.setAttribute("tabindex", "-1");
  main.focus({ preventScroll: true });
  yield* heard(main, "blur").pipe(
    Effect.andThen(Effect.sync(() => main.removeAttribute("tabindex"))),
    Effect.forkDetach({ startImmediately: true })
  );
});
