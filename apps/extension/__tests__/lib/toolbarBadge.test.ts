/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  englishMessages,
  loadMessages,
  withEnglishFallback,
} from "@teak/shared/i18n";
import { Effect } from "effect";
import { backgroundStrings } from "../../lib/locale";
import {
  type BadgeState,
  setTabBadge as paintBadge,
  repaintTitle,
} from "../../lib/toolbarBadge";

const ENGLISH = backgroundStrings("en", englishMessages);
const setTabBadge = (tabId: number, state: BadgeState, title?: string) =>
  Effect.runPromise(paintBadge(ENGLISH.toolbar, tabId, state, title));

interface Call {
  details: Record<string, unknown>;
  method: string;
}

const originalChrome = globalThis.chrome;
let calls: Call[] = [];

beforeEach(() => {
  calls = [];
  const record =
    (method: string) =>
    (details: Record<string, unknown>): Promise<void> => {
      calls.push({ method, details });
      return Promise.resolve();
    };
  globalThis.chrome = {
    action: {
      setBadgeText: record("text"),
      setBadgeBackgroundColor: record("color"),
      setBadgeTextColor: record("textColor"),
      setTitle: record("title"),
    },
  } as unknown as typeof chrome;
});

afterEach(() => {
  globalThis.chrome = originalChrome;
});

const painted = (method: string) =>
  calls.find((call) => call.method === method)?.details;

/** WCAG relative luminance of a #rrggbb colour. */
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

describe("the toolbar badge", () => {
  test.each([
    ["saved", "✓", "Already in Teak"],
    ["saving", "…", "Saving to Teak…"],
    ["error", "!", "Couldn't save. Try again."],
    ["none", "", "Save to Teak"],
  ] as const)("%s shows %p with the tooltip %p", async (state, text, title) => {
    await setTabBadge(3, state);
    expect(painted("text")).toEqual({ tabId: 3, text });
    expect(painted("title")).toEqual({ tabId: 3, title });
  });

  test("a save's own message replaces the tooltip", async () => {
    await setTabBadge(3, "error", "Too many saves. Try again in a minute.");
    expect(painted("title")).toEqual({
      tabId: 3,
      title: "Too many saves. Try again in a minute.",
    });
  });

  test.each(["saved", "saving", "error"] as const)(
    "%s keeps white text readable on its colour",
    async (state) => {
      await setTabBadge(3, state);
      const color = String(painted("color")?.color);
      expect(painted("textColor")).toEqual({ tabId: 3, color: "#ffffff" });
      expect(1.05 / (luminance(color) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  );

  test("a tab that closed meanwhile doesn't throw", async () => {
    globalThis.chrome.action.setBadgeText = (() =>
      Promise.reject(new Error("No tab with id: 3"))) as never;
    await expect(setTabBadge(3, "saved")).resolves.toBeUndefined();
  });
});

describe("toolbar tooltips", () => {
  const german = async () =>
    backgroundStrings("de", withEnglishFallback(await loadMessages("de")));

  test.each([
    ["✓", "Bereits in Teak"],
    ["", "In Teak speichern"],
  ])(
    "a language change rewrites the tooltip under %p without a request",
    async (badge, title) => {
      const { toolbar } = await german();
      globalThis.chrome.action.getBadgeText = (() =>
        Promise.resolve(badge)) as never;
      await Effect.runPromise(repaintTitle(toolbar, 5));
      expect(calls).toEqual([
        { method: "title", details: { tabId: 5, title } },
      ]);
    }
  );

  test.each(["…", "!"])(
    "a language change leaves a save's own %p message alone",
    async (badge) => {
      const { toolbar } = await german();
      globalThis.chrome.action.getBadgeText = (() =>
        Promise.resolve(badge)) as never;
      await Effect.runPromise(repaintTitle(toolbar, 5));
      expect(calls).toEqual([]);
    }
  );

  test("a language change leaves a tab alone while a save holds it", async () => {
    const { toolbar } = await german();
    globalThis.chrome.action.getBadgeText = (() =>
      Promise.resolve("")) as never;
    await Effect.runPromise(repaintTitle(toolbar, 5, () => false));
    expect(calls).toEqual([]);
  });
});
