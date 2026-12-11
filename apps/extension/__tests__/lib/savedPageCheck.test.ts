/// <reference types="bun" />

import { describe, expect, it, TestClock } from "@teak/effect-test";
import { Effect } from "effect";
import type { Browser } from "wxt/browser";
import {
  CHECK_DEBOUNCE_MS,
  makeSavedPageCheck,
  MAX_CHECKS_PER_MINUTE,
  MAX_REQUESTS_PER_MINUTE,
  SAVED_CACHE_MS,
} from "../../lib/savedPageCheck";
import { memoryArea } from "../helpers/chromeStorage";
import { apiEffectClient, TEAK_API } from "../helpers/teakClient";

const SAVED_URL = "https://example.com/saved";
const NEW_URL = "https://example.com/new";

/** Moves the TestClock, then lets the requests it started answer. */
const advance = (ms: number) =>
  Effect.gen(function* () {
    yield* TestClock.adjust(ms);
    for (let i = 0; i < 5; i++) {
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 0)));
      yield* Effect.yieldNow;
    }
  });

function setup({
  savedUrls = [SAVED_URL],
  signedIn = true,
  recentRequests = 0,
  respond,
}: {
  recentRequests?: number;
  respond?: (url: string) => Response | Promise<Response>;
  savedUrls?: string[];
  signedIn?: boolean;
} = {}) {
  const badges = new Map<number, boolean>();
  const requested: string[] = [];
  const storage = memoryArea(new Map());
  const account = { id: signedIn ? "owner" : undefined } as {
    id: string | undefined;
  };
  return makeSavedPageCheck({
    owner: Effect.sync(() => account.id),
    paint: (tabId, saved) =>
      Effect.sync(() => {
        badges.set(tabId, saved);
      }),
    recentRequests: () => recentRequests,
    client: () =>
      apiEffectClient(async (path) => {
        const url = new URL(path, TEAK_API).searchParams.get("url");
        requested.push(url ?? "");
        if (!signedIn) {
          return null;
        }
        return await (respond?.(url ?? "") ??
          Response.json({
            cardId: savedUrls.includes(url ?? "") ? "card-1" : null,
          }));
      }),
    storage: storage as unknown as Browser.storage.StorageArea,
  }).pipe(
    Effect.map((checker) => ({ account, badges, checker, requested, storage }))
  );
}

describe("the saved-page badge", () => {
  it.effect(
    "shows ✓ on a tab whose page is in Teak, and nothing otherwise",
    () =>
      Effect.gen(function* () {
        const { badges, checker } = yield* setup();
        yield* checker.check({ id: 1, url: SAVED_URL });
        yield* checker.check({ id: 2, url: NEW_URL });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(badges.get(1)).toBe(true);
        expect(badges.get(2)).toBe(false);
      })
  );

  for (const [name, tab] of [
    ["a chrome:// page", { id: 1, url: "chrome://extensions" }],
    [
      "the Chrome Web Store",
      { id: 1, url: "https://chromewebstore.google.com/detail/x" },
    ],
    ["a file:// page", { id: 1, url: "file:///tmp/a.html" }],
    ["a blob: page", { id: 1, url: "blob:https://example.com/1" }],
    ["an incognito tab", { id: 1, url: SAVED_URL, incognito: true }],
  ] as const) {
    it.effect(`never asks Teak about ${name}`, () =>
      Effect.gen(function* () {
        const { badges, checker, requested } = yield* setup();
        yield* checker.check(tab);
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(requested).toEqual([]);
        expect(badges.get(1)).not.toBe(true);
      })
    );
  }

  it.effect("shows no badge while signed out", () =>
    Effect.gen(function* () {
      const { badges, checker } = yield* setup({ signedIn: false });
      yield* checker.check({ id: 1, url: SAVED_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      expect(badges.get(1)).toBe(false);
    })
  );

  it.effect(
    "waits for a tab to settle, asking once for quick repeated events",
    () =>
      Effect.gen(function* () {
        const { badges, checker, requested } = yield* setup();
        yield* checker.check({ id: 1, url: SAVED_URL });
        yield* advance(CHECK_DEBOUNCE_MS - 1);
        expect(requested).toEqual([]);
        yield* checker.check({ id: 1, url: SAVED_URL });
        yield* advance(CHECK_DEBOUNCE_MS - 1);
        expect(requested).toEqual([]);
        yield* advance(1);
        expect(requested).toEqual([SAVED_URL]);
        expect(badges.get(1)).toBe(true);
      })
  );

  it.effect(
    "asks once per page, without its fragment, but keeps hash routes",
    () =>
      Effect.gen(function* () {
        const { badges, checker, requested } = yield* setup();
        yield* checker.check({
          id: 1,
          url: `${SAVED_URL}#access_token=secret`,
        });
        yield* advance(CHECK_DEBOUNCE_MS);
        yield* checker.check({ id: 1, url: `${SAVED_URL}#section-2` });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(badges.get(1)).toBe(true);
        yield* checker.check({ id: 1, url: `${SAVED_URL}#/inbox` });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(requested).toEqual([SAVED_URL, `${SAVED_URL}#/inbox`]);
      })
  );

  it.effect("reuses an answer for five minutes, then asks again", () =>
    Effect.gen(function* () {
      const { checker, requested } = yield* setup();
      yield* checker.check({ id: 1, url: SAVED_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      yield* advance(SAVED_CACHE_MS - CHECK_DEBOUNCE_MS - 1);
      yield* checker.check({ id: 2, url: SAVED_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      expect(requested).toEqual([SAVED_URL]);
      yield* advance(1);
      yield* checker.check({ id: 3, url: SAVED_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      expect(requested).toEqual([SAVED_URL, SAVED_URL]);
    })
  );

  it.effect("asks once for a page open in two tabs at the same time", () =>
    Effect.gen(function* () {
      const { badges, checker, requested } = yield* setup();
      yield* checker.check({ id: 1, url: SAVED_URL });
      yield* checker.check({ id: 2, url: SAVED_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      expect(requested).toEqual([SAVED_URL]);
      expect(badges.get(1)).toBe(true);
      expect(badges.get(2)).toBe(true);
    })
  );

  it.effect("a page saved by the extension shows ✓ without asking Teak", () =>
    Effect.gen(function* () {
      const { badges, checker, requested } = yield* setup({ savedUrls: [] });
      yield* checker.markSaved(NEW_URL, "owner");
      yield* checker.check({ id: 1, url: NEW_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      expect(requested).toEqual([]);
      expect(badges.get(1)).toBe(true);
    })
  );

  it.effect("never paints an answer for a page the tab has already left", () =>
    Effect.gen(function* () {
      let answer: (response: Response) => void = () => undefined;
      const { badges, checker } = yield* setup({
        respond: (url) =>
          url === SAVED_URL
            ? new Promise<Response>((resolve) => {
                answer = resolve;
              })
            : Response.json({ cardId: null }),
      });
      yield* checker.check({ id: 1, url: SAVED_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      yield* checker.check({ id: 1, url: NEW_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      answer(Response.json({ cardId: "card-1" }));
      yield* advance(0);
      expect(badges.get(1)).toBe(false);
    })
  );

  it.effect("a new page clears the last page's ✓ before it is checked", () =>
    Effect.gen(function* () {
      const { badges, checker } = yield* setup();
      yield* checker.check({ id: 1, url: SAVED_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      expect(badges.get(1)).toBe(true);
      yield* checker.check({ id: 1, url: NEW_URL });
      expect(badges.get(1)).toBe(false);
    })
  );

  it.effect(
    `stops after ${MAX_CHECKS_PER_MINUTE} checks a minute and resumes after it`,
    () =>
      Effect.gen(function* () {
        const { checker, requested } = yield* setup();
        for (let tab = 1; tab <= MAX_CHECKS_PER_MINUTE + 10; tab++) {
          yield* checker.check({ id: tab, url: `https://example.com/${tab}` });
          yield* advance(CHECK_DEBOUNCE_MS);
        }
        expect(requested).toHaveLength(MAX_CHECKS_PER_MINUTE);
        yield* advance(60_000);
        yield* checker.check({ id: 999, url: "https://example.com/later" });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(requested).toHaveLength(MAX_CHECKS_PER_MINUTE + 1);
      })
  );

  it.effect(
    "leaves the rest of the request budget to saves and the popup",
    () =>
      Effect.gen(function* () {
        const { checker, requested } = yield* setup({
          recentRequests: MAX_REQUESTS_PER_MINUTE,
        });
        yield* checker.check({ id: 1, url: SAVED_URL });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(requested).toEqual([]);
      })
  );

  it.effect(
    "a 429 pauses checks for its Retry-After, and clears the badge",
    () =>
      Effect.gen(function* () {
        const replies = [
          Response.json(
            { code: "RATE_LIMITED" },
            { status: 429, headers: { "Retry-After": "30" } }
          ),
          Response.json({ cardId: "card-1" }),
        ];
        const { badges, checker, requested } = yield* setup({
          respond: () => replies.shift() ?? Response.json({ cardId: null }),
        });
        yield* checker.check({ id: 1, url: SAVED_URL });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(badges.get(1)).toBe(false);
        yield* checker.check({ id: 2, url: NEW_URL });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(requested).toHaveLength(1);
        yield* advance(30_000);
        yield* checker.check({ id: 2, url: NEW_URL });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(requested).toHaveLength(2);
        expect(badges.get(2)).toBe(true);
      })
  );

  it.effect(
    "leaves a tab alone while a save is showing its own state there",
    () =>
      Effect.gen(function* () {
        const { badges, checker } = yield* setup();
        const release = checker.hold(1);
        yield* checker.check({ id: 1, url: SAVED_URL });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(badges.has(1)).toBe(false);
        release();
        yield* checker.check({ id: 1, url: SAVED_URL });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(badges.get(1)).toBe(true);
      })
  );

  it.effect(
    "an answer that arrives after sign-out is never kept for the next account",
    () =>
      Effect.gen(function* () {
        let answer: (response: Response) => void = () => undefined;
        let calls = 0;
        const { checker, requested } = yield* setup({
          respond: () => {
            calls += 1;
            return calls === 1
              ? new Promise<Response>((resolve) => {
                  answer = resolve;
                })
              : Response.json({ cardId: null });
          },
        });
        yield* checker.check({ id: 1, url: SAVED_URL });
        yield* advance(CHECK_DEBOUNCE_MS);
        yield* checker.clear([1]);
        answer(Response.json({ cardId: "old-account-card" }));
        yield* advance(0);
        yield* checker.check({ id: 2, url: SAVED_URL });
        yield* advance(CHECK_DEBOUNCE_MS);
        expect(requested).toEqual([SAVED_URL, SAVED_URL]);
      })
  );

  it.effect("one account never sees another account's answer", () =>
    Effect.gen(function* () {
      const { account, badges, checker, requested } = yield* setup();
      yield* checker.check({ id: 1, url: SAVED_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      expect(badges.get(1)).toBe(true);
      yield* checker.markSaved(NEW_URL, "owner");
      account.id = "someone-else";
      yield* checker.check({ id: 2, url: SAVED_URL });
      yield* checker.check({ id: 3, url: NEW_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      expect(requested).toEqual([SAVED_URL, SAVED_URL, NEW_URL]);
    })
  );

  it.effect("sign-out forgets every answer and clears every badge", () =>
    Effect.gen(function* () {
      const { badges, checker, requested } = yield* setup();
      yield* checker.check({ id: 1, url: SAVED_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      yield* checker.clear([1, 2]);
      expect(badges.get(1)).toBe(false);
      expect(badges.get(2)).toBe(false);
      yield* checker.check({ id: 1, url: SAVED_URL });
      yield* advance(CHECK_DEBOUNCE_MS);
      expect(requested).toEqual([SAVED_URL, SAVED_URL]);
    })
  );

  it.live("debounces on the real clock too", () =>
    Effect.gen(function* () {
      const { badges, checker, requested } = yield* setup();
      yield* checker.check({ id: 1, url: SAVED_URL });
      yield* Effect.sleep(CHECK_DEBOUNCE_MS + 50);
      expect(requested).toEqual([SAVED_URL]);
      expect(badges.get(1)).toBe(true);
    })
  );
});
