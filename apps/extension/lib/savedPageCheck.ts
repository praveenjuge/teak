import { Clock, Effect, Fiber, FiberMap, Option } from "effect";
import type { TeakEffectClient } from "teak-sdk/effect";
import type { Browser } from "wxt/browser";
import { browserCall, readStored } from "./browserCall";
import { isRestrictedUrl, parseUrl } from "./restrictedUrl";

export const SAVED_CACHE_MS = 5 * 60_000;
export const CHECK_DEBOUNCE_MS = 400;
export const MAX_CHECKS_PER_MINUTE = 30;
/** All of the extension's API requests a minute (the API allows 120). Past
 * this, badge checks stop so saves and the popup keep the rest. */
export const MAX_REQUESTS_PER_MINUTE = 80;
const MINUTE_MS = 60_000;
const CACHE_PREFIX = "saved:";

export interface CheckedTab {
  id?: number;
  incognito?: boolean;
  url?: string;
}

type Lookup = "saved" | "unsaved" | "unknown" | "skipped";

export interface SavedPageCheckDependencies {
  /** The Teak API, without retries: a check that fails is just skipped. */
  client: () => TeakEffectClient;
  owner: Effect.Effect<string | undefined>;
  paint: (tabId: number, saved: boolean) => Effect.Effect<void>;
  recentRequests: () => number;
  storage: Browser.storage.StorageArea;
}

export function checkableUrl(url?: string): string | null {
  if (!url || isRestrictedUrl(url)) {
    return null;
  }
  return Option.getOrNull(
    Option.map(
      Option.filter(
        parseUrl(url),
        (parsed) => parsed.protocol === "http:" || parsed.protocol === "https:"
      ),
      String
    )
  );
}

/** The address the badge asks Teak about. A fragment never changes the
 * answer (`urlKey` ignores it, except `#/` and `#!` routes), so it isn't
 * sent: in-page links cost no request, and a token in a fragment stays put. */
const badgeUrl = (url?: string): string | null => {
  const checkable = checkableUrl(url);
  if (!checkable) {
    return null;
  }
  const parsed = new URL(checkable);
  if (!(parsed.hash.startsWith("#/") || parsed.hash.startsWith("#!"))) {
    parsed.hash = "";
  }
  return parsed.toString();
};

/**
 * The saved-page badge: whether each tab's page is in Teak, checked a moment
 * after the tab settles, cached per account for a few minutes, and kept
 * within a request budget so saves and the popup keep the rest. Time runs on
 * Effect's Clock, so tests move it with TestClock.
 */
export const makeSavedPageCheck = ({
  owner,
  paint,
  recentRequests,
  client,
  storage,
}: SavedPageCheckDependencies) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    // One pending check per tab: a newer one interrupts it.
    const timers = yield* FiberMap.make<number>();
    const generations = new Map<number, number>();
    const shownUrls = new Map<number, string>();
    const holds = new Map<number, number>();
    const inFlight = new Map<string, Fiber.Fiber<Lookup>>();
    const checksAt: number[] = [];
    let pausedUntil = 0;
    // Moves on sign-out, so an answer for the old account is never kept.
    let epoch = 0;

    const isCurrent = (tabId: number, generation: number) =>
      generations.get(tabId) === generation && !holds.get(tabId);

    // Each account's answers sit under its own keys, so one account never
    // sees whether a page is in another's library.
    const cacheKey = (account: string, url: string) =>
      `${CACHE_PREFIX}${account}:${url}`;

    const readCache = Effect.fn("savedPageCheck.readCache")(function* (
      account: string,
      url: string
    ) {
      const entry = (yield* readStored(storage, cacheKey(account, url))) as
        | { at?: unknown; saved?: unknown }
        | undefined;
      const now = yield* Clock.currentTimeMillis;
      if (typeof entry?.at !== "number" || now - entry.at >= SAVED_CACHE_MS) {
        return;
      }
      return entry.saved === true ? ("saved" as const) : ("unsaved" as const);
    });

    const writeCache = (account: string, url: string, saved: boolean) =>
      Effect.flatMap(Clock.currentTimeMillis, (at) =>
        browserCall("storage.set", () =>
          storage.set({ [cacheKey(account, url)]: { saved, at } })
        )
      );

    const withinBudget = Effect.map(Clock.currentTimeMillis, (now) => {
      while (checksAt.length > 0 && now - checksAt[0] >= MINUTE_MS) {
        checksAt.shift();
      }
      return (
        now >= pausedUntil &&
        checksAt.length < MAX_CHECKS_PER_MINUTE &&
        recentRequests() < MAX_REQUESTS_PER_MINUTE
      );
    });

    const ask = (account: string, url: string): Effect.Effect<Lookup> =>
      Effect.gen(function* () {
        checksAt.push(yield* Clock.currentTimeMillis);
        const askedIn = epoch;
        const cardId = yield* client().cards.duplicate(url);
        if (askedIn !== epoch) {
          return "unknown" as const;
        }
        const saved = cardId !== null;
        yield* writeCache(account, url, saved);
        return saved ? ("saved" as const) : ("unsaved" as const);
      }).pipe(
        Effect.catchTag("TeakApiError", (error) =>
          Effect.gen(function* () {
            if (error.kind === "rate_limited") {
              // Retry-After, as the SDK read it against the real clock.
              const wait = error.retryAt ? error.retryAt - Date.now() : 0;
              pausedUntil =
                (yield* Clock.currentTimeMillis) +
                (wait > 0 ? wait : MINUTE_MS);
            }
            return "unknown" as const;
          })
        ),
        Effect.orElseSucceed(() => "unknown" as const),
        Effect.withSpan("savedPageCheck.ask")
      );

    const lookup = Effect.fn("savedPageCheck.lookup")(function* (url: string) {
      const account = yield* owner;
      if (!account) {
        return "unknown" as const;
      }
      const cached = yield* readCache(account, url).pipe(
        Effect.orElseSucceed(() => undefined)
      );
      if (cached) {
        return cached;
      }
      const flightKey = cacheKey(account, url);
      const running = inFlight.get(flightKey);
      if (running) {
        return yield* Fiber.join(running);
      }
      if (!(yield* withinBudget)) {
        return "skipped" as const;
      }
      const fiber = yield* ask(account, url).pipe(
        Effect.ensuring(Effect.sync(() => inFlight.delete(flightKey))),
        Effect.forkIn(scope)
      );
      inFlight.set(flightKey, fiber);
      return yield* Fiber.join(fiber);
    });

    const run = (tabId: number, url: string, generation: number) =>
      Effect.gen(function* () {
        const result = yield* lookup(url);
        if (result === "skipped" || !isCurrent(tabId, generation)) {
          return;
        }
        yield* paint(tabId, result === "saved");
      });

    const check = (tab: CheckedTab): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (tab.id === undefined) {
          return;
        }
        const tabId = tab.id;
        const generation = (generations.get(tabId) ?? 0) + 1;
        generations.set(tabId, generation);
        yield* FiberMap.remove(timers, tabId);
        const url = tab.incognito ? null : badgeUrl(tab.url);
        const previous = shownUrls.get(tabId);
        if (url) {
          shownUrls.set(tabId, url);
        } else {
          shownUrls.delete(tabId);
        }
        if (previous !== url && !holds.get(tabId)) {
          yield* paint(tabId, false);
        }
        if (!url) {
          return;
        }
        yield* FiberMap.run(
          timers,
          tabId,
          Effect.andThen(
            Effect.sleep(CHECK_DEBOUNCE_MS),
            run(tabId, url, generation)
          )
        );
      });

    const dropAnswers = Effect.gen(function* () {
      epoch += 1;
      inFlight.clear();
      yield* FiberMap.clear(timers);
      for (const tabId of generations.keys()) {
        generations.set(tabId, (generations.get(tabId) ?? 0) + 1);
      }
      shownUrls.clear();
      const all = yield* browserCall("storage.get", () => storage.get(null));
      const keys = Object.keys(all).filter((key) =>
        key.startsWith(CACHE_PREFIX)
      );
      if (keys.length > 0) {
        yield* browserCall("storage.remove", () => storage.remove(keys));
      }
    }).pipe(Effect.ignore({ log: "Debug" }));

    return {
      check,
      markSaved: (url: string, account: string | undefined) => {
        const key = badgeUrl(url);
        return key && account
          ? writeCache(account, key, true).pipe(Effect.ignore)
          : Effect.void;
      },
      /** Whether a save holds the tab's badge, as the shortcut does. */
      isHeld: (tabId: number) => Boolean(holds.get(tabId)),
      hold: (tabId: number) => {
        holds.set(tabId, (holds.get(tabId) ?? 0) + 1);
        let released = false;
        return () => {
          if (released) {
            return;
          }
          released = true;
          const count = (holds.get(tabId) ?? 1) - 1;
          if (count > 0) {
            holds.set(tabId, count);
          } else {
            holds.delete(tabId);
          }
        };
      },
      forget: (tabId: number) =>
        Effect.gen(function* () {
          yield* FiberMap.remove(timers, tabId);
          generations.delete(tabId);
          shownUrls.delete(tabId);
        }),
      /**
       * Drops every cached answer, so the next check asks Teak again: the
       * library changed somewhere else.
       */
      dropAnswers,
      clear: (tabIds: number[]) =>
        Effect.andThen(
          dropAnswers,
          Effect.forEach(tabIds, (tabId) => paint(tabId, false), {
            discard: true,
          })
        ),
    };
  });

export type SavedPageCheck = Effect.Success<
  ReturnType<typeof makeSavedPageCheck>
>;
