import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { configureAnalytics, resetAnalytics } from "@teak/shared/analytics";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({
    settings: { disableIframePageLoading: true },
    url: "https://app.teakvault.com/open/k1",
  });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ORIGINAL = "https://www.example.com/gone";
const CARD = { _id: "k1", type: "link", url: ORIGINAL };

let checkAnswer: () => Promise<unknown> = () => new Promise(() => undefined);
let cardAnswer: unknown = CARD;
const checkedIds: string[] = [];

// The real hooks, over a fake app API: the card reads as `cardAnswer`, and
// the link check answers with `checkAnswer`.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TestRouter } = await import("@/__tests__/helpers/router");
const { OpenLinkScreen, OPEN_LINK_LIMIT_MS, OPEN_LINK_SLOW_MS } = await import(
  "../OpenLinkScreen"
);

let root: Root | undefined;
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
  await act(() => root?.unmount());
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

// Lets the card's read reach the screen. On a fake clock, the cache's
// timers run by moving it on by nothing.
const settle = () => transport.settle();

const open = async (answer: () => Promise<unknown>) => {
  checkAnswer = answer;
  transport.seed("cards:getCardByUrlId", cardAnswer);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <TestRouter>
        <transport.Provider>
          <OpenLinkScreen cardId="k1" />
        </transport.Provider>
      </TestRouter>
    );
    await Promise.resolve();
  });
  await act(settle);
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
