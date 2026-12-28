import { Effect } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import type { AppStore, DehydratedEntry } from "./appStore/store";
import { StoreService } from "./appStore/ui";
import { type PageData, readPage, readScreen, readToken } from "./pageData";
import { listen } from "./scoped";
import {
  APP_PAGE_PATH,
  FRESH_PAGE_HEADER,
  KEEP_PAGE_MESSAGE,
  PAGE_GONE_STATUS,
} from "./share/appPages";
import { endKeptPages, forgotten } from "./share/forgetPages";

/**
 * The service worker opens a library page it kept from the last visit at once
 * and asks the server for it again (lib/share/shareWorker.ts). The app runs on
 * the kept page meanwhile, and here takes over what the server answers.
 */

const FRESH_PAGE_TIMEOUT = "20 seconds";

const askForFreshPage = Effect.suspend(() =>
  HttpClient.execute(
    HttpClientRequest.get(window.location.pathname).pipe(
      HttpClientRequest.setHeader(FRESH_PAGE_HEADER, "1")
    )
  )
).pipe(
  Effect.flatMap(HttpClientResponse.filterStatusOk),
  Effect.flatMap((response) =>
    response.status === PAGE_GONE_STATUS
      ? Effect.succeed(null)
      : Effect.map(response.text, (html) =>
          new DOMParser().parseFromString(html, "text/html")
        )
  ),
  Effect.timeout(FRESH_PAGE_TIMEOUT),
  Effect.provide(FetchHttpClient.layer),
  Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch)
);

const appFile = (page: Document) =>
  page.querySelector('script[type="module"][src]')?.getAttribute("src");

/** Loads the server's page in place of this one, which is of no more use. */
const startOver = Effect.andThen(
  Effect.sync(() => window.location.reload()),
  Effect.never
);

/**
 * Opens `kept` in the store. The Effect it gives waits for the server's page,
 * puts its answers in place, and gives its token, or null when the page never
 * came. It starts over when the session is no longer this person's, and on a
 * newer version of the app nobody has touched yet.
 */
export const openKeptPage = Effect.fnUntraced(function* (
  store: AppStore,
  kept: PageData,
  entries: readonly DehydratedEntry[]
) {
  const takeFresh = store.hydrateKept(entries);
  let touched = false;
  const touch = () => {
    touched = true;
  };
  yield* Effect.forEach(
    ["pointerdown", "keydown", "wheel", "touchstart"],
    (type) => listen(window, type, touch, { capture: true, passive: true }),
    { discard: true }
  );
  return yield* Effect.gen(function* () {
    const page = yield* askForFreshPage;
    const fresh = page && readPage(page);
    if (
      page === null ||
      (fresh && fresh.session.userId !== kept.session.userId)
    ) {
      yield* endKeptPages;
      return yield* startOver;
    }
    const token = readToken(page);
    if (!(fresh && token)) {
      takeFresh(null);
      return null;
    }
    if (appFile(page) !== appFile(document) && !touched) {
      return yield* startOver;
    }
    takeFresh([...fresh.entries, ...(readScreen(page)?.entries ?? [])]);
    return token;
  }).pipe(
    Effect.catch(() =>
      Effect.sync(() => {
        takeFresh(null);
        return null;
      })
    ),
    Effect.cached
  );
});

/**
 * Has the worker keep this page again as the person leaves it, when its cards,
 * folders or look changed since the server drew it.
 */
export const keepPageKept = Effect.gen(function* () {
  const { pathname, search } = window.location;
  if (!(APP_PAGE_PATH.test(pathname) && search === "")) {
    return;
  }
  const store = yield* StoreService;
  const shown = store.dehydrate().map(({ queryKey }) => queryKey);
  const answers = () =>
    JSON.stringify([
      forgotten.times,
      ...shown.map((queryKey) => store.getQueryData(queryKey)),
    ]);
  let last = answers();
  yield* listen(document, "visibilitychange", () => {
    if (document.visibilityState !== "hidden" || forgotten.forGood) {
      return;
    }
    const now = answers();
    if (now !== last) {
      last = now;
      navigator.serviceWorker?.controller?.postMessage({
        path: pathname,
        type: KEEP_PAGE_MESSAGE,
      });
    }
  });
});
