import { SETTINGS_PATHS } from "@teak/shared/web/webRoutes";
import {
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Scope,
  Stream,
} from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as HtmlServer from "effect/ui/html/HtmlServer";
import * as Router from "effect/ui/Router";
import { App } from "@/app/App";
import { isLibraryRoute, loadPage } from "@/app/pages";
import { makeAppStore } from "@/lib/appQueryClient";
import { PageRoute } from "@/lib/appRoutes";
import { openSession } from "@/lib/appSession";
import type { AppStore } from "@/lib/appStore/store";
import { StoreService } from "@/lib/appStore/ui";
import { appRelativePath, appReturnPath } from "@/lib/authUrls";
import { parseSettingsDialogParam } from "@/lib/commandPalette";
import type { AppSession } from "@/lib/pageData";
import {
  type PageLoad,
  pageQueriesLoad,
  SCREEN_GRACE_MS,
  streamedPageLoad,
} from "@/lib/pageQueries";
import { routerAtom } from "@/lib/routerAtom";
import { screenPendingAtom } from "@/lib/screenArrival";
import type { ClientFiles } from "./clientFiles";
import { pageDocument, pageHints, screenPiece } from "./pageDocument";
import { pageSession, signInForPage } from "./pageSession";
import type { RequestContext } from "./requestContext";
import { timed } from "./serverTiming";

const redirect = (location: string) =>
  new Response(null, { status: 307, headers: { Location: location } });

/** Whether the request takes a page; one that names other types only doesn't. */
const takesHtml = (request: Request) =>
  /(^|,)\s*(text\/html|\*\/\*)/.test(request.headers.get("accept") || "*/*");

/** Where an old `/settings?dialog=import` link goes now. */
const oldDialogLink = (route: PageRoute, url: URL) => {
  const dialog = url.searchParams.get("dialog");
  if (route._tag !== "Account" || dialog === null) {
    return null;
  }
  const tab = parseSettingsDialogParam(dialog);
  return appReturnPath(
    tab ? `${SETTINGS_PATHS.data}#${tab}` : SETTINGS_PATHS.account
  );
};

const readsFor = (
  store: AppStore,
  route: PageRoute,
  { pathname, search }: URL
): Effect.Effect<PageLoad> => {
  if (route._tag === "OpenLink") {
    // The check and the redirect happen in the browser.
    return Effect.succeed({});
  }
  const location = { pathname: appRelativePath(pathname), searchStr: search };
  return isLibraryRoute(route)
    ? streamedPageLoad(store, location)
    : Effect.as(pageQueriesLoad(store, location), {});
};

const encoder = new TextEncoder();

/**
 * A page of the app, as HTML the browser takes over. A library page whose
 * cards aren't in yet is sent with its skeleton at once, and its screen
 * follows in the same response when they are.
 */
export const renderPage = Effect.fn("web.page")(function* (
  request: Request,
  { nonce, session: signedIn, timings }: RequestContext,
  clientFiles: ClientFiles
) {
  if (!takesHtml(request)) {
    return new Response(null, { status: 406 });
  }
  const url = new URL(request.url);
  const route = Option.getOrThrow(PageRoute.parse(url.pathname + url.search));
  const moved = oldDialogLink(route, url);
  if (moved) {
    return redirect(moved);
  }
  const session = yield* pageSession(signedIn);
  if (!session) {
    return redirect(
      yield* signInForPage(signedIn, appRelativePath(url.pathname) + url.search)
    );
  }
  // One store per request, so one person's answers never reach another's page.
  // It lasts until the response's last byte, which may be a streamed one.
  const scope = yield* Scope.make();
  return yield* drawPage({
    clientFiles,
    closeStore: Scope.close(scope, Exit.void),
    nonce,
    route,
    session,
    store: yield* Scope.provide(makeAppStore(), scope),
    timings,
    url,
  }).pipe(Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))));
});

const drawPage = Effect.fnUntraced(function* ({
  clientFiles,
  closeStore,
  nonce,
  route,
  session,
  store,
  timings,
  url,
}: Pick<RequestContext, "nonce" | "timings"> & {
  readonly clientFiles: ClientFiles;
  readonly closeStore: Effect.Effect<void>;
  readonly route: PageRoute;
  readonly session: AppSession;
  readonly store: AppStore;
  readonly url: URL;
}) {
  openSession(store, session);
  const routing = yield* Effect.scoped(
    Layer.build(
      Router.static({ routes: PageRoute, url: PageRoute.print(route) })
    )
  );
  store.registry.set(routerAtom, Context.get(routing, Router.Router));
  const render = HtmlServer.renderToHtml(App, Router.props(PageRoute), {
    // Every read has answered or been given up by then, so it doesn't wait.
    budget: 0,
  }).pipe(
    Effect.provideContext(
      routing.pipe(
        Context.add(AtomRegistry.AtomRegistry, store.registry),
        Context.add(StoreService, store)
      )
    )
  );
  const [{ screen }] = yield* Effect.all(
    [readsFor(store, route, url), loadPage(route)],
    { concurrency: "unbounded" }
  );
  const pending =
    screen !== undefined &&
    Option.isNone(
      yield* Fiber.await(screen).pipe(Effect.timeoutOption(SCREEN_GRACE_MS))
    );
  yield* timings.since("loaders", "authed");

  store.registry.set(screenPendingAtom, pending);
  const rendered = yield* render.pipe(timed("render"));
  const { early, entry, scripts, styles } = clientFiles(route._tag);
  const [start, end] = pageDocument(rendered, {
    data: { entries: store.dehydrate(), pending, session },
    entry,
    nonce,
    scripts,
    styles,
  });
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    Link: pageHints(early),
  };
  if (!pending) {
    yield* closeStore;
    return new Response(start + end, { headers });
  }
  const rest = Effect.gen(function* () {
    const entries = yield* Fiber.join(screen);
    store.registry.set(screenPendingAtom, false);
    return screenPiece(yield* render, entries, nonce) + end;
  }).pipe(
    // The browser then reads the screen itself.
    Effect.catchCause((cause) =>
      Effect.as(Effect.logError("web.screen", cause), end)
    )
  );
  const body = Stream.concat(
    Stream.succeed(start),
    Stream.fromEffect(rest)
  ).pipe(
    Stream.map((piece) => encoder.encode(piece)),
    Stream.ensuring(closeStore)
  );
  return new Response(yield* Stream.toReadableStreamEffect(body), { headers });
});
