import type { AnyRouter } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";

/**
 * The page's router, set by `getRouter`. Null under a view with none, as in
 * most tests. Apart from `navigation.ts`, so the first load doesn't carry
 * Effect UI for it.
 */
export const routerAtom = Atom.make<AnyRouter | null>(null).pipe(
  Atom.keepAlive
);

export interface PageLocation {
  readonly pathname: string;
  readonly search: Readonly<Record<string, unknown>>;
}

const NOWHERE: PageLocation = { pathname: "", search: {} };

/** Where the page is, without the `/app` base path, as `useLocation` says. */
export const locationAtom = Atom.readable((get): PageLocation => {
  const location = get(routerAtom)?.stores.location;
  if (!location) {
    return NOWHERE;
  }
  // The server's router doesn't change, so it has nothing to follow.
  if ("subscribe" in location && typeof window !== "undefined") {
    const following = (
      location as unknown as {
        subscribe: (changed: (now: PageLocation) => void) => {
          unsubscribe: () => void;
        };
      }
    ).subscribe((now) => get.setSelf(now));
    get.addFinalizer(() => following.unsubscribe());
  }
  return location.get();
});
