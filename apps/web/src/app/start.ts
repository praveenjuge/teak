import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { Context, Effect, Layer, Option } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as BrowserRouter from "effect/ui/html/BrowserRouter";
import * as HtmlHydrate from "effect/ui/html/HtmlHydrate";
import * as Router from "effect/ui/Router";
import { PageFailed } from "@/components/feedback/PageFailed";
import { showToastsIn } from "@/components/ui/toast";
import { followAppStore, makeAppStore } from "@/lib/appQueryClient";
import { PageRoute, ROUTES_BASE } from "@/lib/appRoutes";
import { pageCodeAtom } from "@/lib/approachPage";
import { openSession } from "@/lib/appSession";
import type { AppStore } from "@/lib/appStore/store";
import { StoreService } from "@/lib/appStore/ui";
import { keepFocus } from "@/lib/keepFocus";
import {
  readPage,
  readScreen,
  readShell,
  readToken,
  type ScreenData,
} from "@/lib/pageData";
import { routerAtom } from "@/lib/routerAtom";
import { openKeptPage } from "@/lib/savedPage";
import { heard, listen } from "@/lib/scoped";
import { SCREEN_ARRIVED, screenPendingAtom } from "@/lib/screenArrival";
import { App } from "./App";
import { loadPage } from "./pages";
import { appServices, type SessionTokens } from "./services";

const element = (id: string) => document.getElementById(id);

/** The streamed screen, once all of it is here and the page shows it. */
const arrivedScreen = () => (element("screen-html") ? undefined : readScreen());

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
      take(arrivedScreen());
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
  const page = readPage();
  const shell = readShell();
  if (!(container && page && shell)) {
    return;
  }
  const store = yield* makeAppStore();
  yield* followAppStore(store);
  const token = readToken();
  let tokens: SessionTokens = { pageToken: token ?? null };
  if (token === undefined) {
    // A page this browser kept, which comes whole from its disk.
    if (document.readyState === "loading") {
      yield* heard(document, "DOMContentLoaded");
    }
    const arrivingToken = yield* openKeptPage(store, page, [
      ...page.entries,
      ...(arrivedScreen()?.entries ?? []),
    ]);
    yield* Effect.forkScoped(arrivingToken);
    tokens = { arrivingToken, pageToken: null };
  } else {
    store.hydrate(page.entries);
  }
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
  const screen = page.pending ? arrivedScreen() : undefined;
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
    yield* keepFocus;
    yield* appServices(router, page.session, tokens);
    // The page's buttons show before they work; this marks the moment they
    // do, which end-to-end tests wait for before clicking.
    document.documentElement.dataset.hydrated = "";
    return yield* Effect.never;
  }).pipe(Effect.provideContext(services));
}).pipe(
  Effect.scoped,
  Effect.tapCause((cause) => Effect.sync(() => captureClientException(cause)))
);
