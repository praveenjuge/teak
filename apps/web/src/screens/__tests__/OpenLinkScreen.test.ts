import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { configureAnalytics, resetAnalytics } from "@teak/shared/analytics";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({
    settings: { disableIframePageLoading: true },
    url: "https://teakvault.com/app/open/k1",
  });
}

const ORIGINAL = "https://www.example.com/gone";
const CARD = { id: "k1", type: "link", url: ORIGINAL };

let checkAnswer: () => Promise<unknown> = () => new Promise(() => undefined);
let cardAnswer: unknown = CARD;
const checkedIds: string[] = [];

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { testRouter } = await import("@/__tests__/helpers/router");
const { OpenLinkScreen, OPEN_LINK_LIMIT_MS, OPEN_LINK_SLOW_MS } = await import(
  "../OpenLinkScreen"
);

const { routerAtom } = await import("@/lib/routerAtom");

let root: Page | undefined;
let container: HTMLDivElement;
const replaced: string[] = [];
const events: [string, Record<string, unknown>][] = [];
const realReplace = window.location.replace;

beforeEach(() => {
  transport.onCall((call) => {
    expect(call.path).toBe("checkCardLink");
    checkedIds.push((call.args.params as { cardId: string }).cardId);
    return checkAnswer();
  });
  window.location.replace = ((url: string | URL) => {
    replaced.push(String(url));
  }) as typeof window.location.replace;
  configureAnalytics({
    capture: (event, properties) => events.push([event, properties]),
  });
});

afterEach(async () => {
  await act(() => root?.close());
  root = undefined;
  document.body.innerHTML = "";
  window.location.replace = realReplace;
  replaced.length = 0;
  events.length = 0;
  checkedIds.length = 0;
  transport.reset();
  cardAnswer = CARD;
  checkAnswer = () => new Promise(() => undefined);
  resetAnalytics();
  jest.useRealTimers();
});

const settle = () => transport.settle();

const open = async (answer: () => Promise<unknown>) => {
  const router = testRouter("/open/k1");
  transport.client.registry.set(routerAtom, router.router);
  checkAnswer = answer;
  transport.seed("getCard", cardAnswer);
  container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  await act(async () => {
    root?.show(
      draw(OpenLinkScreen, { cardId: "k1" }, undefined, { head: true })
    );
    await Promise.resolve();
  });
  await act(settle);
  return router;
};

describe("opening a link card's page", () => {
  test("goes on to the original when the page is alive, and says so to analytics", async () => {
    await open(() =>
      Promise.resolve({
        target: "original",
        url: ORIGINAL,
        outcome: "alive",
        reason: "ok",
      })
    );
    expect(checkedIds).toEqual(["k1"]);
    expect(replaced).toEqual([ORIGINAL]);
    expect(events).toEqual([
      ["dead_link_checked", { outcome: "alive", reason: "ok" }],
    ]);
  });

  test("an unavailable card links back to the library and updates the tab title", async () => {
    cardAnswer = null;
    const router = await open(() => Promise.resolve({ target: "unavailable" }));
    expect(document.title).toContain("Card not available");
    expect(container.querySelector("h1")?.textContent).toBe(
      "This card isn’t available."
    );
    const back = container.querySelector("a");
    expect(back?.getAttribute("href")).toBe("/app/");
    await act(() => back?.click());
    expect(router.pathname()).toBe("/");
    expect(replaced).toEqual([]);
  });

  test("an address that isn't safe to open is never opened", async () => {
    const unsafe = { target: "original", url: "javascript:alert(1)" };
    await open(() => Promise.resolve(unsafe));
    expect(replaced).toEqual([ORIGINAL]);
  });

  test("a card without a safe address says it isn't available", async () => {
    cardAnswer = { ...CARD, url: "javascript:alert(1)" };
    await open(() => Promise.reject(new Error("network")));
    expect(container.querySelector("h1")?.textContent).toBe(
      "This card isn’t available."
    );
    expect(replaced).toEqual([]);
  });

  test("goes on to the original when the check fails", async () => {
    await open(() => Promise.reject(new Error("network")));
    expect(replaced).toEqual([ORIGINAL]);
  });
});

describe("a slow check", () => {
  test("shows the site, then a way to the original, then opens it at the limit", async () => {
    jest.useFakeTimers();
    await open(() => new Promise(() => undefined));
    expect(container.textContent).toContain("Opening example.com…");
    expect(container.textContent).not.toContain("Open the original now");

    await act(() => jest.advanceTimersByTime(OPEN_LINK_SLOW_MS));
    const now = [...container.querySelectorAll("a")].find(
      (anchor) => anchor.textContent === "Open the original now"
    );
    expect(now?.getAttribute("href")).toBe(ORIGINAL);
    expect(replaced).toEqual([]);

    await act(() =>
      jest.advanceTimersByTime(OPEN_LINK_LIMIT_MS - OPEN_LINK_SLOW_MS)
    );
    expect(replaced).toEqual([ORIGINAL]);
  });

  test("opens the original immediately on click and only once at the timeout", async () => {
    jest.useFakeTimers();
    await open(() => new Promise(() => undefined));
    const favicon = container.querySelector("img");
    expect(favicon).not.toBeNull();
    await act(() => {
      favicon?.dispatchEvent(new Event("error"));
    });
    expect(container.querySelector("p svg")).not.toBeNull();
    await act(() => jest.advanceTimersByTime(OPEN_LINK_SLOW_MS));
    await act(() => container.querySelector("a")?.click());
    expect(replaced).toEqual([ORIGINAL]);
    await act(() => jest.advanceTimersByTime(OPEN_LINK_LIMIT_MS));
    expect(replaced).toEqual([ORIGINAL]);
  });

  test("an answer that arrives after the limit changes nothing", async () => {
    jest.useFakeTimers();
    let answer: (value: unknown) => void = () => undefined;
    await open(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    await act(() => jest.advanceTimersByTime(OPEN_LINK_LIMIT_MS));
    await act(async () => {
      answer({
        target: "archive",
        url: ORIGINAL,
        capturedAt: 1,
        kind: "full",
        outcome: "dead",
      });
      await Promise.resolve();
    });
    expect(replaced).toEqual([ORIGINAL]);
    expect(container.querySelector("h1")).toBeNull();
  });
});
