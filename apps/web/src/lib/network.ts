import * as Atom from "effect/reactivity/Atom";
import { listen, runInScope } from "./scoped";

/** Whether the browser is online. */
export const onlineAtom = Atom.readable((get) => {
  if (typeof window === "undefined") {
    return true;
  }
  for (const [event, online] of [
    ["online", true],
    ["offline", false],
  ] as const) {
    get.addFinalizer(
      runInScope(listen(window, event, () => get.setSelf(online)))
    );
  }
  return navigator.onLine;
});
