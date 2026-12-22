import { captureClientException } from "@teak/shared/clientTelemetry";
import { Context, Effect, Layer, Option } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as BrowserRouter from "effect/ui/html/BrowserRouter";
import * as HtmlHydrate from "effect/ui/html/HtmlHydrate";
import * as Router from "effect/ui/Router";
import { PageFailed } from "@/components/feedback/PageFailed";
import { showToastsIn } from "@/components/ui/toast";
import { getAppStore } from "@/lib/appQueryClient";
import { PageRoute, ROUTES_BASE } from "@/lib/appRoutes";
import { pageCodeAtom } from "@/lib/approachPage";
import { openSession } from "@/lib/appSession";
import type { AppStore } from "@/lib/appStore/store";
import { StoreService } from "@/lib/appStore/ui";
import { routerAtom } from "@/lib/routerAtom";
import { listen } from "@/lib/scoped";
import { SCREEN_ARRIVED, screenPendingAtom } from "@/lib/screenArrival";
import type { PageData, ScreenData } from "@/server/pageDocument";
import { App } from "./App";
import { loadPage } from "./pages";
import { appServices } from "./services";

const element = (id: string) => document.getElementById(id);

/** What the server left in a script of the page, if it is there yet. */
const read = <A>(id: string): A | undefined => {
  const text = element(id)?.textContent;
  return text ? (JSON.parse(text) as A) : undefined;
};

/** The streamed screen, once all of it is here and the page shows it. */
const readScreen = () =>
  element("screen-html") ? undefined : read<ScreenData>("screen");

/** Takes the screen's answers when they come, for the app to draw. */
const awaitScreen = (store: AppStore) => {
  const take = (screen: ScreenData | undefined) => {
    if (screen) {
      store.hydrate(screen.entries);
    }
    // Without them, the app reads the screen itself.
    store.registry.set(screenPendingAtom, false);
  };
  if (document.readyState !== "loading") {
    return Effect.sync(() => take(undefined));
  }
  const arrived = () => {
    if (store.registry.get(screenPendingAtom)) {
      take(readScreen());
    }
  };
  return Effect.andThen(
    listen(window, SCREEN_ARRIVED, arrived),
    // The page has ended, with the screen or cut short.
    listen(document, "DOMContentLoaded", arrived)
  );
};

/** Takes over the page the server rendered, and runs until it is left. */
export const start = Effect.gen(function* () {
  const container = element("app");
  const page = read<PageData>("page");
  const shell = read<ScreenData["state"]>("state");
  if (!(container && page && shell)) {
    return;
  }
  const store = getAppStore();
  store.hydrate(page.entries);
  openSession(store, page.session);
  const routing = yield* Layer.build(
    BrowserRouter.layer({
      base: ROUTES_BASE,
      // It stays on the link that was followed.
      focus: false,
      restore: false,
      routes: PageRoute,
    })
  );
  const router = Context.get(routing, Router.Router);
  store.registry.set(routerAtom, router);
  store.registry.set(pageCodeAtom, { load: loadPage });
  const route = Option.getOrUndefined(
    PageRoute.parse(window.location.pathname)
  );
  if (route) {
    yield* loadPage(route);
  }

  // From here to the first render nothing waits, so the screen can't arrive
  // in between.
  const screen = page.pending ? readScreen() : undefined;
  window.__teakRunning = true;
  if (screen) {
    store.hydrate(screen.entries);
  } else if (page.pending) {
    store.registry.set(screenPendingAtom, true);
    yield* awaitScreen(store);
  }
  const services = routing.pipe(
    Context.add(AtomRegistry.AtomRegistry, store.registry),
    Context.add(StoreService, store)
  );
  return yield* Effect.gen(function* () {
    const root = yield* HtmlHydrate.hydrateEffect(
      App,
      Router.props(PageRoute),
      container,
      screen?.state ?? shell,
      {
        fallback: ({ cause }, h) =>
          PageFailed(h, { key: "failed", props: { boundary: "root", cause } }),
      }
    );
    const toasts = element("toasts");
    if (toasts) {
      yield* Effect.forkScoped(showToastsIn(toasts));
    }
    yield* root.adopted;
    yield* appServices(router, page.session);
    // The page's buttons show before they work; this marks the moment they
    // do, which end-to-end tests wait for before clicking.
    document.documentElement.dataset.hydrated = "";
    return yield* Effect.never;
  }).pipe(Effect.provideContext(services));
}).pipe(
  Effect.scoped,
  Effect.tapCause((cause) => Effect.sync(() => captureClientException(cause)))
);
