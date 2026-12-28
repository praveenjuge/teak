/// <reference types="bun" />

import { mock, spyOn } from "bun:test";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect, Fiber, Schedule, Stream } from "effect";
import type { Browser } from "wxt/browser";
import { makeContextMenuBuilder } from "../../lib/contextMenus";
import {
  ENGLISH_INLINE_LABELS,
  inlineLabels,
  withReason,
} from "../../lib/inlineLabels";
import {
  BackgroundLocale,
  LOCALE_KEY,
  LOCALE_OVERRIDE_KEY,
  readUiLocale,
  rememberAccountLocale,
  setPseudoLocale,
} from "../../lib/locale";
import { installChromeStorage } from "../helpers/chromeStorage";

type ChangeListener = (
  changes: Record<string, Browser.storage.StorageChange>,
  areaName: string
) => void;

const originalChrome = globalThis.chrome;
let items: Map<string, unknown>;
let listeners: Set<ChangeListener>;
let menus: { id?: string; title?: string; contexts?: string[] }[];

const store = (values: Record<string, unknown>) => {
  const changes: Record<string, Browser.storage.StorageChange> = {};
  for (const [key, value] of Object.entries(values)) {
    changes[key] = { oldValue: items.get(key), newValue: value };
    items.set(key, value);
  }
  for (const listener of listeners) {
    listener(changes, "local");
  }
};

const settle = Effect.sleep("10 millis");

/**
 * Waits for work the test can't join (a storage event loads a catalog,
 * then the menus rebuild) by its outcome, not a guessed delay: a busy CI
 * runner can take longer than any fixed sleep.
 */
const until = (done: () => boolean) =>
  Effect.sync(done).pipe(
    Effect.repeat({ until: (ok) => ok, schedule: Schedule.spaced("5 millis") }),
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => Effect.die(new Error("timed out waiting")),
    })
  );

const PSEUDO_TITLE = /^\[.*Ţéáķ ~+\]$/u;
const isPseudo = (menu: { title?: string }) =>
  PSEUDO_TITLE.test(menu.title ?? "");

beforeEach(() => {
  listeners = new Set();
  menus = [];
  items = installChromeStorage({
    contextMenus: {
      create: mock((properties: (typeof menus)[number]) => {
        menus.push(properties);
      }),
      removeAll: mock(() => {
        menus = [];
        return Promise.resolve();
      }),
    },
  });
  Object.assign(chrome.storage, {
    onChanged: {
      addListener: (listener: ChangeListener) => listeners.add(listener),
      removeListener: (listener: ChangeListener) => listeners.delete(listener),
    },
  });
});

afterEach(() => {
  globalThis.chrome = originalChrome;
});

describe("the account's language", () => {
  it.live("is stored from /v1/me and read back", () =>
    Effect.gen(function* () {
      yield* rememberAccountLocale("de");
      expect(items.get(LOCALE_KEY)).toBe("de");
      expect(yield* readUiLocale()).toBe("de");
    })
  );

  it.live("a language this version doesn't know falls back to English", () =>
    Effect.gen(function* () {
      items.set(LOCALE_KEY, "de");
      yield* rememberAccountLocale("tlh");
      expect(items.get(LOCALE_KEY)).toBe("en");
      items.set(LOCALE_KEY, "tlh");
      expect(yield* readUiLocale()).toBe("en");
    })
  );

  it.live(
    "a /v1/me without one (an older server) keeps the stored language",
    () =>
      Effect.gen(function* () {
        items.set(LOCALE_KEY, "ja");
        yield* rememberAccountLocale(undefined);
        expect(items.get(LOCALE_KEY)).toBe("ja");
      })
  );

  it.live("signed out with nothing stored is English", () =>
    Effect.gen(function* () {
      expect(yield* readUiLocale()).toBe("en");
    })
  );

  it.live(
    "writes only a change, so the menus don't rebuild on every popup",
    () =>
      Effect.gen(function* () {
        items.set(LOCALE_KEY, "fr");
        const set = spyOn(chrome.storage.local, "set");
        yield* rememberAccountLocale("fr");
        expect(set).not.toHaveBeenCalled();
      })
  );

  it.live("the pseudo-locale override counts only in development", () =>
    Effect.gen(function* () {
      items.set(LOCALE_KEY, "ko");
      yield* setPseudoLocale(true);
      expect(items.get(LOCALE_OVERRIDE_KEY)).toBe("en-XA");
      expect(yield* readUiLocale({ allowPseudo: false })).toBe("ko");
      expect(yield* readUiLocale({ allowPseudo: true })).toBe("en-XA");
      yield* setPseudoLocale(false);
      expect(yield* readUiLocale({ allowPseudo: true })).toBe("ko");
    })
  );
});

describe("context menus", () => {
  it.live("are built in English, then rebuilt when the language changes", () =>
    Effect.gen(function* () {
      const build = yield* makeContextMenuBuilder;
      const locale = yield* BackgroundLocale;
      yield* locale.changes.pipe(Stream.runForEach(build), Effect.forkScoped);
      yield* build(yield* locale.ready);
      expect(menus.map((menu) => menu.title)).toEqual([
        "Save Page to Teak",
        "Save Asset to Teak",
        "Save Text to Teak",
      ]);

      store({ [LOCALE_OVERRIDE_KEY]: "en-XA" });
      yield* until(() => menus.length === 3 && menus.every(isPseudo));
      expect(menus.map((menu) => menu.id)).toEqual([
        "save-page",
        "save-asset",
        "save-text",
      ]);
      for (const menu of menus) {
        expect(menu.title).toMatch(PSEUDO_TITLE);
      }
      expect((yield* locale.current).locale).toBe("en-XA");
    }).pipe(Effect.provide(BackgroundLocale.layer({ allowPseudo: true })))
  );

  it.live("ignore storage changes that aren't the language", () =>
    Effect.gen(function* () {
      const onChange = mock();
      const locale = yield* BackgroundLocale;
      yield* locale.ready;
      const fiber = yield* locale.changes.pipe(
        Stream.runForEach((strings) => Effect.sync(() => onChange(strings))),
        Effect.forkScoped
      );
      store({ teakOAuthState: { authenticated: true } });
      yield* settle;
      expect(onChange).not.toHaveBeenCalled();
      yield* Fiber.interrupt(fiber);
    }).pipe(Effect.provide(BackgroundLocale.layer()))
  );
});

describe("toolbar tooltips", () => {
  it.live("a woken worker waits for the stored language before painting", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        chrome.storage.local.set({ [LOCALE_KEY]: "de" })
      );
      yield* Effect.gen(function* () {
        const locale = yield* BackgroundLocale;
        expect((yield* locale.current).toolbar("alreadySaved")).toBe(
          "Already in Teak"
        );
        const { toolbar } = yield* locale.ready;
        expect(toolbar("alreadySaved")).toBe("Bereits in Teak");
        expect(toolbar("save")).toBe("In Teak speichern");
      }).pipe(Effect.provide(BackgroundLocale.layer({ allowPseudo: false })));
    })
  );
});

describe("inline button labels", () => {
  it.live(
    "English, with the background's translator, matches the fallback",
    () =>
      Effect.gen(function* () {
        const locale = yield* BackgroundLocale;
        const labels = inlineLabels((yield* locale.ready).inline);
        expect(labels).toEqual(ENGLISH_INLINE_LABELS);
        expect(withReason(labels, "Sign in to Teak to save")).toBe(
          "Save failed. Retry: Sign in to Teak to save"
        );
      }).pipe(Effect.provide(BackgroundLocale.layer({ allowPseudo: false })))
  );
});
