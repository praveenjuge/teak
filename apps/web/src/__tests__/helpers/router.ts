import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { Context, Effect, Layer, Scope } from "effect";
import * as Router from "effect/ui/Router";
import { PageRoute, ROUTES_BASE } from "@/lib/appRoutes";

/**
 * The app's router over a history in memory, starting at `url` (without
 * /app): what `routerAtom` holds in the browser.
 */
export function testRouter(url = "/") {
  PageRoute.setBase(ROUTES_BASE);
  const history = Router.memoryHistory(APP_BASE_PATH + url);
  const router = Context.get(
    Effect.runSync(
      Layer.buildWithScope(
        Router.memory({ history, restore: false, routes: PageRoute }),
        Effect.runSync(Scope.make())
      )
    ),
    Router.Router
  );
  const href = () => router.location().url.slice(APP_BASE_PATH.length);
  return {
    back: () => {
      Effect.runSync(router.back);
      return href();
    },
    entries: () => history.entries().length,
    go: (to: string) => Effect.runSync(router.navigate(APP_BASE_PATH + to)),
    /** The address, without /app. */
    href,
    pathname: () => new URL(href(), "https://teak.invalid").pathname,
    router,
    search: () =>
      Object.fromEntries(new URL(href(), "https://teak.invalid").searchParams),
  };
}
