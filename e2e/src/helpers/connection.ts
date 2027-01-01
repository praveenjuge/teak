import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { until } from "../effect/waits";
import { setOnline } from "./page-hooks";
import type { Browser } from "./test";

const JOURNALS = ["teak-sync-", "teak-library-"];

/** Sockets go past `browser.route`: the page's own close with its connection. */
const socketsGoOffline = () => {
  const open = new Set<WebSocket>();
  window.WebSocket = class extends WebSocket {
    constructor(...args: ConstructorParameters<typeof WebSocket>) {
      super(...args);
      open.add(this);
      this.addEventListener("close", () => open.delete(this));
      if (!navigator.onLine) {
        this.close();
      }
    }
  };
  addEventListener("offline", () => {
    for (const socket of open) {
      socket.close();
    }
  });
};

/**
 * A connection the test drops (`false`) and brings back (`true`), from the
 * next page on. What was on its way as it dropped reaches the server, but the
 * answer never comes: the page can't tell that from a request that got
 * nowhere.
 */
export const shakyConnection = Effect.fnUntraced(function* (browser: Browser) {
  let online = true;
  yield* Effect.promise(() => browser.addInitScript(socketsGoOffline));
  yield* Effect.promise(() =>
    browser.route(/\/(?:v1|__upload)\//u, (route) => {
      if (!online) {
        return route.abort();
      }
      if (route.request.method === "GET") {
        return route.continue();
      }
      return runSpec(
        Effect.gen(function* () {
          const answer = yield* Effect.promise(() => route.fetch());
          const body = yield* Effect.promise(() => answer.body());
          const { headers, status } = answer;
          yield* Effect.promise(() =>
            online ? route.fulfill({ body, headers, status }) : route.abort()
          );
        })
      );
    })
  );
  // The device's own copy and journal open a moment after the page.
  const ready = until(
    "the page to be ready for going offline",
    Effect.promise(() =>
      browser.evaluate(
        // eslint-disable-next-line teak/no-promise-code -- This runs in the page, which has no Effect runtime.
        async (names) => {
          const all = await indexedDB.databases();
          return names.every((prefix) =>
            all.some(({ name }) => name?.startsWith(prefix))
          );
        },
        JOURNALS
      )
    ),
    (isReady) => isReady
  );
  return Effect.fnUntraced(function* (up: boolean) {
    if (!up) {
      yield* ready;
    }
    online = up;
    yield* setOnline(browser, up);
  });
});
