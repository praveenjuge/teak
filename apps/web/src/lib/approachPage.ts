import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { Effect, Option } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { PageRoute } from "./appRoutes";
import { StoreService } from "./appStore/ui";
import { pageQueriesLoad } from "./pageQueries";

/**
 * Loads a page's code (`app/pages.ts`, which the app's start sets here: the
 * pages themselves import this file).
 */
export const pageCodeAtom = Atom.make<{
  readonly load: (route: PageRoute) => Effect.Effect<void>;
} | null>(null).pipe(Atom.keepAlive);

/**
 * Starts loading the page at `to`, an address without `/app`: its code and
 * its first reads. For someone who heads for a link, and as they follow it.
 */
export const approachPage = (to: string) =>
  Effect.flatMap(StoreService, (store) => {
    const route = Option.getOrUndefined(PageRoute.parse(APP_BASE_PATH + to));
    if (!route) {
      return Effect.void;
    }
    const code = store.registry.get(pageCodeAtom);
    const { pathname, search } = new URL(to, "https://teak.invalid");
    return Effect.all(
      [
        code ? code.load(route) : Effect.void,
        pageQueriesLoad(store, { pathname, searchStr: search }),
      ],
      { concurrency: "unbounded", discard: true }
    );
  });
