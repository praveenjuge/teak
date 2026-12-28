import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { Effect, Option, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type * as Router from "effect/ui/Router";
import { PageRoute } from "./appRoutes";
import { fire, runInScope } from "./scoped";

/**
 * The page's router, for the Atoms and Effects that read or change the
 * address. Null under a view with none, as in most tests.
 */
export const routerAtom = Atom.make<Router.Router | null>(null).pipe(
  Atom.keepAlive
);

export interface PageLocation {
  readonly pathname: string;
  readonly search: Readonly<Record<string, string | undefined>>;
}

const NOWHERE: PageLocation = { pathname: "", search: {} };

const locationOf = (router: Router.Router): PageLocation => {
  const { searchParams, pathname } = new URL(
    router.location().url,
    "https://teak.invalid"
  );
  return {
    pathname: pathname.slice(APP_BASE_PATH.length) || "/",
    search: Object.fromEntries(searchParams),
  };
};

/** Where the page is, without the `/app` base path. */
export const locationAtom = Atom.readable((get): PageLocation => {
  const router = get(routerAtom);
  if (!router) {
    return NOWHERE;
  }
  // The server's router doesn't change, so it has nothing to follow.
  if (typeof window !== "undefined") {
    get.addFinalizer(
      runInScope(
        router.changes.pipe(
          Stream.drop(1),
          Stream.runForEach(() =>
            Effect.sync(() => get.setSelf(locationOf(router)))
          ),
          Effect.forkScoped({ startImmediately: true })
        )
      )
    );
  }
  return locationOf(router);
});

/** Where the page is at this moment: `locationAtom` follows just behind. */
export const locationNow = (
  registry: AtomRegistry.AtomRegistry
): PageLocation => {
  const router = registry.get(routerAtom);
  return router ? locationOf(router) : NOWHERE;
};

export interface GoToOptions {
  /** Takes the place of the page in the history. */
  readonly replace?: boolean | undefined;
  /** False keeps the page where it is scrolled, if it stays the same page. */
  readonly resetScroll?: boolean | undefined;
}

const everyParam = (route: PageRoute): Record<string, string | undefined> => ({
  ...Object.fromEntries(
    Object.keys(PageRoute.routes[route._tag].search).map((name) => [
      name,
      undefined,
    ])
  ),
  ...route.search,
});

/**
 * Goes to `to`, an address without the `/app` base path. One that isn't a
 * page (sign-in, say) leaves the app as a page load.
 */
export const goTo = (
  to: string,
  { replace = false, resetScroll = true }: GoToOptions = {}
): Effect.Effect<void, never, AtomRegistry.AtomRegistry> =>
  Effect.flatMap(AtomRegistry.AtomRegistry, (registry) => {
    const router = registry.get(routerAtom);
    if (!router) {
      return Effect.void;
    }
    const href = APP_BASE_PATH + to;
    const target = Option.getOrUndefined(PageRoute.parse(href));
    const here = router.location().route as PageRoute;
    return target &&
      !resetScroll &&
      PageRoute.printPath(target) === PageRoute.printPath(here)
      ? router.patchSearch(target, everyParam(target), {
          history: replace ? "replace" : "push",
        })
      : router.navigate(href, { replace });
  });

/** `goTo` for what isn't an Effect, such as a notification's button. */
export const openerIn =
  (registry: AtomRegistry.AtomRegistry) =>
  (to: string, options?: GoToOptions): void =>
    fire(
      Effect.provideService(
        goTo(to, options),
        AtomRegistry.AtomRegistry,
        registry
      )
    );
