/// <reference types="bun" />

import { describe, expect, it, TestClock } from "@teak/effect-test";
import { Effect, Fiber } from "effect";
import { englishMessages } from "@teak/i18n";
import type { Browser } from "wxt/browser";
import { backgroundStrings } from "../../lib/locale";
import { makeSaveShortcut } from "../../lib/saveShortcut";
import { type BadgeState, ERROR_BADGE_MS } from "../../lib/toolbarBadge";
import type { TeakSaveResponse } from "../../types/messages";

const PAGE = "https://example.com/article";
const LIMIT_TITLE = "Limit reached\nUpgrade";
const { toolbar } = backgroundStrings("en", englishMessages);

function setup(
  save: (url: string) => Promise<TeakSaveResponse>,
  {
    language = () => toolbar,
    popupOpens = true,
    showing,
  }: {
    language?: () => typeof toolbar;
    popupOpens?: boolean;
    showing?: () => string | undefined;
  } = {}
) {
  const painted: { state: BadgeState; tabId: number; title?: string }[] = [];
  const saved: string[] = [];
  const savedFrom: number[] = [];
  const refreshed: { tabId: number; url?: string }[] = [];
  let held = 0;
  let popups = 0;
  let lastTab: Browser.tabs.Tab | undefined;
  return makeSaveShortcut({
    cardLimitTitle: Effect.succeed(LIMIT_TITLE),
    currentUrl: () => Effect.sync(() => (showing ? showing() : lastTab?.url)),
    hold: () => {
      held += 1;
      return () => {
        held -= 1;
      };
    },
    openPopup: Effect.sync(() => {
      popups += 1;
      return popupOpens;
    }),
    paint: (tabId, state, title) =>
      Effect.sync(() => {
        painted.push({ state, tabId, title });
      }),
    refresh: (tab) =>
      Effect.sync(() => {
        refreshed.push({ tabId: tab.id ?? -1, url: tab.url });
      }),
    save: (url, tabId) =>
      Effect.suspend(() => {
        saved.push(url);
        savedFrom.push(tabId);
        return Effect.promise(() => save(url));
      }),
    toolbar: Effect.sync(language),
  }).pipe(
    Effect.map((shortcut) => {
      const start = (target: Browser.tabs.Tab | undefined) =>
        Effect.suspend(() => {
          lastTab = target;
          return Effect.forkChild(shortcut(target));
        });
      return {
        held: () => held,
        painted,
        popups: () => popups,
        refreshed,
        saved,
        savedFrom,
        start,
        /** Presses the shortcut and waits it out, error badge included. */
        shortcut: (target: Browser.tabs.Tab | undefined) =>
          Effect.gen(function* () {
            const fiber = yield* start(target);
            yield* TestClock.adjust(ERROR_BADGE_MS);
            yield* Fiber.join(fiber);
          }),
      };
    })
  );
}

const tab = (url?: string, id = 7) => ({ id, url }) as Browser.tabs.Tab;

describe("the save shortcut", () => {
  it.effect("shows … while saving, then ✓ Saved to Teak", () =>
    Effect.gen(function* () {
      const run = yield* setup(async () => ({ status: "saved", cardId: "c1" }));
      yield* run.shortcut(tab(PAGE));
      expect(run.saved).toEqual([PAGE]);
      expect(run.savedFrom).toEqual([7]);
      expect(run.painted).toEqual([
        { state: "saving", tabId: 7, title: undefined },
        { state: "saved", tabId: 7, title: "Saved to Teak" },
      ]);
      expect(run.popups()).toBe(0);
      expect(run.held()).toBe(0);
    })
  );

  it.effect(
    "a tab that moved to another page while saving gets that page's badge, not ✓",
    () =>
      Effect.gen(function* () {
        let showing = PAGE;
        const run = yield* setup(
          () => {
            showing = "https://example.com/next";
            return Promise.resolve({ status: "saved", cardId: "c1" });
          },
          { showing: () => showing }
        );
        yield* run.shortcut(tab(PAGE));
        expect(run.painted.map((paint) => paint.state)).toEqual(["saving"]);
        expect(run.refreshed).toEqual([
          { tabId: 7, url: "https://example.com/next" },
        ]);
      })
  );

  it.effect("a page already in Teak shows ✓ Already in Teak", () =>
    Effect.gen(function* () {
      const run = yield* setup(async () => ({
        status: "duplicate",
        cardId: "c1",
      }));
      yield* run.shortcut(tab(PAGE));
      expect(run.painted.at(-1)).toEqual({
        state: "saved",
        tabId: 7,
        title: "Already in Teak",
      });
    })
  );

  it.effect(
    "two quick presses on one page make one save and show its result twice",
    () =>
      Effect.gen(function* () {
        let finish: (result: TeakSaveResponse) => void = () => undefined;
        const run = yield* setup(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            })
        );
        const first = yield* run.start(tab(PAGE));
        const second = yield* run.start(tab(PAGE));
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        finish({ status: "saved", cardId: "c1" });
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        expect(run.saved).toEqual([PAGE]);
        expect(
          run.painted.filter((paint) => paint.state === "saved")
        ).toHaveLength(2);
      })
  );

  for (const [url, message] of [
    ["chrome://extensions", "Cannot save content from chrome: pages."],
    [undefined, "Cannot save content from this page."],
  ] as const) {
    it.effect(
      `refuses ${url} with ! for four seconds, then restores the badge`,
      () =>
        Effect.gen(function* () {
          const run = yield* setup(async () => ({
            status: "saved",
            cardId: "c1",
          }));
          const fiber = yield* run.start(tab(url));
          yield* TestClock.adjust(ERROR_BADGE_MS - 1);
          expect(run.refreshed).toEqual([]);
          yield* TestClock.adjust(1);
          yield* Fiber.join(fiber);
          expect(run.saved).toEqual([]);
          expect(run.painted).toHaveLength(1);
          expect(run.painted[0]?.state).toBe("error");
          expect(run.painted[0]?.title).toStartWith(message);
          expect(run.refreshed.map((entry) => entry.tabId)).toEqual([7]);
        })
    );
  }

  it.effect(
    "signed out, it opens the popup to sign in instead of showing an error",
    () =>
      Effect.gen(function* () {
        const run = yield* setup(async () => ({ status: "unauthenticated" }));
        yield* run.shortcut(tab(PAGE));
        expect(run.popups()).toBe(1);
        expect(run.painted.map((paint) => paint.state)).toEqual(["saving"]);
        expect(run.refreshed.map((entry) => entry.tabId)).toEqual([7]);
      })
  );

  it.effect("at the card limit, it opens the popup's upgrade prompt", () =>
    Effect.gen(function* () {
      const run = yield* setup(async () => ({
        status: "error",
        code: "CARD_LIMIT_REACHED",
        message: "limit",
      }));
      yield* run.shortcut(tab(PAGE));
      expect(run.popups()).toBe(1);
    })
  );

  it.effect(
    "at the card limit without a popup, ! shows the card-limit title",
    () =>
      Effect.gen(function* () {
        const run = yield* setup(
          async () => ({
            status: "error",
            code: "CARD_LIMIT_REACHED",
            message: "limit",
          }),
          { popupOpens: false }
        );
        yield* run.shortcut(tab(PAGE));
        expect(run.painted.at(-1)).toEqual({
          state: "error",
          tabId: 7,
          title: LIMIT_TITLE,
        });
      })
  );

  it.effect("when the browser won't open the popup, ! says to sign in", () =>
    Effect.gen(function* () {
      const run = yield* setup(async () => ({ status: "unauthenticated" }), {
        popupOpens: false,
      });
      yield* run.shortcut(tab(PAGE));
      expect(run.painted.at(-1)).toEqual({
        state: "error",
        tabId: 7,
        title: "Sign in to Teak to save this page.",
      });
    })
  );

  for (const [error, title] of [
    [
      { code: "RATE_LIMITED", message: "slow down" },
      "Too many saves. Try again in a minute.",
    ],
    [{ message: "Couldn't reach Teak." }, "Couldn't save. Try again."],
  ] as const) {
    it.effect(`a failed save shows ! "${title}" for four seconds`, () =>
      Effect.gen(function* () {
        const run = yield* setup(async () => ({ status: "error", ...error }));
        const fiber = yield* run.start(tab(PAGE));
        yield* TestClock.adjust(ERROR_BADGE_MS - 1);
        expect(run.refreshed).toEqual([]);
        expect(run.held()).toBe(1);
        yield* TestClock.adjust(1);
        yield* Fiber.join(fiber);
        expect(run.painted.at(-1)).toEqual({ state: "error", tabId: 7, title });
        expect(run.refreshed.map((entry) => entry.tabId)).toEqual([7]);
        expect(run.held()).toBe(0);
      })
    );
  }

  it.effect("does nothing without a tab", () =>
    Effect.gen(function* () {
      const run = yield* setup(async () => ({ status: "saved", cardId: "c1" }));
      yield* run.shortcut(undefined);
      expect(run.painted).toEqual([]);
      expect(run.saved).toEqual([]);
    })
  );
});
